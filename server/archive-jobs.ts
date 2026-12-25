import { randomUUID } from 'node:crypto'
import { CreateBucketCommand, HeadBucketCommand, DeleteObjectCommand, type S3Client } from '@aws-sdk/client-s3'
import type { Request, Response } from 'express'
import type { Collection, Db } from 'mongodb'
import { PRIVATE_BUCKET_PREFIX } from '../src/lib/bucketProtection.ts'
import { abortUpload, validFolder, writeFolderZip, ZipError, type FolderSource, type ZipProgress } from './folder-zip.ts'
import { sendZip } from './zip-download.ts'
import type { ShareRecord } from './shares.ts'
import type { PrivateBucket } from './bucket-store.ts'

const DAY = 24 * 60 * 60 * 1000
const LEASE = 90_000
const CACHE_BUDGET = 256 * 1024 ** 3
const emptyProgress = (): ZipProgress => ({ totalFiles: 0, files: 0, totalBytes: 0, bytes: 0, current: '' })

interface Source extends FolderSource {
  userId?: string
  privateOwner?: string
  shareId?: string
  shareOwner?: string
  shareExpiry?: Date | null
}

interface Job extends Source {
  _id: string
  scope: string
  activeScope?: string
  creator: string
  createdAt: Date
  expiresAt: Date
  state: 'queued' | 'preparing' | 'ready' | 'failed' | 'cancelled'
  progress: ZipProgress
  attempt?: string
  objectKey?: string
  lease?: Date
  uploadId?: string
  size?: number
  error?: string
}

function logFailure(error: unknown, stage?: string) {
  console.error('[vault] ZIP job:', stage || '', (error as Error)?.name, (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode || '')
}

function failureMessage(error: unknown, stage: string) {
  if (error instanceof ZipError) return error.message
  switch ((error as Error)?.name) {
    case 'SignatureDoesNotMatch': return 'Storage rejected the signed request while ' + stage + '. Retry ZIP.'
    case 'AccessDenied': return 'Storage denied access while ' + stage + '. Ask the Vault administrator to check storage permissions.'
    case 'NoSuchKey': return 'A file disappeared during preparation. Retry ZIP to include the latest files.'
    case 'QuotaExceeded':
    case 'StorageFull':
    case 'XMinioStorageFull': return 'There is not enough storage space for this ZIP.'
    default: return 'ZIP preparation stopped while ' + stage + '. Retry ZIP or check the WebUI logs.'
  }
}

export class ArchiveJobs {
  private db: Db
  private jobs: Collection<Job>
  private s3: S3Client
  private storage?: Promise<string>
  private busy = false
  private cleaning = false
  private initialized?: Promise<unknown>

  constructor(db: Db, s3: S3Client) {
    this.db = db
    this.s3 = s3
    this.jobs = db.collection<Job>('folder_archives')
  }

  start() {
    setInterval(() => void this.run(), 5000).unref()
    setInterval(() => void this.cleanup(), 60_000).unref()
    void this.run()
    void this.cleanup()
  }

  private indexes() {
    this.initialized ??= Promise.all([
      this.jobs.createIndex({ activeScope: 1 }, { unique: true, sparse: true }),
      this.jobs.createIndex({ scope: 1, createdAt: -1 }),
      this.jobs.createIndex({ expiresAt: 1 }),
    ]).catch(error => { this.initialized = undefined; throw error })
    return this.initialized
  }

  // A reserved, unregistered private bucket cannot be listed, shared or opened through Vault.
  private async provision() {
    const settings = this.db.collection<{ _id: string; bucket: string }>('archive_storage')
    const config = await settings.findOneAndUpdate({ _id: 'zip' }, {
      $setOnInsert: { bucket: PRIVATE_BUCKET_PREFIX + 'zip-' + randomUUID() },
    }, { upsert: true, returnDocument: 'after' })
    if (!config) throw new Error('Archive storage unavailable')
    const Bucket = config.bucket
    try { await this.s3.send(new HeadBucketCommand({ Bucket })) }
    catch (error) {
      if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode !== 404) throw error
      await this.s3.send(new CreateBucketCommand({ Bucket }))
    }
    return Bucket
  }

  private async target(key: string) {
    this.storage ??= this.provision().catch(error => { this.storage = undefined; throw error })
    return { Bucket: await this.storage, Key: key }
  }

  private storedTarget(job: Job) {
    // Jobs created before extensionless storage must still resume and be cleaned up.
    return this.target(job.objectKey ?? job.attempt + '.zip')
  }

  async handle(req: Request, res: Response, source: Source) {
    if (!validFolder(source.key)) { res.status(400).json({ error: 'Choose a valid folder.' }); return }
    if (!['GET', 'HEAD', 'POST', 'DELETE'].includes(req.method)) { res.sendStatus(405); return }
    if (['POST', 'DELETE'].includes(req.method) && req.get('X-Vault-Archive') !== '1') { res.sendStatus(403); return }
    await this.indexes()
    // A public link is one cache scope regardless of visitor. Keep distinct grants isolated.
    const scope = JSON.stringify([source.userId, source.shareId, source.bucket, source.key, source.privateOwner])
    const now = new Date()
    const filter = { scope, expiresAt: { $gt: now } }
    const download = req.query.download
    if (download !== undefined) {
      if (typeof download !== 'string' || !['HEAD', 'GET'].includes(req.method)) { res.sendStatus(400); return }
      const ready = await this.jobs.findOne({ ...filter, _id: download, state: 'ready' })
      if (!ready?.attempt || !ready.size) { res.status(410).json({ error: 'ZIP unavailable. Prepare it again.' }); return }
      await sendZip(this.s3, await this.storedTarget(ready), ready.size, source.key.split('/').at(-2)!, ready._id, req, res)
      return
    }
    // Share visitors can use the same ZIP, but only the initiating browser may cancel it.
    const cookie = req.cookies?.vault_zip
    let creator = source.userId || (typeof cookie === 'string' && cookie.length === 36 ? cookie : undefined)
    const latest = async () => {
      const newest = await this.jobs.findOne(filter, { sort: { createdAt: -1 } })
      // A failed or cancelled refresh must not hide a still-downloadable snapshot.
      if (newest?.state !== 'failed' && newest?.state !== 'cancelled') return newest
      const ready = await this.jobs.findOne({ ...filter, state: 'ready' }, { sort: { createdAt: -1 } })
      return ready ? { ...ready, error: newest.error } : newest
    }
    let job = await latest()
    if (req.method === 'DELETE') {
      if (!job || job._id !== req.query.id || creator !== job.creator) { res.sendStatus(403); return }
      await this.jobs.updateOne({ _id: job._id, activeScope: scope }, {
        $set: { state: 'cancelled', expiresAt: new Date(Date.now() + 60_000) }, $unset: { activeScope: '' },
      })
      job = await latest()
    }
    if (req.method === 'POST' && (!job || job.state === 'failed' || job.state === 'cancelled' ||
      (job.state === 'ready' && req.query.refresh === job._id))) {
      if (await this.jobs.countDocuments({ activeScope: { $exists: true } }, { limit: 8 }) >= 8) {
        res.status(429).json({ error: 'The ZIP queue is full. Try again later.' })
        return
      }
      if (await this.jobs.countDocuments({ ...filter, state: 'ready' }, { limit: 3 }) >= 3) {
        res.status(429).json({ error: 'Three ZIPs are already available for this folder. Wait for the oldest to expire before preparing another.' })
        return
      }
      if (!creator) {
        creator = randomUUID()
        res.cookie('vault_zip', creator, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: DAY })
      }
      const next: Job = {
        ...source, _id: randomUUID(), scope, activeScope: scope, creator, state: 'queued', createdAt: now,
        expiresAt: new Date(Math.min(Date.now() + DAY, source.shareExpiry?.getTime() ?? Infinity)), progress: emptyProgress(),
      }
      try { await this.jobs.insertOne(next); job = next }
      catch (error) {
        if ((error as { code?: number }).code !== 11000) throw error
        job = await latest()
      }
      void this.run()
    }
    res.json(job ? {
      id: job._id, state: job.state, ...job.progress, error: job.error, size: job.size,
      expiresAt: job.expiresAt, createdAt: job.createdAt, canCancel: !!job.activeScope && creator === job.creator,
    } : { state: 'idle' })
  }

  async revoke(shareId: string, shareOwner: string) {
    await this.jobs.updateMany({ shareId, shareOwner }, { $set: { expiresAt: new Date() } })
    void this.cleanup()
  }

  private async available(job: Job) {
    if (job.shareId) {
      const share = await this.db.collection<ShareRecord>('public_shares').findOne({ _id: job.shareId })
      if (!share || share.revoked || !share.folder || share.bucket !== job.bucket || !job.key.startsWith(share.key) ||
          (share.expiresAt && share.expiresAt.getTime() <= Date.now())) return false
    }
    const owner = await this.db.collection<PrivateBucket>('private_buckets').findOne({ _id: job.bucket })
    return job.privateOwner ? owner?.state === 'active' && owner.ownerId === job.privateOwner : !owner && !job.bucket.startsWith(PRIVATE_BUCKET_PREFIX)
  }

  private async discard(job: Job) {
    if (!job.attempt) return
    const target = await this.storedTarget(job)
    if (job.uploadId) await abortUpload(this.s3, target, job.uploadId)
    await this.s3.send(new DeleteObjectCommand(target))
  }

  // A share can contain many subfolders. Bound the total temporary storage as well as individual ZIPs.
  private async checkBudget(bytes: number) {
    const used = await this.jobs.aggregate<{ bytes: number }>([
      { $match: { state: 'ready' } }, { $group: { _id: null, bytes: { $sum: '$size' } } },
    ]).next()
    if ((used?.bytes || 0) + bytes > CACHE_BUDGET) throw new ZipError('Temporary ZIP storage is full. Try again when earlier ZIPs expire.')
  }

  // Delete storage first so a failed delete is retried, even across a restart.
  async cleanup() {
    if (this.cleaning) return
    this.cleaning = true
    try {
      const now = new Date()
      for await (const job of this.jobs.find({ expiresAt: { $lte: now }, $or: [{ lease: { $exists: false } }, { lease: { $lte: now } }] })) {
        try {
          await this.discard(job)
          await this.jobs.deleteOne({ _id: job._id, expiresAt: { $lte: now } })
        } catch (error) { logFailure(error) }
      }
    } catch (error) { logFailure(error) }
    finally { this.cleaning = false }
  }

  // A stale lease means the previous container exited. Restart the build with a fresh object key.
  async run() {
    if (this.busy) return
    this.busy = true
    try {
      await this.indexes()
      for (;;) {
        const attempt = randomUUID()
        const now = new Date()
        const previous = await this.jobs.findOneAndUpdate({
          expiresAt: { $gt: now }, $or: [{ state: 'queued' }, { state: 'preparing', lease: { $lte: now } }],
        }, {
          // Keep the storage key extensionless. CDN handling of .zip can alter signed Range headers.
          $set: { state: 'preparing', attempt, objectKey: attempt, lease: new Date(Date.now() + LEASE), progress: emptyProgress() },
          $unset: { uploadId: '' },
        }, { sort: { createdAt: 1 }, returnDocument: 'before' })
        if (!previous) break
        await this.prepare(previous, attempt)
      }
    } catch (error) { logFailure(error) }
    finally { this.busy = false }
  }

  private async prepare(previous: Job, attempt: string) {
    const progress = emptyProgress()
    const controller = new AbortController()
    const claim = { _id: previous._id, attempt, state: 'preparing' as const }
    const active = () => ({ ...claim, expiresAt: { $gt: new Date() } })
    let checking = false
    const heartbeat = async () => {
      if (checking) return
      checking = true
      try {
        const result = await this.jobs.updateOne(active(), { $set: { progress: { ...progress }, lease: new Date(Date.now() + LEASE) } })
        if (!result.matchedCount || !await this.available(previous)) controller.abort()
      } catch { controller.abort() }
      finally { checking = false }
    }
    const timer = setInterval(() => void heartbeat(), 2000)
    let stage = 'opening temporary storage'
    try {
      await this.discard(previous)
      if (!await this.available(previous)) throw new ZipError('This folder is no longer available.')
      const target = await this.target(attempt)
      stage = 'listing files and starting the ZIP upload'
      const size = await writeFolderZip(this.s3, previous, target, progress, controller.signal, async uploadId => {
        stage = 'checking temporary ZIP capacity'
        const result = await this.jobs.updateOne(active(), { $set: { uploadId, progress: { ...progress } } })
        if (!result.matchedCount) throw new ZipError('Preparation cancelled.')
        await this.checkBudget(progress.totalBytes)
        stage = 'writing the ZIP'
      })
      stage = 'saving the finished ZIP'
      const expiresAt = new Date(Math.min(Date.now() + DAY, previous.shareExpiry?.getTime() ?? Infinity))
      const result = await this.jobs.updateOne(active(), {
        $set: { state: 'ready', size, progress, expiresAt }, $unset: { lease: '', activeScope: '', uploadId: '' },
      })
      if (!result.matchedCount) await this.s3.send(new DeleteObjectCommand(target))
    } catch (error) {
      if (stage === 'writing the ZIP' && progress.current) stage = 'archiving file ' + (progress.files + 1) + ' of ' + progress.totalFiles
      if (!controller.signal.aborted) logFailure(error, stage)
      const message = failureMessage(error, stage)
      await this.jobs.updateOne(claim, {
        $set: { state: 'failed', progress, error: message, expiresAt: new Date(Date.now() + 10 * 60_000) }, $unset: { lease: '', activeScope: '' },
      })
    } finally { clearInterval(timer) }
  }
}

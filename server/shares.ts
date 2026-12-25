import { publicPreviewData } from './public-preview-data.ts'
import { encryptShareToken, recoverShareToken } from './share-token.ts'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import express, { type Request, type Response, type NextFunction } from 'express'
import { S3Client, HeadObjectCommand, ListObjectsV2Command, GetObjectCommand, type ListObjectsV2CommandOutput } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { getDatabase, getUserById } from './db.ts'
import { previewScriptHash, renderPublicError, renderPublicSharePreview, type SharedEntry } from './public-share-page.ts'
import { BucketProtection, BucketAccessError, bucketUser } from './bucket-protection.ts'
import { PRIVATE_BUCKET_PREFIX } from '../src/lib/bucketProtection.ts'
import { normalizeAvatar } from '../src/lib/avatars.ts'
import type { ArchiveJobs } from './archive-jobs.ts'

export interface ShareRecord {
  _id: string
  encryptedToken?: string
  tokenHash: string
  ownerId: string
  sharerName?: string
  sharerAvatar?: string
  bucket: string
  key: string
  folder: boolean
  privateOwner?: string
  expiresAt: Date | null
  createdAt: Date
  revoked: boolean
}
export interface ShareStore {
  insert(record: ShareRecord): Promise<void>
  findToken(hash: string): Promise<ShareRecord | null>
  list(ownerId: string, bucket: string, key: string): Promise<ShareRecord[]>
  revoke(id: string, ownerId: string): Promise<void>
}
const collection = () => getDatabase().collection<ShareRecord>('public_shares')
let indexes: Promise<unknown> | undefined
async function indexedCollection() {
  const shares = collection()
  indexes ??= Promise.all([
    shares.createIndex({ tokenHash: 1 }, { unique: true }),
    shares.createIndex({ ownerId: 1, bucket: 1, key: 1 }),
  ]).catch((err) => { indexes = undefined; throw err })
  await indexes
  return shares
}
export const mongoShareStore: ShareStore = {
  async insert(record) { await (await indexedCollection()).insertOne(record) },
  async findToken(tokenHash) { return (await indexedCollection()).findOne({ tokenHash }) },
  async list(ownerId, bucket, key) { return (await indexedCollection()).find({ ownerId, bucket, key, revoked: false }).sort({ createdAt: -1 }).toArray() },
  async revoke(_id, ownerId) { await (await indexedCollection()).updateOne({ _id, ownerId }, { $set: { revoked: true } }) },
}
export const MAX_FOLDER_DOWNLOAD_ENTRIES = 5000
/**
 * Storage returns subfolders as bare prefixes, so date each from its newest
 * object, like the signed-in file list. One page per folder and a small
 * concurrency cap bound the storage calls an anonymous request can trigger.
 */
async function addFolderDates(s3: S3Client, bucket: string, entries: SharedEntry[]) {
  const folders = entries.filter((entry) => entry.folder)
  let next = 0
  const worker = async () => {
    for (let entry = folders[next++]; entry; entry = folders[next++]) {
      try {
        const page = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: entry.key, MaxKeys: 1000 }))
        for (const object of page.Contents || []) if (object.LastModified && (!entry.modified || object.LastModified > entry.modified)) entry.modified = object.LastModified
      } catch { /* A missing date must not fail the listing. */ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, folders.length) }, worker))
}
const hash = (token: string) => createHash('sha256').update(token).digest('hex')
const asyncRoute = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) => { void fn(req, res).catch(next) }
const safeKey = (key: string) => !key.split('/').some((part) => part === '.' || part === '..') && ![...key].some((char) => char.charCodeAt(0) < 32 || char === '\\')
const summary = (share: ShareRecord) => {
  const token = recoverShareToken(share.encryptedToken)
  return {
    id: share._id,
    expiresAt: share.expiresAt,
    createdAt: share.createdAt,
    path: token && hash(token) === share.tokenHash ? `/api/public/${token}` : undefined,
    canonicalPath: token && hash(token) === share.tokenHash ? `/share/${token}` : undefined,
  }
}

export function createShareRouters(s3: S3Client, protection = new BucketProtection(), store: ShareStore = mongoShareStore, getSharer = getUserById) {
  const management = express.Router()
  management.use(express.json())
  management.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next() })
  management.post('/', asyncRoute(async (req, res) => {
    const { bucket, key, folder, duration, customHours } = req.body || {}
    if (typeof bucket !== 'string' || !bucket || typeof key !== 'string' || !key || !safeKey(key) || typeof folder !== 'boolean' || (folder !== key.endsWith('/'))) throw new BucketAccessError(400, 'Select a valid file or folder')
    const metadata = await protection.authorize(req, bucket)
    const hours = duration === 'custom' ? customHours : ({ '1h': 1, '6h': 6, '24h': 24 } as Record<string, number>)[duration]
    if (duration !== 'permanent' && (typeof hours !== 'number' || !Number.isFinite(hours) || hours <= 0 || hours > 87600)) throw new BucketAccessError(400, 'Choose an expiry between 0 and 87,600 hours')
    if (folder) {
      const result = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: key, MaxKeys: 1 }))
      if (!result.Contents?.length) throw new BucketAccessError(404, 'Folder not found')
    } else await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }))
    const profile = await getSharer(bucketUser(req).id)
    const sharerName = profile?.name?.trim() || bucketUser(req).email.split('@')[0]
    const sharerAvatar = normalizeAvatar(profile?.avatar)
    const token = randomBytes(32).toString('base64url')
    const record: ShareRecord = { _id: randomUUID(), tokenHash: hash(token), encryptedToken: encryptShareToken(token), ownerId: bucketUser(req).id, sharerName, sharerAvatar, bucket, key, folder,
      privateOwner: metadata?.ownerId, expiresAt: duration === 'permanent' ? null : new Date(Date.now() + hours * 3600000), createdAt: new Date(), revoked: false }
    await store.insert(record)
    res.status(201).json({ ...summary(record), path: `/api/public/${token}`, canonicalPath: `/share/${token}` })
  }))
  management.get('/', asyncRoute(async (req, res) => {
    const { bucket, key } = req.query
    if (typeof bucket !== 'string' || typeof key !== 'string') throw new BucketAccessError(400, 'Bucket and key required')
    // Listing/revoking your own links is allowed even while the bucket is locked.
    const records = await store.list(bucketUser(req).id, bucket, key)
    res.json({ shares: records.filter((s) => !s.expiresAt || s.expiresAt.getTime() > Date.now()).map(summary) })
  }))
  management.delete('/:id', asyncRoute(async (req, res) => {
    await store.revoke(String(req.params.id), bucketUser(req).id)
    const archives: ArchiveJobs | undefined = req.app.locals.archives
    await archives?.revoke(String(req.params.id), bucketUser(req).id)
    res.json({ success: true })
  }))

  const publicRouter = express.Router()
  publicRouter.use((_req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src https: http:; media-src https: http:; frame-src https: http:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" })
    next()
  })
  async function resolveShare(req: Request) {
    const token = String(req.params.token)
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new BucketAccessError(404, 'Share unavailable or expired')
    const share = await store.findToken(hash(token))
    if (!share || share.revoked || (share.expiresAt && share.expiresAt.getTime() <= Date.now())) throw new BucketAccessError(404, 'Share unavailable or expired')
    // Deleting a protected bucket invalidates its links. Locking does
    // not: public access was explicitly granted independently of the login grant.
    const owner = await protection.store.find(share.bucket)
    if ((share.privateOwner && (!owner || owner.state !== 'active' || owner.ownerId !== share.privateOwner)) || (!share.privateOwner && (owner || share.bucket.startsWith(PRIVATE_BUCKET_PREFIX)))) throw new BucketAccessError(404, 'Share unavailable or expired')
    const requested = req.query.key === undefined ? share.key : req.query.key
    if (typeof requested !== 'string' || !safeKey(requested) || (share.folder ? !requested.startsWith(share.key) : requested !== share.key)) throw new BucketAccessError(404, 'Item not shared')
    return { share, requested, token }
  }
  publicRouter.all('/:token/archive', asyncRoute(async (req, res) => {
    const { share, requested } = await resolveShare(req)
    if (!share.folder || !requested.endsWith('/')) throw new BucketAccessError(400, 'Choose a folder')
    const archives: ArchiveJobs | undefined = req.app.locals.archives
    if (!archives) { res.sendStatus(501); return }
    await archives.handle(req, res, {
      bucket: share.bucket, key: requested, shareId: share._id, shareExpiry: share.expiresAt,
      privateOwner: share.privateOwner, shareOwner: share.ownerId,
    })
  }))
  publicRouter.get('/:token', asyncRoute(async (req, res) => {
    const { share, token, requested: key } = await resolveShare(req)
    let requested = key
    if (req.query.download === '1') {
      if (requested.endsWith('/')) throw new BucketAccessError(400, 'Choose a file to download')
      const ttl = share.expiresAt ? Math.min(60, Math.floor((share.expiresAt.getTime() - Date.now()) / 1000)) : 60
      if (ttl < 1) throw new BucketAccessError(404, 'Share unavailable or expired')
      await s3.send(new HeadObjectCommand({ Bucket: share.bucket, Key: requested }))
      const filename = encodeURIComponent(requested.split('/').pop() || 'download')
      const url = await getSignedUrl(s3, new GetObjectCommand({ Bucket: share.bucket, Key: requested, ResponseContentDisposition: `attachment; filename="${filename}"; filename*=UTF-8''${filename}`, ResponseContentType: 'application/octet-stream' }), { expiresIn: ttl })
      res.redirect(303, url)
      return
    }
    if (req.query.manifest === '1') {
      // Lists names only; the browser fetches bytes through ?download=1 so no
      // file data passes through this (possibly serverless) process.
      if (!share.folder || !requested.endsWith('/')) throw new BucketAccessError(400, 'Choose a folder to download')
      const files: { path: string; key: string; size: number; modified: string }[] = []
      const folders: string[] = []
      let cursor: string | undefined
      do {
        const page: ListObjectsV2CommandOutput = await s3.send(new ListObjectsV2Command({ Bucket: share.bucket, Prefix: requested, MaxKeys: 1000, ContinuationToken: cursor }))
        for (const object of page.Contents || []) {
          const key = object.Key
          if (!key || key === requested || !key.startsWith(requested) || !safeKey(key)) continue
          const path = key.slice(requested.length).split('/').filter(Boolean).join('/')
          if (!path) continue
          if (key.endsWith('/')) folders.push(path + '/')
          else files.push({ path, key, size: object.Size || 0, modified: object.LastModified?.toISOString() || '' })
        }
        if (files.length + folders.length > MAX_FOLDER_DOWNLOAD_ENTRIES) throw new BucketAccessError(413, `Folders with more than ${MAX_FOLDER_DOWNLOAD_ENTRIES.toLocaleString('en-US')} items cannot be downloaded at once`)
        cursor = page.IsTruncated ? page.NextContinuationToken : undefined
      } while (cursor)
      if (!files.length && !folders.length) await s3.send(new HeadObjectCommand({ Bucket: share.bucket, Key: requested }))
      res.json({ name: requested.split('/').filter(Boolean).pop() || 'Shared folder', files, folders, totalBytes: files.reduce((sum, file) => sum + file.size, 0) })
      return
    }
    if (req.query.preview === '1') {
      if (requested.endsWith('/')) throw new BucketAccessError(404, 'Item not shared')
      res.redirect(303, `/share#${new URLSearchParams({ token, key: requested, preview: '1' })}`)
      return
    }
    if (req.query.metadata === '1' || req.query.raw === '1') {
      await publicPreviewData(s3, share, requested, req, res)
      return
    }
    if (req.query.view !== '1') {
      const canonicalPath = `/share/${token}`
      const params = new URLSearchParams({ token, key: requested })
      if (typeof req.query.cursor === 'string') params.set('cursor', req.query.cursor)
      const kind = requested.endsWith('/') ? 'folder' : 'file'
      if (share.folder && kind === 'file') params.set('preview', '1')
      const profile = await getSharer(share.ownerId)
      const sharer = profile?.name?.trim() || share.sharerName || profile?.email.split('@')[0] || 'A Vault member'
      const title = requested.split('/').filter(Boolean).pop() || `Shared ${kind}`
      const origin = `${req.protocol}://${req.get('host')}`
      const canonicalUrl = new URL(canonicalPath, origin)
      if (requested !== share.key) canonicalUrl.searchParams.set('key', requested)
      res.set('Content-Security-Policy', `default-src 'none'; script-src 'sha256-${previewScriptHash}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`)
      res.type('html').send(renderPublicSharePreview({
        title, kind, canonicalUrl: canonicalUrl.href, openUrl: `/share#${params}`,
        imageUrl: `${origin}/vault-share-${kind}.png`,
        description: `Shared ${kind} by ${sharer} · View and download access`,
      }))
      return
    }
    // Deep preview links still load their containing folder as the background.
    if (share.folder && !requested.endsWith('/')) requested = requested.slice(0, requested.lastIndexOf('/') + 1)
    const profile = await getSharer(share.ownerId)
    const sharer = profile?.name?.trim() || share.sharerName || profile?.email.split('@')[0] || 'Vault member'
    const sharerAvatar = normalizeAvatar(profile?.avatar || share.sharerAvatar)
    let entries: SharedEntry[]
    let nextCursor: string | undefined
    if (share.folder && requested.endsWith('/')) {
      const cursor = req.query.cursor
      if (cursor !== undefined && (typeof cursor !== 'string' || cursor.length > 4096)) throw new BucketAccessError(400, 'Invalid page')
      const result = await s3.send(new ListObjectsV2Command({ Bucket: share.bucket, Prefix: requested, Delimiter: '/', MaxKeys: 100, ContinuationToken: cursor as string | undefined }))
      if (!cursor && !result.Contents?.length && !result.CommonPrefixes?.length) {
        await s3.send(new HeadObjectCommand({ Bucket: share.bucket, Key: requested }))
      }
      entries = [
        ...(result.CommonPrefixes || []).filter((p) => p.Prefix?.startsWith(requested)).map((p) => ({ key: p.Prefix!, folder: true })),
        ...(result.Contents || []).filter((o) => o.Key && o.Key !== requested && o.Key.startsWith(requested)).map((o) => ({ key: o.Key!, folder: false, size: o.Size, modified: o.LastModified })),
      ]
      nextCursor = result.IsTruncated ? result.NextContinuationToken : undefined
      await addFolderDates(s3, share.bucket, entries)
    } else {
      const object = await s3.send(new HeadObjectCommand({ Bucket: share.bucket, Key: requested }))
      entries = [{ key: requested, folder: false, size: object.ContentLength, modified: object.LastModified }]
    }
    res.json({ root: share.key, requested, folder: share.folder, sharer, sharerAvatar,
      createdAt: share.createdAt, expiresAt: share.expiresAt, nextCursor, preferences: profile?.preferences,
      entries: entries.map((entry) => ({ key: entry.key, name: entry.key.split('/').filter(Boolean).pop() || entry.key,
        isFolder: entry.folder, size: entry.size || 0, lastModified: entry.modified?.toISOString() || '' })) })
  }))
  const errors = (err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof BucketAccessError) { res.status(err.status).json({ error: err.message, code: err.code, bucket: err.bucket }); return }
    if (['NoSuchKey', 'NotFound', 'NoSuchBucket'].includes((err as Error)?.name)) { res.status(404).json({ error: 'Item unavailable' }); return }
    next(err)
  }
  management.use(errors)
  publicRouter.use((_req, res) => { res.status(404).type('html').send(renderPublicError(404)) })
  publicRouter.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) { next(err); return }
    const missing = ['NoSuchKey', 'NotFound', 'NoSuchBucket'].includes((err as Error)?.name)
    const status = err instanceof BucketAccessError ? err.status : missing ? 404 : 500
    res.status(status).type('html').send(renderPublicError(status, status < 500))
  })
  return { management, publicRouter }
}

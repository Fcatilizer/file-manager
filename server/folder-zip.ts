import {
  AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand,
  GetObjectCommand, ListObjectsV2Command, UploadPartCommand,
  type CompletedPart, type ListObjectsV2CommandOutput, type S3Client,
} from '@aws-sdk/client-s3'
import { ZipWriter } from '@zip.js/zip.js'
import { Readable } from 'node:stream'

export interface FolderSource { bucket: string; key: string }
export interface ZipTarget { Bucket: string; Key: string }
export interface ZipProgress { totalBytes: number; bytes: number; totalFiles: number; files: number; current: string }
export class ZipError extends Error {}

const PART_SIZE = 16 * 1024 ** 2
const MAX_ZIP_BYTES = 128 * 1024 ** 3
const MAX_ENTRIES = 100_000

export function validFolder(key: unknown): key is string {
  return typeof key === 'string' && Buffer.byteLength(key) <= 1024 && key.endsWith('/') && validPath(key.slice(0, -1))
}

function validPath(path: string) {
  return !/[\\:\p{Cc}]/u.test(path) && path.split('/').every(part => part && part !== '.' && part !== '..')
}

async function listFolder(s3: S3Client, source: FolderSource, progress: ZipProgress, abortSignal: AbortSignal) {
  if (!validFolder(source.key)) throw new ZipError('Invalid folder name.')
  const root = source.key.split('/').at(-2)! + '/'
  const entries = []
  let found = false
  let cursor: string | undefined
  do {
    abortSignal.throwIfAborted()
    const page: ListObjectsV2CommandOutput = await s3.send(new ListObjectsV2Command({
      Bucket: source.bucket, Prefix: source.key, ContinuationToken: cursor, MaxKeys: 1000,
    }), { abortSignal })
    for (const object of page.Contents || []) {
      const key = object.Key
      if (!key?.startsWith(source.key)) throw new ZipError('Invalid storage listing.')
      found = true
      if (key === source.key) continue
      const relative = key.slice(source.key.length)
      const directory = key.endsWith('/')
      if (!validPath(directory ? relative.slice(0, -1) : relative) || (directory && object.Size)) {
        throw new ZipError('A name in this folder cannot be safely extracted. Rename it and try again.')
      }
      if (!directory) {
        progress.totalBytes += object.Size ?? 0
        progress.totalFiles++
      }
      entries.push({ key, path: root + relative, directory, size: object.Size ?? 0, etag: object.ETag, date: object.LastModified })
      if (entries.length > MAX_ENTRIES || progress.totalBytes > MAX_ZIP_BYTES) {
        throw new ZipError('Select a smaller folder. Each ZIP can contain up to 100,000 entries and 128 GiB of files.')
      }
    }
    if (page.IsTruncated && (!page.NextContinuationToken || page.NextContinuationToken === cursor)) throw new ZipError('Incomplete storage listing. Try again.')
    cursor = page.IsTruncated ? page.NextContinuationToken : undefined
  } while (cursor)
  if (!found) throw new ZipError('This folder is no longer available.')
  return { root, entries }
}

export async function abortUpload(s3: S3Client, target: ZipTarget, UploadId: string) {
  try {
    await s3.send(new AbortMultipartUploadCommand({ ...target, UploadId }))
  } catch (error) {
    if ((error as Error).name !== 'NoSuchUpload') throw error
  }
}

/** A single reusable part buffer. Awaiting each upload applies backpressure all the way to GetObject. */
function multipartSink(s3: S3Client, target: ZipTarget, UploadId: string, abortSignal: AbortSignal) {
  const parts: CompletedPart[] = []
  const buffer = Buffer.allocUnsafe(PART_SIZE)
  let used = 0
  let size = 0
  async function flush() {
    if (!used) return
    const PartNumber = parts.length + 1
    const { ETag } = await s3.send(new UploadPartCommand({
      ...target, UploadId, PartNumber, Body: buffer.subarray(0, used), ContentLength: used,
    }), { abortSignal })
    if (!ETag) throw new Error('Missing upload ETag')
    parts.push({ ETag, PartNumber })
    size += used
    used = 0
  }
  const writable = new WritableStream<Uint8Array>({
    async write(chunk) {
      abortSignal.throwIfAborted()
      for (let offset = 0; offset < chunk.length;) {
        const length = Math.min(chunk.length - offset, PART_SIZE - used)
        buffer.set(chunk.subarray(offset, offset + length), used)
        used += length
        offset += length
        if (used === PART_SIZE) await flush()
      }
    },
    close: flush,
  })
  return { writable, async complete() {
    await s3.send(new CompleteMultipartUploadCommand({ ...target, UploadId, MultipartUpload: { Parts: parts } }), { abortSignal })
    return size
  } }
}

export async function writeFolderZip(s3: S3Client, source: FolderSource, target: ZipTarget,
  progress: ZipProgress, signal: AbortSignal, onUpload: (uploadId: string) => Promise<void>) {
  const { root, entries } = await listFolder(s3, source, progress, signal)
  const { UploadId } = await s3.send(new CreateMultipartUploadCommand({
    ...target, ContentType: 'application/zip', CacheControl: 'private, no-store, no-transform',
  }), { abortSignal: signal })
  if (!UploadId) throw new Error('Missing multipart upload ID')
  try {
    await onUpload(UploadId)
    const sink = multipartSink(s3, target, UploadId, signal)
    const zip = new ZipWriter(sink.writable, { level: 0, zip64: true, bufferedWrite: false, useWebWorkers: false })
    await zip.add(root, undefined, { directory: true, signal })
    for (const entry of entries) {
      signal.throwIfAborted()
      if (entry.directory) {
        await zip.add(entry.path, undefined, { directory: true, signal, lastModDate: entry.date })
        continue
      }
      progress.current = entry.path
      // Some storage proxies strip If-Match from signed requests. Check the version
      // of the response itself before letting the ZIP writer consume any bytes.
      const { Body, ETag, ContentLength } = await s3.send(new GetObjectCommand({
        Bucket: source.bucket, Key: entry.key,
      }), { abortSignal: signal })
      if (!(Body instanceof Readable)) throw new Error('Missing file stream')
      const before = progress.bytes
      try {
        if ((entry.etag && ETag?.replace(/^"|"$/g, '') !== entry.etag.replace(/^"|"$/g, '')) ||
            (ContentLength !== undefined && ContentLength !== entry.size)) {
          throw new ZipError('A file changed during preparation. Try again.')
        }
        const data = Readable.toWeb(Body, { strategy: { highWaterMark: 1 } }).pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            progress.bytes += chunk.byteLength
            if (progress.bytes - before > entry.size) throw new ZipError('A file changed during preparation. Try again.')
            controller.enqueue(chunk)
          },
        }))
        await zip.add(entry.path, data, { signal, lastModDate: entry.date })
        if (progress.bytes - before !== entry.size) throw new ZipError('A file changed during preparation. Try again.')
        progress.files++
      } finally { Body.destroy() }
    }
    progress.current = ''
    await zip.close()
    signal.throwIfAborted()
    return await sink.complete()
  } catch (error) {
    // The worker also retains the ID for cleanup if storage is unreachable here.
    await abortUpload(s3, target, UploadId).catch(() => {})
    throw error
  }
}

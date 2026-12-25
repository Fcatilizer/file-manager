import { GetObjectCommand, type S3Client } from '@aws-sdk/client-s3'
import type { Request, Response } from 'express'
import { pipeline } from 'node:stream/promises'
import type { Readable } from 'node:stream'
import type { ZipTarget } from './folder-zip.ts'

function byteRange(header: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header)
  if (!match || (!match[1] && !match[2])) return
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
  if (start <= end && start < size) return { start, end }
}

/** Only called after authorizing the source folder and matching this immutable job ID. */
export async function sendZip(s3: S3Client, target: ZipTarget, size: number, name: string, id: string, req: Request, res: Response) {
  const etag = '"' + id + '"'
  res.set({ 'Accept-Ranges': 'bytes', ETag: etag, 'Cache-Control': 'private, no-store, no-transform' })
  const header = req.headers.range
  const partial = header && (!req.headers['if-range'] || req.headers['if-range'] === etag)
  const range = partial ? byteRange(header, size) : undefined
  if (partial && !range) {
    res.status(416).set('Content-Range', 'bytes */' + size).end()
    return
  }
  const length = range ? range.end - range.start + 1 : size
  const slice = range && 'bytes ' + range.start + '-' + range.end + '/' + size
  const headers = () => {
    res.attachment(name.replace(/[\\/:*?"<>|]/g, '_') + '.zip')
    res.set('Content-Length', String(length))
    if (slice) res.status(206).set('Content-Range', slice)
  }
  if (req.method === 'HEAD') { headers(); res.end(); return }
  const abort = new AbortController()
  res.once('close', () => abort.abort())
  try {
    const read = () => s3.send(new GetObjectCommand({
      ...target, Range: range ? 'bytes=' + range.start + '-' + range.end : undefined,
    }), { abortSignal: abort.signal })
    // A proxy can reject the first signed range on a cache miss. Retry only
    // before streaming, with identical credentials, object and byte range.
    const result = await read().catch(error => {
      if (!range || abort.signal.aborted || error?.name !== 'SignatureDoesNotMatch') throw error
      return read()
    })
    const stream = result.Body as Readable
    if (!stream || result.ContentLength !== length || (slice && result.ContentRange !== slice)) {
      stream?.destroy()
      res.status(502).json({ error: 'Storage returned an incomplete ZIP.' })
      return
    }
    headers()
    await pipeline(stream, res, { signal: abort.signal })
  } catch (error) {
    if (!abort.signal.aborted) throw error
  }
}

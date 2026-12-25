import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { Readable } from 'node:stream'
import express from 'express'
import type { S3Client } from '@aws-sdk/client-s3'
import { ZipReader, Uint8ArrayReader, Uint8ArrayWriter } from '@zip.js/zip.js'
import { writeFolderZip, validFolder } from '../server/folder-zip.ts'
import { sendZip } from '../server/zip-download.ts'

const source = { bucket: 'photos', key: 'Parent/Event/' }
const target = { Bucket: 'vault-private-zip-test', Key: 'job.zip' }
const initial = () => ({ bytes: 0, files: 0, totalFiles: 0, totalBytes: 0, current: '' })

test('server ZIP64 preserves the selected root, nested duplicate basenames, empty files and folders across pages and parts', async () => {
  const progress = initial()
  const parts: Buffer[] = []
  const data = Buffer.alloc(16 * 1024 ** 2 + 73, 42)
  let uploadId = ''
  const client = { async send({ constructor: { name }, input }) {
    switch (name) {
      case 'ListObjectsV2Command':
        assert.equal(input.Bucket, source.bucket)
        assert.equal(input.Prefix, source.key)
        if (!input.ContinuationToken) return {
          Contents: [{ Key: source.key }, { Key: source.key + 'Day 1/empty/', Size: 0 },
            { Key: source.key + 'Day 1/photo.jpg', Size: data.length, ETag: '"a"' }],
          IsTruncated: true, NextContinuationToken: 'page2',
        }
        assert.equal(input.ContinuationToken, 'page2')
        return { Contents: [{ Key: source.key + 'Day 2/ગુજરાત/photo.jpg', Size: 0, ETag: '"b"' }] }
      case 'CreateMultipartUploadCommand':
        assert.equal(input.Bucket, target.Bucket)
        assert.equal(input.CacheControl, 'private, no-store, no-transform')
        return { UploadId: 'upload' }
      case 'GetObjectCommand': {
        assert.equal(input.Bucket, source.bucket)
        const first = input.Key.includes('Day 1')
        assert.equal(input.IfMatch, undefined)
        return { ETag: first ? '"a"' : 'b', Body: Readable.from(first ? [data.subarray(0, 2000), data.subarray(2000)] : []) }
      }
      case 'UploadPartCommand':
        assert.equal(input.UploadId, uploadId)
        assert.equal(input.PartNumber, parts.length + 1)
        parts.push(Buffer.from(input.Body))
        return { ETag: 'part-' + input.PartNumber }
      case 'CompleteMultipartUploadCommand':
        assert.deepEqual(input.MultipartUpload.Parts, [{ PartNumber: 1, ETag: 'part-1' }, { PartNumber: 2, ETag: 'part-2' }])
        return {}
      default: throw Error(name)
    }
  } } as unknown as S3Client
  const size = await writeFolderZip(client, source, target, progress, new AbortController().signal, async id => {
    assert.equal(progress.totalFiles, 2)
    assert.equal(progress.bytes, 0)
    uploadId = id
  })
  const result = Buffer.concat(parts)
  assert.equal(result.length, size)
  assert.ok(result.includes(Buffer.from('504b0606', 'hex')))
  assert.deepEqual(progress, { bytes: data.length, totalBytes: data.length, files: 2, totalFiles: 2, current: '' })
  const reader = new ZipReader(new Uint8ArrayReader(result), { useWebWorkers: false })
  const entries = await reader.getEntries()
  assert.deepEqual(entries.map(e => e.filename), ['Event/', 'Event/Day 1/empty/', 'Event/Day 1/photo.jpg', 'Event/Day 2/ગુજરાત/photo.jpg'])
  assert.equal(entries[1].directory, true)
  assert.equal(entries[3].uncompressedSize, 0)
  const file = entries[2]
  assert.ok(!file.directory)
  assert.ok(data.equals(await file.getData(new Uint8ArrayWriter(), { checkSignature: true })))
  await reader.close()
})

test('a changed or missing response ETag aborts the ZIP even when the file size matches', async () => {
  for (const ETag of ['"different"', undefined]) {
    const body = Readable.from([Buffer.from('test')])
    const calls: string[] = []
    const client = { async send(command) {
      const name = command.constructor.name
      calls.push(name)
      if (name === 'ListObjectsV2Command') return { Contents: [{ Key: source.key + 'a', Size: 4, ETag: '"expected"' }] }
      if (name === 'GetObjectCommand') return { Body: body, ETag, ContentLength: 4 }
      return { UploadId: 'upload' }
    } } as unknown as S3Client
    const progress = initial()
    await assert.rejects(writeFolderZip(client, source, target, progress, new AbortController().signal, async () => {}), /file changed/)
    assert.ok(body.destroyed)
    assert.equal(progress.bytes, 0)
    assert.equal(calls.at(-1), 'AbortMultipartUploadCommand')
  }
})

test('unsafe paths, missing listing pages and oversized entries fail before any upload', async () => {
  for (const key of ['x','', '/', '../x/', 'a//b/', 'x\\y/', 'c:/dir/', 'a/./b/']) assert.equal(validFolder(key), false)
  for (const listing of [
    { Contents: [{ Key: 'Outside/file.txt' }] },
    { Contents: [{ Key: source.key + '../file.txt' }] },
    { Contents: [{ Key: source.key + '/root.txt' }] },
    { Contents: [{ Key: source.key + 'big', Size: 129 * 1024 ** 3 }] },
    { IsTruncated: true, Contents: [] },
  ]) {
    const calls: string[] = []
    const client = { async send(command) { calls.push(command.constructor.name); return listing } } as unknown as S3Client
    await assert.rejects(writeFolderZip(client, source, target, initial(), new AbortController().signal, async () => {}))
    assert.deepEqual(calls, ['ListObjectsV2Command'])
  }
})

test('cancellation or truncated source aborts the multipart upload and never publishes an incomplete ZIP', async () => {
  for (const cancel of [true, false]) {
    const controller = new AbortController()
    const calls: string[] = []
    const client = { async send(command) {
      const name = command.constructor.name
      calls.push(name)
      if (name === 'ListObjectsV2Command') return { Contents: [{ Key: source.key + 'photo.jpg', Size: 10 }] }
      if (name === 'GetObjectCommand') return { Body: Readable.from([Buffer.from('short')]) }
      return { UploadId: 'upload' }
    } } as unknown as S3Client
    await assert.rejects(writeFolderZip(client, source, target, initial(), controller.signal, async () => { if (cancel) controller.abort() }))
    assert.equal(calls.at(-1), 'AbortMultipartUploadCommand')
    assert.ok(!calls.includes('CompleteMultipartUploadCommand'))
  }
})

test('ZIP download supports HEAD, byte resume, suffixes, If-Range, invalid ranges and offsets above 4 GiB', async t => {
  const total = 21 * 1024 ** 3
  const ranges: string[] = []
  const client = { async send({ input }) {
    ranges.push(input.Range)
    const [start, end] = input.Range.slice(6).split('-').map(Number)
    return { Body: Readable.from([Buffer.alloc(end - start + 1, 1)]), ContentLength: end - start + 1,
      ContentRange: 'bytes ' + start + '-' + end + '/' + total }
  } } as unknown as S3Client
  const app = express()
  app.get('/', (req, res) => sendZip(client, target, total, 'Folder 1', 'immutable', req, res))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close() })
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  const url = 'http://127.0.0.1:' + addr.port
  const head = await fetch(url, { method: 'HEAD' })
  assert.equal(head.headers.get('accept-ranges'), 'bytes')
  assert.equal(head.headers.get('content-length'), String(total))
  assert.match(head.headers.get('content-disposition')!, /Folder 1.zip/)
  assert.equal(head.headers.get('etag'), '"immutable"')
  const mismatch = await fetch(url, { method: 'HEAD', headers: { Range: 'bytes=0-1', 'If-Range': '"old"' } })
  assert.equal(mismatch.status, 200)
  assert.equal(mismatch.headers.get('content-length'), String(total))
  for (const Range of ['bytes=0-1,5-6', 'bytes=4-2', 'bytes=-0', 'bytes=' + total + '-']) {
    const invalid = await fetch(url, { headers: { Range } })
    assert.equal(invalid.status, 416)
    assert.equal(invalid.headers.get('content-range'), 'bytes */' + total)
  }
  assert.equal(ranges.length, 0)
  for (const Range of ['bytes=-10', 'bytes=' + (total - 10) + '-', 'bytes=' + (total - 10) + '-' + total]) {
    const resumed = await fetch(url, { headers: { Range, 'If-Range': '"immutable"' } })
    assert.equal(resumed.status, 206)
    assert.equal(resumed.headers.get('content-range'), 'bytes ' + (total - 10) + '-' + (total - 1) + '/' + total)
    assert.equal((await resumed.arrayBuffer()).byteLength, 10)
    assert.equal(ranges.at(-1), 'bytes=' + (total - 10) + '-' + (total - 1))
  }
})

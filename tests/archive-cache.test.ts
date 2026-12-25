import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import type { S3Client } from '@aws-sdk/client-s3'
import type { Db } from 'mongodb'
import { once } from 'node:events'
import express from 'express'
import cookieParser from 'cookie-parser'
import { ArchiveJobs } from '../server/archive-jobs.ts'

test('visitors share a single archive, including after a failed refresh, until expiry', async t => {
  const jobs = []
  const keys: string[] = []
  const db = {
    collection(name: string) {
      if (name === 'archive_storage') return { async findOneAndUpdate() { return { bucket: 'vault-private-zip-test' } } }
      assert.equal(name, 'folder_archives')
      return {
        async createIndex() {},
        async countDocuments() { return 0 },
        async insertOne(job) { jobs.unshift(job) },
        async findOne(filter) {
          return jobs.find(job => job.scope === filter.scope && job.expiresAt > filter.expiresAt.$gt &&
            (!filter.state || filter.state === job.state) && (!filter._id || filter._id === job._id)) ?? null
        },
      }
    },
  } as unknown as Db
  const s3 = { async send({ constructor: { name }, input }) {
    assert.equal(input.Bucket, 'vault-private-zip-test')
    if (name === 'HeadBucketCommand') return {}
    assert.equal(name, 'GetObjectCommand')
    assert.equal(input.Range, 'bytes=1-2')
    keys.push(input.Key)
    if (keys.length === 1) throw Object.assign(new Error(), { name: 'SignatureDoesNotMatch' })
    return { Body: Readable.from([Buffer.from('ip')]), ContentLength: 2, ContentRange: 'bytes 1-2/3' }
  } } as unknown as S3Client
  const archives = new ArchiveJobs(db, s3)
  // Advance the worker manually so the second visitor arrives mid-build.
  const run = t.mock.method(archives, 'run', async () => {})
  const app = express()
  app.use(cookieParser())
  app.all('/:link', (req, res) => archives.handle(req, res, {
    bucket: 'photos', key: 'Event/', shareId: String(req.params.link),
  }))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close() })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const url = 'http://127.0.0.1:' + address.port
  const prepare = async (visitor: string) => (await fetch(url + '/link', {
    method: 'POST', headers: { 'X-Vault-Archive': '1', Cookie: 'vault_zip=' + visitor.repeat(36) },
  })).json()
  const first = await prepare('a')
  assert.equal(first.state, 'queued')
  jobs[0].state = 'preparing'
  const second = await prepare('b')
  assert.equal(second.id, first.id)
  assert.equal(second.canCancel, false)
  Object.assign(jobs[0], { state: 'ready', activeScope: undefined, attempt: 'attempt', objectKey: 'attempt', size: 3 })
  assert.equal((await prepare('c')).id, first.id)
  assert.equal(run.mock.callCount(), 1)
  assert.equal(jobs.length, 1)
  jobs.unshift({ ...jobs[0], _id: 'failed-refresh', state: 'failed', error: 'Refresh failed' })
  const cached = await prepare('d')
  assert.equal(cached.id, first.id)
  assert.equal(cached.error, 'Refresh failed')
  const download = '?download=' + first.id
  assert.equal((await fetch(url + '/different' + download)).status, 410)
  const result = await fetch(url + '/link' + download, { headers: { Range: 'bytes=1-' } })
  assert.equal(result.status, 206)
  assert.equal(await result.text(), 'ip')
  assert.deepEqual(keys, ['attempt', 'attempt'])
  assert.match(result.headers.get('content-disposition')!, /Event\.zip/)
  for (const job of jobs) job.expiresAt = new Date(0)
  assert.equal((await fetch(url + '/link' + download)).status, 410)
  assert.notEqual((await prepare('e')).id, first.id)
  assert.equal(run.mock.callCount(), 2)
})

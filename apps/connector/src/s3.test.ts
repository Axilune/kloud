import assert from 'node:assert/strict'
import test from 'node:test'
import { platformConfigSchema } from '@kloud/protocol/platform'
import {
  bucketName,
  isPublicPolicy,
  isS3,
  keyPolicy,
  publicPolicy,
  readKeyPolicy,
  s3App,
  s3Networks,
  s3Update,
} from '@kloud/protocol/buckets'

const connector = 'a0c6cf0e-3c5f-4a39-9a7f-3f7f5d7a5a11'
const image = (name: string) => ({ type: 'image' as const, image: name })

test('new S3 storage is an app that is never started twice', () => {
  const config = platformConfigSchema.parse(
    s3App(connector, 'files', 'p'.repeat(32), 'abc123', false),
  )
  assert.equal(config.deployment!.strategy, 'stop-first')
  assert.equal(config.runtime.volumes[0]!.source, 's3-files-abc123')
  assert.deepEqual(s3Networks(config.runtime.networks), [
    'kloud-s3-files-abc123',
  ])
  assert.deepEqual(
    s3App(connector, 'files', 'x', 'abc123', true).runtime.networks,
    [],
  )
  assert.ok(isS3(config.source))
  assert.equal(s3Update(config.source), null)
})
test('only the image of the storage counts as S3', () => {
  assert.ok(isS3(image('pgsty/silo:RELEASE.2026-01-01T00-00-00Z')))
  assert.ok(s3Update(image('pgsty/silo:RELEASE.2026-01-01T00-00-00Z')))
  assert.equal(s3Update(image('pgsty/silo:latest')), null)
  for (const other of ['evil/pgsty/silo:1', 'pgsty/silo-client:1', 'nginx'])
    assert.ok(!isS3(image(other)), other)
  assert.ok(!isS3({ type: 'compose', content: 'pgsty/silo' }))
})
test('reads back the rules of a key, in any order', () => {
  for (const write of [true, false])
    for (const buckets of [null, ['photos'], ['music', 'photos']]) {
      const policy = keyPolicy(buckets, write) as any
      policy.Statement.reverse()
      for (const item of policy.Statement) item.Action.reverse()
      assert.deepEqual(readKeyPolicy(policy), { buckets, write })
    }
  const wider = keyPolicy(['photos'], false) as any
  wider.Statement[0].Action.push('s3:DeleteBucket')
  assert.equal(readKeyPolicy(wider), null)
  assert.equal(readKeyPolicy({ Version: '', Statement: null }), null)
  const other = keyPolicy(['photos'], true) as any
  other.Statement[1].Resource.push('arn:aws:s3:::music/*')
  assert.equal(readKeyPolicy(other), null)
})
test('public means opening files, not listing them', () => {
  const policy = publicPolicy('photos')
  assert.ok(isPublicPolicy(policy, 'photos'))
  assert.ok(!isPublicPolicy(policy, 'music'))
  assert.ok(!JSON.stringify(policy).includes('ListBucket'))
  assert.ok(!isPublicPolicy(keyPolicy(null, true), 'photos'))
})
test('bucket names', () => {
  for (const good of ['abc', 'my-photos', '123'])
    assert.ok(bucketName.test(good), good)
  for (const bad of [
    'ab',
    'Photos',
    '-abc',
    'abc-',
    'a.b.c',
    'a/b',
    'xn--abc',
    'a'.repeat(64),
  ])
    assert.ok(!bucketName.test(bad), bad)
})

import { strict as assert } from 'node:assert'
import test from 'node:test'
import type { PlatformConfig } from '@kloud/protocol/platform'
import { describeChanges, draftChanges } from '../src/draft-changes.ts'

const saved = {
  connector_id: '20000000-0000-4000-8000-000000000001',
  source: { type: 'image', image: 'nginx' },
  runtime: {
    environment: { A: '********', B: '********' },
    ports: [],
    volumes: [],
    networks: [],
    restart: 'unless-stopped',
    memoryMb: 512,
  },
} as PlatformConfig
const runtime = (more: object) => ({
  ...saved,
  runtime: { ...saved.runtime, ...more },
})

test('settings that are back to what was saved are no change', () => {
  const original = saved.runtime.environment
  assert.deepEqual(draftChanges(saved, saved, original), [])
  const { memoryMb, ...rest } = saved.runtime
  // In another order, and with something that was emptied again.
  const again = { ...saved, runtime: { memoryMb, ...rest, cpus: undefined } }
  assert.deepEqual(draftChanges(saved, again, original), [])
  // The values were shown, which changes nothing either.
  const shown = { A: 'a', B: 'b' }
  assert.deepEqual(
    draftChanges(saved, runtime({ environment: shown }), shown),
    [],
  )
})

test('changes are counted and named', () => {
  const original = saved.runtime.environment
  const variables = draftChanges(
    saved,
    runtime({ environment: { B: 'new', C: 'c' } }),
    original,
  )
  assert.deepEqual(
    variables.map(({ kind, name }) => [kind, name]),
    [
      ['added', 'C'],
      ['changed', 'B'],
      ['removed', 'A'],
    ],
  )
  assert.equal(describeChanges(variables), '1 added, 1 changed, 1 removed')
  assert.equal(
    describeChanges(draftChanges(saved, runtime({ memoryMb: 1024 }), original)),
    'Memory limit from 512 MB to 1024 MB',
  )
  assert.equal(
    describeChanges(
      draftChanges(saved, runtime({ memoryMb: undefined }), original),
    ),
    'Memory limit from 512 MB to no limit',
  )
})

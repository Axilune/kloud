import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MeshKemAgreement } from './mesh-kem.js'

const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex')

test('two servers agree on a key that neither sends', async () => {
  const roots = await Promise.all(
    ['a', 'b'].map((name) => mkdtemp(join(tmpdir(), `kloud-kem-${name}-`))),
  )
  try {
    const first = await MeshKemAgreement.load(roots[0]!, 'AAAA')
    const second = await MeshKemAgreement.load(roots[1]!, 'BBBB')
    const peer = (key: string, kem?: any) =>
      [{ public_key: key, endpoint: null, address: '100.127.0.9', kem }] as any
    // What the API passes on from the report of the other server.
    const seen = (from: MeshKemAgreement, reader: string) => {
      const report = from.report()
      const wrapped = report.wrapped[reader]
      return {
        public_key: report.public_key,
        ciphertext: wrapped?.ciphertext ?? null,
        accepted: report.accepted[reader] ?? null,
      }
    }
    // The first server chooses, and waits for the second one.
    const waiting = await first.apply(peer('BBBB', seen(second, 'AAAA')))
    assert.equal(waiting[0]!.preshared_key, undefined)
    const [theirs] = await second.apply(peer('AAAA', seen(first, 'BBBB')))
    const [mine] = await first.apply(peer('BBBB', seen(second, 'AAAA')))
    assert.ok(mine!.preshared_key)
    assert.equal(mine!.preshared_key, theirs!.preshared_key)
    assert.equal(Buffer.from(mine!.preshared_key!, 'base64').length, 32)
    for (const agreement of [first, second])
      assert.doesNotMatch(
        JSON.stringify(agreement.report()),
        new RegExp(mine!.preshared_key!.replace(/[+/=]/g, '\\$&')),
      )
    assert.equal(
      first.report().wrapped.BBBB!.for,
      digest(second.report().public_key),
    )
    // It survives a restart, and ends with the connection.
    const again = await MeshKemAgreement.load(roots[0]!, 'AAAA')
    const [same] = await again.apply(peer('BBBB', seen(second, 'AAAA')))
    assert.equal(same!.preshared_key, mine!.preshared_key)
    await again.apply([])
    assert.deepEqual(again.report().wrapped, {})
    assert.doesNotMatch(
      await readFile(join(roots[0]!, 'post-quantum.json'), 'utf8'),
      /ciphertext/,
    )
    // A server without support keeps the normal connection.
    const [old] = await again.apply(peer('CCCC'))
    assert.equal(old!.preshared_key, undefined)
  } finally {
    for (const root of roots) await rm(root, { recursive: true, force: true })
  }
})

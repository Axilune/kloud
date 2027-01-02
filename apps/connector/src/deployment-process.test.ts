import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ensureImage } from './deployment-process.js'

test('an image is downloaded only when it is missing', async () => {
  const signal = new AbortController().signal
  const pulled: string[][] = []
  const run = async (_: string, args: string[]) => {
    pulled.push(args)
    return ''
  }
  const ensure = (call: () => Promise<any>, pull = run) =>
    ensureImage(
      '/docker.sock',
      'example/helper:1',
      signal,
      undefined,
      pull,
      call,
    )
  const missing = async () => {
    throw new Error('Docker GET failed (404): no such image')
  }
  await ensure(async () => ({}))
  assert.equal(pulled.length, 0)
  await ensure(missing)
  assert.deepEqual(pulled[0]!.slice(-4), [
    'pull',
    '--quiet',
    '--',
    'example/helper:1',
  ])
  await assert.rejects(
    ensure(async () => {
      throw new Error('Docker request timed out')
    }),
    /timed out/,
  )
  assert.equal(pulled.length, 1)
  await assert.rejects(
    ensure(missing, async () => {
      throw new Error('docker exited with code 1')
    }),
    /example\/helper:1 is missing on this server and could not be downloaded/,
  )
})

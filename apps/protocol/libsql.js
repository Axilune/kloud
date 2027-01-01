import { createPrivateKey, createPublicKey, sign } from 'node:crypto'

/**
 * libSQL has no passwords. It checks tokens with a public key, so the
 * generated password of 32 bytes is the private key behind them.
 */
function keyOf(password) {
  const seed = Buffer.from(password, 'base64url')
  if (seed.length !== 32) throw new Error('Invalid generated database password')
  return createPrivateKey({
    key: Buffer.concat([
      Buffer.from('302e020100300506032b657004220420', 'hex'),
      seed,
    ]),
    format: 'der',
    type: 'pkcs8',
  })
}
export const libsqlPublicKey = (password) =>
  createPublicKey(keyOf(password)).export({ format: 'jwk' }).x
export function libsqlToken(password) {
  const part = (value) =>
    Buffer.from(JSON.stringify(value)).toString('base64url')
  const text = `${part({ alg: 'EdDSA', typ: 'JWT' })}.${part({ a: 'rw' })}`
  return `${text}.${sign(null, Buffer.from(text), keyOf(password)).toString('base64url')}`
}

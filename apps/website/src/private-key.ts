/**
 * Reads a pasted SSH private key in the page, to show what belongs to it. The
 * public half is worked out from the private one. Nothing is sent anywhere,
 * and the server checks the key again with its own tools.
 */
import { ed25519 } from '@noble/curves/ed25519.js'
import { p256, p384, p521 } from '@noble/curves/nist.js'
import { sha256 } from '@noble/hashes/sha2.js'

export type KeyProblem = 'not' | 'cut' | 'pub' | 'pass' | 'ppk' | 'type'
export interface PublicKey {
  type: string
  comment: string
  full: string
  /** The start is the same for every key of a type, so the end is there too. */
  short: string
  fingerprint: string
}
export const keyProblems: Record<KeyProblem, [string, string]> = {
  not: [
    'This isn’t a private key',
    'Paste the whole file, from the BEGIN line to the END line.',
  ],
  cut: [
    'Part of this key is missing',
    'Copy the whole file again, from the BEGIN line to the END line.',
  ],
  pub: [
    'This is the public key',
    'Kloud needs the private one. It is in the file with the same name, without .pub at the end.',
  ],
  pass: [
    'This key has a passphrase',
    'Kloud can’t use it, because nobody is there to type the passphrase during a deploy. Use a key without one.',
  ],
  ppk: [
    'This is a PuTTY key',
    'Open it in PuTTYgen, choose Conversions, then Export OpenSSH key, and paste that file here.',
  ],
  type: [
    'Kloud can’t read this type of key',
    'Use an Ed25519, ECDSA or RSA key, or let Kloud create one.',
  ],
}

const curves = {
  nistp256: { curve: p256, oid: '2a8648ce3d030107' },
  nistp384: { curve: p384, oid: '2b81040022' },
  nistp521: { curve: p521, oid: '2b81040023' },
}
type Curve = keyof typeof curves

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
const number = (bytes: Uint8Array) => BigInt(`0x${hex(bytes) || '0'}`)
const decode = (value: string) =>
  Uint8Array.from(atob(value.replace(/\s/g, '')), (c) => c.charCodeAt(0))
const encode = (bytes: Uint8Array) =>
  btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))

class Problem extends Error {
  kind: KeyProblem
  constructor(kind: KeyProblem) {
    super(kind)
    this.kind = kind
  }
}
/** Lengths come first in both formats. A missing end shows up here. */
class Reader {
  private at = 0
  private bytes: Uint8Array
  constructor(bytes: Uint8Array) {
    this.bytes = bytes
  }
  get done() {
    return this.at >= this.bytes.length
  }
  take(length: number) {
    if (this.at + length > this.bytes.length) throw new Problem('cut')
    this.at += length
    return this.bytes.subarray(this.at - length, this.at)
  }
  int() {
    return Number(number(this.take(4)))
  }
  string() {
    return this.take(this.int())
  }
  /** One value of ASN.1, as in keys with BEGIN RSA PRIVATE KEY. */
  value(tag?: number) {
    const found = this.take(1)[0]!
    let length = this.take(1)[0]!
    if (length > 127) length = Number(number(this.take(length - 128)))
    if (tag !== undefined && found !== tag) throw new Problem('type')
    return this.take(length)
  }
}

const field = (value: Uint8Array | string) => {
  const bytes =
    typeof value === 'string' ? new TextEncoder().encode(value) : value
  const size = new Uint8Array(4)
  new DataView(size.buffer).setUint32(0, bytes.length)
  return [...size, ...bytes]
}
const describe = (comment: string, ...fields: (Uint8Array | string)[]) => {
  const blob = Uint8Array.from(fields.flatMap(field))
  const body = encode(blob)
  const type = fields[0] as string
  return {
    type,
    comment,
    full: [type, body, comment].filter(Boolean).join(' '),
    short: `${body.slice(0, 12)}…${body.slice(-16)}`,
    fingerprint: `SHA256:${encode(sha256(blob)).replace(/=+$/, '')}`,
  }
}
function ecdsa(name: Curve, secret: Uint8Array, comment = '') {
  const { curve } = curves[name]
  const size = curve.lengths.secretKey!
  // Leading zeros are optional in a number, but not for the calculation.
  const exact = new Uint8Array(size)
  const digits = secret.subarray(Math.max(0, secret.length - size))
  exact.set(digits, size - digits.length)
  return describe(
    comment,
    `ecdsa-sha2-${name}`,
    name,
    curve.getPublicKey(exact, false),
  )
}
function rsa(
  n: Uint8Array,
  e: Uint8Array,
  p: Uint8Array,
  q: Uint8Array,
  comment = '',
) {
  if (number(p) * number(q) !== number(n)) throw new Problem('cut')
  return describe(comment, 'ssh-rsa', e, n)
}

function openssh(bytes: Uint8Array): PublicKey {
  const file = new Reader(bytes)
  if (text(file.take(15)) !== 'openssh-key-v1\0') throw new Problem('not')
  const cipher = text(file.string())
  file.string()
  file.string()
  file.int()
  file.string()
  if (cipher !== 'none') throw new Problem('pass')
  const key = new Reader(file.string())
  if (key.int() !== key.int()) throw new Problem('cut')
  const type = text(key.string())
  if (type === 'ssh-ed25519') {
    key.string()
    const seed = key.string().subarray(0, 32)
    return describe(text(key.string()), type, ed25519.getPublicKey(seed))
  }
  if (type === 'ssh-rsa') {
    const [n, e] = [key.string(), key.string()]
    key.string()
    key.string()
    const [p, q] = [key.string(), key.string()]
    return rsa(n, e, p, q, text(key.string()))
  }
  const name = type.replace('ecdsa-sha2-', '') as Curve
  if (!(name in curves)) throw new Problem('type')
  key.string()
  key.string()
  return ecdsa(name, key.string(), text(key.string()))
}
function pkcs1(bytes: Uint8Array): PublicKey {
  const key = new Reader(new Reader(bytes).value(0x30))
  key.value(2)
  const [n, e] = [key.value(2), key.value(2)]
  key.value(2)
  return rsa(n, e, key.value(2), key.value(2))
}
function sec1(bytes: Uint8Array, named?: string): PublicKey {
  const key = new Reader(new Reader(bytes).value(0x30))
  key.value(2)
  const secret = key.value(4)
  const oid =
    named ?? (key.done ? '' : hex(new Reader(key.value(0xa0)).value(6)))
  const name = (Object.keys(curves) as Curve[]).find(
    (item) => curves[item].oid === oid,
  )
  if (!name) throw new Problem('type')
  return ecdsa(name, secret)
}
function pkcs8(bytes: Uint8Array): PublicKey {
  const key = new Reader(new Reader(bytes).value(0x30))
  key.value(2)
  const algorithm = new Reader(key.value(0x30))
  const oid = hex(algorithm.value(6))
  const body = key.value(4)
  if (oid === '2a864886f70d010101') return pkcs1(body)
  if (oid === '2a8648ce3d0201') return sec1(body, hex(algorithm.value(6)))
  throw new Problem('type')
}

/** Nothing for an empty field, otherwise the public half or what is wrong. */
export function readPrivateKey(
  value: string,
): { key: PublicKey } | { problem: KeyProblem } | undefined {
  const raw = value.trim()
  if (!raw) return
  if (/^(ssh-|ecdsa-|sk-)\S+ |^-----BEGIN (SSH2 |RSA )?PUBLIC KEY/.test(raw))
    return { problem: 'pub' }
  if (/^PuTTY-User-Key-File/.test(raw)) return { problem: 'ppk' }
  const file =
    /^-----BEGIN ((?:[A-Z]+ )?PRIVATE KEY)-----([\s\S]*?)(-----END \1-----)?$/.exec(
      raw,
    )
  if (!file)
    return { problem: /BEGIN [A-Z ]*PRIVATE KEY/.test(raw) ? 'cut' : 'not' }
  const [, kind, body, end] = file
  if (!end) return { problem: 'cut' }
  if (kind === 'ENCRYPTED PRIVATE KEY' || /ENCRYPTED/.test(body!))
    return { problem: 'pass' }
  const read = {
    'OPENSSH PRIVATE KEY': openssh,
    'RSA PRIVATE KEY': pkcs1,
    'EC PRIVATE KEY': sec1,
    'PRIVATE KEY': pkcs8,
  }[kind!]
  if (!read) return { problem: 'type' }
  try {
    return { key: read(decode(body!)) }
  } catch (error) {
    return { problem: error instanceof Problem ? error.kind : 'cut' }
  }
}

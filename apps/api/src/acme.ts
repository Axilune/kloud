/**
 * Gets certificates for wildcard names. This runs in the dashboard instead of
 * on a server, so that no server ever holds the token of the DNS provider.
 * The servers still get certificates for single names themselves.
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  X509Certificate,
  type KeyObject,
} from 'node:crypto'
import { Resolver, resolve4, resolveNs } from 'node:dns/promises'
import { setTimeout as delay } from 'node:timers/promises'

export const acmeDirectory = () =>
  process.env.ACME_DIRECTORY || 'https://acme-v02.api.letsencrypt.org/directory'

const base64 = (value: string | Buffer) =>
  Buffer.from(value).toString('base64url')
const ecKey = () => generateKeyPairSync('ec', { namedCurve: 'P-256' })
export const newAccountKey = () =>
  ecKey().privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()

/** Node.js cannot make certificate requests, and this is all one needs. */
function der(tag: number, ...parts: Buffer[]) {
  const body = Buffer.concat(parts)
  const size =
    body.length < 128
      ? [body.length]
      : body.length < 256
        ? [0x81, body.length]
        : [0x82, body.length >> 8, body.length & 255]
  return Buffer.concat([Buffer.from([tag, ...size]), body])
}
const hex = (value: string) => Buffer.from(value, 'hex')
export function certificateRequest(hostname: string, key: KeyObject) {
  const names = der(0x30, der(0x82, Buffer.from(hostname, 'ascii')))
  const extension = der(0x30, hex('0603551d11'), der(0x04, names))
  const info = der(
    0x30,
    hex('020100'),
    // The name is only in the extension, where browsers look for it.
    der(0x30),
    createPublicKey(key).export({ format: 'der', type: 'spki' }),
    der(
      0xa0,
      der(0x30, hex('06092a864886f70d01090e'), der(0x31, der(0x30, extension))),
    ),
  )
  return der(
    0x30,
    info,
    der(0x30, hex('06082a8648ce3d040302')),
    der(0x03, hex('00'), sign('sha256', info, key)),
  )
}

export class AcmeProblem extends Error {
  constructor(
    readonly kind: string,
    message: string,
    readonly retryAfter?: number,
  ) {
    super(message)
  }
}
/** Also shown to people, so it says what they can do. */
export function explainAcme(error: unknown, name: string) {
  if (!(error instanceof AcmeProblem)) return (error as Error).message
  if (error.kind === 'rateLimited')
    return `Let's Encrypt allows only a few certificates per week for a domain. Kloud tries again later.`
  if (error.kind === 'rejectedIdentifier')
    return `Let's Encrypt only gives certificates for public domains, which ${name} is not. Upload your own certificate.`
  if (error.kind === 'caa')
    return `The DNS settings of ${name} (a CAA record) do not allow Let's Encrypt to make a wildcard certificate. Change that record, or upload your own certificate.`
  if (['dns', 'unauthorized', 'incorrectResponse'].includes(error.kind))
    return `Let's Encrypt did not find the record that Kloud made at _acme-challenge.${name}. Check that the name servers of the domain are those of Cloudflare.`
  return `Let's Encrypt did not give a certificate: ${error.message}`
}

interface Options {
  directory: string
  accountKey: string
  /** Such as *.apps.example.com */
  hostname: string
  /** Makes the TXT record visible to everyone and returns how to remove it. */
  prove: (name: string, value: string) => Promise<() => Promise<void>>
  signal?: AbortSignal
}
export async function orderCertificate(options: Options) {
  const { directory, hostname } = options
  const accountKey = createPrivateKey(options.accountKey)
  const { crv, kty, x, y } = createPublicKey(accountKey).export({
    format: 'jwk',
  })
  const jwk = { crv, kty, x, y }
  const thumbprint = createHash('sha256')
    .update(JSON.stringify(jwk))
    .digest('base64url')
  const request = async (url: string, init?: RequestInit) => {
    try {
      return await fetch(url, {
        ...init,
        signal: AbortSignal.any([
          AbortSignal.timeout(30_000),
          ...(options.signal ? [options.signal] : []),
        ]),
      })
    } catch {
      throw new Error(
        "The dashboard could not reach Let's Encrypt. Check its internet connection.",
      )
    }
  }
  const links = (await (await request(directory)).json()) as {
    newNonce: string
    newAccount: string
    newOrder: string
  }
  let nonce: string | null = null,
    kid = ''
  const post = async (url: string, payload?: object, attempt = 0) => {
    nonce ??= (await request(links.newNonce, { method: 'HEAD' })).headers.get(
      'replay-nonce',
    )
    const head = base64(
      JSON.stringify({
        alg: 'ES256',
        nonce,
        url,
        ...(kid ? { kid } : { jwk }),
      }),
    )
    const body = payload ? base64(JSON.stringify(payload)) : ''
    const signature = sign('sha256', Buffer.from(`${head}.${body}`), {
      key: accountKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url')
    const response = await request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/jose+json' },
      body: JSON.stringify({ protected: head, payload: body, signature }),
    })
    nonce = response.headers.get('replay-nonce')
    const text = await response.text()
    if (response.ok) return { response, text }
    const problem = readProblem(text)
    if (problem.type === 'badNonce' && attempt < 5)
      return post(url, payload, attempt + 1)
    throw new AcmeProblem(
      problem.type,
      problem.detail,
      Number(response.headers.get('retry-after')) || undefined,
    )
  }
  const read = async (url: string) => JSON.parse((await post(url)).text)
  /** Asks until the other side has decided. */
  const settled = async (url: string, waiting: string[]) => {
    for (let attempt = 0; attempt < 60; attempt++) {
      const value = await read(url)
      if (!waiting.includes(value.status)) return value
      await delay(2000, undefined, { signal: options.signal })
    }
    throw new Error("Let's Encrypt did not answer in time.")
  }
  kid = (
    await post(links.newAccount, { termsOfServiceAgreed: true })
  ).response.headers.get('location')!
  const created = await post(links.newOrder, {
    identifiers: [{ type: 'dns', value: hostname }],
  })
  const orderUrl = created.response.headers.get('location')!
  const order = JSON.parse(created.text) as {
    authorizations: string[]
    finalize: string
  }
  for (const url of order.authorizations) {
    const authorization = await read(url)
    if (authorization.status === 'valid') continue
    const challenge = authorization.challenges.find(
      (item: { type: string }) => item.type === 'dns-01',
    )
    if (!challenge) throw new Error('This provider offers no check over DNS.')
    const remove = await options.prove(
      `_acme-challenge.${authorization.identifier.value}`,
      createHash('sha256')
        .update(`${challenge.token}.${thumbprint}`)
        .digest('base64url'),
    )
    try {
      await post(challenge.url, {})
      const result = await settled(url, ['pending', 'processing'])
      if (result.status !== 'valid') {
        const { type, detail } = readProblem(
          JSON.stringify(
            result.challenges.find((item: { error?: object }) => item.error)
              ?.error ?? {},
          ),
        )
        throw new AcmeProblem(type, detail)
      }
    } finally {
      await remove().catch((error) =>
        console.error('A record for a certificate is left:', error.message),
      )
    }
  }
  const { privateKey } = ecKey()
  await post(order.finalize, {
    csr: base64(certificateRequest(hostname, privateKey)),
  })
  const done = await settled(orderUrl, ['pending', 'ready', 'processing'])
  if (done.status !== 'valid')
    throw new AcmeProblem(
      readProblem(JSON.stringify(done.error ?? {})).type,
      'The order was refused.',
    )
  const certificate = (await post(done.certificate)).text
  if (!new X509Certificate(certificate).checkPrivateKey(privateKey))
    throw new Error("Let's Encrypt sent a certificate for another key.")
  return {
    certificate,
    private_key: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
  }
}
function readProblem(text: string) {
  try {
    const { type, detail } = JSON.parse(text)
    return {
      type: String(type ?? '').replace(/^urn:ietf:params:acme:error:/, ''),
      detail: String(detail ?? 'no reason given').slice(0, 300),
    }
  } catch {
    return { type: '', detail: 'unreadable answer' }
  }
}

/**
 * Waits until the name servers of the zone answer with the record. Asking too
 * early counts as a failed try.
 */
export async function visibleRecord(
  zone: string,
  name: string,
  value: string,
  limit = 180_000,
) {
  const servers = await resolveNs(zone)
    .then((names) => Promise.all(names.map((item) => resolve4(item))))
    .then((found) => found.flat())
    .catch(() => [] as string[])
  const end = Date.now() + limit
  while (servers.length && Date.now() < end) {
    const answers = await Promise.all(
      servers.map(async (address) => {
        const resolver = new Resolver({ timeout: 3000, tries: 1 })
        resolver.setServers([address])
        return resolver.resolveTxt(name).then(
          (records) => records.some((parts) => parts.join('') === value),
          (error) =>
            ['ENOTFOUND', 'ENODATA'].includes(error.code) ? false : null,
        )
      }),
    )
    // Some networks only let their own DNS server through.
    if (answers.every((answer) => answer === null)) break
    if (answers.every((answer) => answer !== false)) return
    await delay(3000)
  }
  await delay(20_000)
}

/** Checks logins in front of domains. NGINX asks it before every request. */
import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { createServer, type IncomingMessage } from 'node:http'
import { gateCookie, gatePath, gatePort, type Gate } from '@kloud/protocol/gate'
import { loginPage } from './gate-page.js'

const day = 24 * 60 * 60 * 1000
const stays = 30 * day
const span = 10 * 60 * 1000

export function createGate(now = Date.now) {
  let gates = new Map<string, Gate>()
  const memory = randomBytes(32)
  const known = new Map<string, number>()
  const tries = new Map<string, { count: number; until: number }>()
  let working = 0

  /** Counts first, so that many requests at once do not get more tries. */
  function mayTry(host: string, address: string) {
    const time = now()
    if (tries.size > 20000)
      for (const [key, value] of tries)
        if (value.until < time) tries.delete(key)
    // Whoever has one IPv6 address usually has a whole network of them.
    const place = address.includes(':')
      ? address.split(':').slice(0, 4).join(':')
      : address
    const slots = [
      [`${host} ${place}`, 10],
      [host, 500],
    ] as const
    for (const [key, limit] of slots) {
      const entry = tries.get(key)
      if (entry && entry.until > time && entry.count >= limit) return false
    }
    for (const [key] of slots) {
      const entry = tries.get(key)
      if (entry && entry.until > time) entry.count++
      else tries.set(key, { count: 1, until: time + span })
    }
    return true
  }
  const giveBack = (host: string, address: string) => {
    const place = address.includes(':')
      ? address.split(':').slice(0, 4).join(':')
      : address
    for (const key of [`${host} ${place}`, host]) {
      const entry = tries.get(key)
      if (entry) entry.count--
    }
  }
  async function matches(gate: Gate, username: string, password: string) {
    const shared = gate.logins.length === 1 && !gate.logins[0]!.username
    const login = shared
      ? gate.logins[0]!
      : gate.logins.find((item) => item.username === username)
    // Takes as long for a name that does not exist.
    const [, , , , salt, wanted] = (login ?? gate.logins[0]!).hash.split(':')
    const key = await new Promise<Buffer>((resolve, reject) =>
      scrypt(
        password.normalize('NFC'),
        Buffer.from(salt!, 'base64url'),
        32,
        { N: 16384, r: 8, p: 1 },
        (error, value) => (error ? reject(error) : resolve(value)),
      ),
    )
    const same = timingSafeEqual(key, Buffer.from(wanted!, 'base64url'))
    return same && login ? login : undefined
  }
  async function attempt(
    host: string,
    address: string,
    username: string,
    password: string,
  ) {
    if (password.length > 200 || username.length > 100) return undefined
    if (working >= 16 || !mayTry(host, address)) return 'later' as const
    working++
    try {
      const login = await matches(gates.get(host)!, username, password)
      if (login) giveBack(host, address)
      return login
    } finally {
      working--
    }
  }
  const signature = (
    gate: Gate,
    host: string,
    until: string,
    login: Gate['logins'][number],
  ) =>
    createHmac('sha256', Buffer.from(gate.secret, 'base64url'))
      .update(JSON.stringify([host, until, login.username, login.hash]))
      .digest('base64url')
  /** A new password or a removed login ends the cookies made with it. */
  function hasCookie(gate: Gate, host: string, header = '') {
    for (const part of header.split(';')) {
      const at = part.indexOf('=')
      if (part.slice(0, at).trim() !== gateCookie) continue
      const [until = '', name = '', signed = ''] = part
        .slice(at + 1)
        .trim()
        .split('.')
      const username = Buffer.from(name, 'base64url').toString()
      const login = gate.logins.find((item) => item.username === username)
      if (!login || !(Number(until) > now())) continue
      const wanted = Buffer.from(signature(gate, host, until, login))
      const given = Buffer.from(signed)
      if (given.length === wanted.length && timingSafeEqual(given, wanted))
        return true
    }
    return false
  }
  async function basic(host: string, address: string, header = '') {
    if (!/^basic /i.test(header)) return false
    const key = createHmac('sha256', memory)
      .update(`${host} ${header}`)
      .digest('base64url')
    if ((known.get(key) ?? 0) > now()) return true
    const text = Buffer.from(header.slice(6).trim(), 'base64').toString()
    const at = text.indexOf(':')
    if (at < 0) return false
    const login = await attempt(
      host,
      address,
      text.slice(0, at),
      text.slice(at + 1),
    )
    if (login === 'later') return 'later' as const
    if (!login) return false
    if (known.size > 5000) known.clear()
    known.set(key, now() + 5 * 60 * 1000)
    return true
  }

  const server = createServer((request, response) => {
    void (async () => {
      const text = (name: string) => String(request.headers[name] ?? '')
      const host = text('x-gate-host'),
        address = text('x-gate-ip'),
        gate = gates.get(host)
      const answer = (
        status: number,
        body = '',
        headers: Record<string, string> = {},
      ) => {
        response.writeHead(status, {
          'Cache-Control': 'no-store',
          ...(body.startsWith('<!doctype')
            ? {
                'Content-Type': 'text/html; charset=utf-8',
                'Content-Security-Policy':
                  "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
                'X-Robots-Tag': 'noindex',
                'Referrer-Policy': 'same-origin',
              }
            : { 'Content-Type': 'text/plain; charset=utf-8' }),
          ...headers,
        })
        response.end(body)
      }
      if (!gate) return answer(503, 'Try again in a moment.')
      const path = new URL(request.url ?? '/', 'http://gate').pathname
      if (text('x-gate-ask') === 'check') {
        if (gate.mode === 'form')
          return answer(hasCookie(gate, host, text('cookie')) ? 204 : 401)
        const result = await basic(host, address, text('authorization'))
        if (result === 'later') return answer(403)
        return result
          ? answer(204)
          : answer(401, '', {
              'WWW-Authenticate': `Basic realm="${host}", charset="UTF-8"`,
            })
      }
      const names = !!gate.logins[0]!.username
      const clear = `${gateCookie}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`
      if (path === `${gatePath}/logout`)
        return answer(
          200,
          loginPage({ host, names, next: '/', note: 'You are logged out.' }),
          { 'Set-Cookie': clear },
        )
      if (path === `${gatePath}/login` && request.method === 'POST') {
        const origin = text('origin')
        if (origin && origin !== `https://${host}`) return answer(403)
        const form = new URLSearchParams(await read(request))
        const username = names ? (form.get('username') ?? '').trim() : ''
        const next = safeNext(form.get('next'), host)
        const login = await attempt(
          host,
          address,
          username,
          form.get('password') ?? '',
        )
        if (!login || login === 'later')
          return answer(
            login ? 429 : 401,
            loginPage({
              host,
              names,
              next,
              username,
              error: login
                ? 'Too many tries. Wait ten minutes and try again.'
                : names
                  ? 'The username or password is wrong.'
                  : 'The password is wrong.',
            }),
          )
        const until = String(now() + stays)
        const value = `${until}.${Buffer.from(login.username).toString('base64url')}.${signature(gate, host, until, login)}`
        return answer(303, '', {
          Location: next,
          'Set-Cookie': `${gateCookie}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${stays / 1000}`,
        })
      }
      // Scripts and apps get a plain answer, as a page would only confuse them.
      if (!/text\/html/.test(text('accept')))
        return answer(401, 'This address needs a login.')
      const asked = text('x-gate-uri')
      const next =
        asked && ['GET', 'HEAD'].includes(text('x-gate-method'))
          ? safeNext(asked, host)
          : '/'
      answer(401, loginPage({ host, names, next }))
    })().catch(() => {
      if (!response.headersSent) response.writeHead(500)
      response.end()
    })
  })
  return {
    server,
    use(next: Map<string, Gate>) {
      gates = next
      known.clear()
    },
  }
}
/** Only ever leads to a page of the same address. */
export function safeNext(value: string | null, host: string) {
  try {
    const url = new URL(value || '/', `https://${host}`)
    if (url.origin !== `https://${host}` || url.pathname.startsWith('//'))
      return '/'
    return url.pathname.startsWith(gatePath + '/')
      ? '/'
      : url.pathname + url.search
  } catch {
    return '/'
  }
}
async function read(request: IncomingMessage) {
  let text = ''
  for await (const part of request) {
    text += part
    if (text.length > 8192) throw new Error('Too large')
  }
  return text
}

if (process.argv[2]) {
  const file = process.argv[2]
  const gate = createGate()
  let seen = ''
  const load = async () => {
    const { mtimeMs, ino } = await stat(file)
    if (seen === `${mtimeMs} ${ino}`) return
    gate.use(new Map(Object.entries(JSON.parse(await readFile(file, 'utf8')))))
    seen = `${mtimeMs} ${ino}`
  }
  await load().catch(() => {})
  setInterval(() => void load().catch(() => {}), 1000)
  gate.server.listen(gatePort)
  for (const name of ['SIGTERM', 'SIGINT'] as const)
    process.once(name, () => process.exit())
}

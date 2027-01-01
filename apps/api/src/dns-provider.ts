import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { HTTPException } from 'hono/http-exception'
import {
  ConnectionProblem,
  noteResult,
  type ProblemKind,
} from './connection-health.js'
import type { DnsRecord, DnsLiveRecord } from '@kloud/protocol/dns'

function encryptionKey() {
  const value = process.env.DNS_ENCRYPTION_KEY ?? ''
  if (!/^[a-fA-F0-9]{64}$/.test(value))
    throw new HTTPException(503, {
      message:
        'DNS_ENCRYPTION_KEY must be configured as 64 hexadecimal characters',
    })
  return Buffer.from(value, 'hex')
}
export function encryptDnsToken(token: string) {
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv)
  const encrypted = Buffer.concat([
    cipher.update(token, 'utf8'),
    cipher.final(),
  ])
  return [iv, cipher.getAuthTag(), encrypted]
    .map((v) => v.toString('base64url'))
    .join('.')
}
export function decryptDnsToken(value: string) {
  try {
    const [iv, tag, content] = value
      .split('.')
      .map((v) => Buffer.from(v, 'base64url'))
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), iv!)
    decipher.setAuthTag(tag!)
    return Buffer.concat([
      decipher.update(content!),
      decipher.final(),
    ]).toString('utf8')
  } catch {
    throw new HTTPException(503, {
      message:
        'DNS credentials unavailable; check the encryption key or replace the token',
    })
  }
}
export interface ProviderZone {
  id: string
  name: string
  account?: { id: string }
}
export interface DnsProvider {
  check(): Promise<void>
  zones(): Promise<ProviderZone[]>
  records(zone: string): Promise<DnsLiveRecord[]>
  record(zone: string, id: string): Promise<DnsLiveRecord>
  create(zone: string, record: DnsRecord): Promise<DnsLiveRecord>
  update(zone: string, id: string, record: DnsRecord): Promise<DnsLiveRecord>
  delete(zone: string, id: string): Promise<void>
}
const identifier = (value: string) => encodeURIComponent(value)
// URI's legacy priority is top-level in Cloudflare's API. Keep the form's
// structured representation consistent with other structured record types.
export function serializeDnsRecord(record: DnsRecord): DnsRecord {
  if (record.type !== 'URI') return record
  const { priority, ...data } = record.data!
  return { ...record, priority: Number(priority), data }
}
export class CloudflareDns implements DnsProvider {
  constructor(
    private token: string,
    private request: typeof fetch = fetch,
    /** The saved connection, whose last result is remembered. */
    private id?: string,
  ) {}
  private problem(
    kind: ProblemKind,
    status: 502 | 503,
    message: string,
    about = true,
  ) {
    return (about ? noteResult('dns', this.id, kind) : Promise.resolve()).then(
      () => {
        throw new ConnectionProblem(kind, status, message)
      },
    )
  }
  private async call<T>(
    path: string,
    method = 'GET',
    body?: DnsRecord | object,
  ): Promise<{ result: T; result_info?: { total_pages: number } }> {
    let response: Response
    try {
      response = await this.request(
        `https://api.cloudflare.com/client/v4${path}`,
        {
          method,
          headers: {
            Authorization: `Bearer ${this.token}`,
            'Content-Type': 'application/json',
          },
          body:
            body === undefined
              ? undefined
              : JSON.stringify(serializeDnsRecord(body as DnsRecord)),
          signal: AbortSignal.timeout(8000),
          redirect: 'error',
        },
      )
    } catch {
      return this.problem(
        'unreachable',
        503,
        method === 'GET'
          ? 'DNS provider unavailable'
          : 'DNS provider did not confirm the change. Refresh records before retrying.',
      )
    }
    if (response.status === 429)
      throw new HTTPException(429, {
        message: 'DNS provider rate limit reached; try again later',
      })
    if ([401, 403].includes(response.status))
      return this.problem(
        'refused',
        502,
        'DNS provider denied access; check token permissions',
        // Elsewhere it can also mean that one permission is missing.
        response.status === 401 || path.startsWith('/zones?'),
      )
    if (response.status === 404)
      throw new HTTPException(404, { message: 'DNS resource not found' })
    let result: {
      success: boolean
      result: T
      result_info?: { total_pages: number }
    }
    try {
      result = (await response.json()) as typeof result
    } catch {
      throw new HTTPException(502, { message: 'Invalid DNS provider response' })
    }
    if (!response.ok || !result.success)
      throw new HTTPException(response.status >= 500 ? 503 : 400, {
        message:
          response.status >= 500
            ? 'DNS provider unavailable; refresh before retrying a change'
            : 'DNS provider rejected the request; check record values and zone restrictions',
      })
    await noteResult('dns', this.id, null)
    return result
  }
  private async list<T>(path: string, perPage = 100): Promise<T[]> {
    const records: T[] = []
    for (let page = 1; page <= 100; page++) {
      const result = await this.call<T[]>(
        `${path}?per_page=${perPage}&page=${page}`,
      )
      if (!Array.isArray(result.result))
        throw new HTTPException(502, {
          message: 'Invalid DNS provider response',
        })
      records.push(...result.result)
      if (page >= (result.result_info?.total_pages ?? 1)) return records
    }
    throw new HTTPException(502, {
      message:
        'DNS provider result is too large; narrow the provider token zone scope',
    })
  }
  async check() {
    await this.zones()
  }
  zones() {
    // Cloudflare's zones endpoint caps pages at 50, unlike DNS records.
    return this.list<ProviderZone>('/zones', 50)
  }
  records(zone: string) {
    return this.list<DnsLiveRecord>(`/zones/${identifier(zone)}/dns_records`)
  }
  async record(zone: string, id: string) {
    return (
      await this.call<DnsLiveRecord>(
        `/zones/${identifier(zone)}/dns_records/${identifier(id)}`,
      )
    ).result
  }
  async create(zone: string, record: DnsRecord) {
    return (
      await this.call<DnsLiveRecord>(
        `/zones/${identifier(zone)}/dns_records`,
        'POST',
        record,
      )
    ).result
  }
  async update(zone: string, id: string, record: DnsRecord) {
    return (
      await this.call<DnsLiveRecord>(
        `/zones/${identifier(zone)}/dns_records/${identifier(id)}`,
        'PATCH',
        record,
      )
    ).result
  }
  async delete(zone: string, id: string) {
    await this.call(
      `/zones/${identifier(zone)}/dns_records/${identifier(id)}`,
      'DELETE',
    )
  }
  private async tunnel<T>(
    account: string,
    path: string,
    method: string,
    body?: object,
  ) {
    try {
      return (
        await this.call<T>(
          `/accounts/${identifier(account)}/cfd_tunnel${path}`,
          method,
          body,
        )
      ).result
    } catch (error) {
      if (error instanceof HTTPException && error.status === 502)
        throw new HTTPException(409, {
          message:
            'This Cloudflare token may not manage tunnels. Add the permission Account / Cloudflare Tunnel / Edit to it in Cloudflare, then retry.',
        })
      throw error
    }
  }
  createTunnel(account: string, name: string) {
    return this.tunnel<{ id: string; token: string }>(account, '', 'POST', {
      name,
      config_src: 'cloudflare',
    })
  }
  async configureTunnel(
    account: string,
    tunnel: string,
    routes: { hostname: string; service: string }[],
  ) {
    await this.tunnel(
      account,
      `/${identifier(tunnel)}/configurations`,
      'PUT',
      // Cloudflare requires a last rule for everything else.
      { config: { ingress: [...routes, { service: 'http_status:404' }] } },
    )
  }
  async deleteTunnel(account: string, tunnel: string) {
    await this.tunnel(account, `/${identifier(tunnel)}`, 'DELETE')
  }
  /** Point a name at a tunnel. Records that already exist are never replaced. */
  async publishTunnel(zone: string, name: string, tunnel: string) {
    const existing = (await this.records(zone)).filter(
      (record) =>
        record.name.toLowerCase() === name &&
        ['A', 'AAAA', 'CNAME'].includes(record.type),
    )
    if (existing.length)
      throw new HTTPException(409, {
        message: `${name} already has a DNS record. Remove it in Cloud DNS first, or choose another name.`,
      })
    return this.create(zone, {
      type: 'CNAME',
      name,
      content: `${tunnel}.cfargotunnel.com`,
      ttl: 1,
      proxied: true,
    } as DnsRecord)
  }
  /** Lead the same record to another tunnel, without a moment in between. */
  async followTunnel(zone: string, id: string, tunnel: string) {
    await this.update(zone, id, {
      content: `${tunnel}.cfargotunnel.com`,
    } as DnsRecord)
  }
  /** Remove that record, unless someone pointed it elsewhere since. */
  async unpublishTunnel(zone: string, id: string, tunnel: string) {
    const record = await this.record(zone, id)
    if (record.content === `${tunnel}.cfargotunnel.com`)
      await this.delete(zone, id)
  }
}

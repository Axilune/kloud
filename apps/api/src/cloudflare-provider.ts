import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import { CloudflareDns, decryptDnsToken } from './dns-provider.js'

export interface Tunnel {
  id: string
  external_id: string
  account_id: string
  connector_id: string
  provider_token: string
}
export const client = (encrypted: string) =>
  new CloudflareDns(decryptDnsToken(encrypted))

/** SQL for the state shown next to a route `r` with status `f`. */
export const cloudflareOpen = (r: string, f: string) =>
  `(${f}.reported>now()-interval '30 seconds' AND ${f}.status->>'applied' IS NOT NULL AND (${f}.status->'tunnels'->>(${r}.cloudflare_tunnel::text))::int>0 AND ${f}.status->'services'->>(${r}.id::text) IS NULL) IS TRUE`
export const cloudflareError = (r: string, f: string) =>
  `COALESCE(${f}.status->>'error',${f}.status->'services'->>(${r}.id::text))`

/** Before a connection is removed, nothing public may depend on it. */
export async function releaseProviderTunnels(
  db: Pick<PoolClient, 'query'>,
  provider: string,
) {
  const tunnels = (
    await db.query(
      `SELECT t.id,t.external_id,t.account_id,p.encrypted_token AS provider_token,
        EXISTS(SELECT 1 FROM service_domains WHERE cloudflare_tunnel=t.id) OR EXISTS(SELECT 1 FROM tunnels WHERE cloudflare_tunnel=t.id) AS used
       FROM cloudflare_tunnels t JOIN dns_providers p ON p.id=t.provider_id WHERE p.id=$1`,
      [provider],
    )
  ).rows as (Tunnel & { used: boolean })[]
  if (tunnels.some((tunnel) => tunnel.used))
    throw new HTTPException(409, {
      message:
        'Remove the domains that use Cloudflare Tunnel with this connection first',
    })
  for (const tunnel of tunnels)
    await client(tunnel.provider_token)
      .deleteTunnel(tunnel.account_id, tunnel.external_id)
      .catch((error) =>
        // The token may already be gone at Cloudflare. An unused tunnel left
        // there exposes nothing.
        console.error('Cloudflare tunnel was not removed:', error.message),
      )
}

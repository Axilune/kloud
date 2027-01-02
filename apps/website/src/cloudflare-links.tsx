import { ExternalLink } from 'lucide-react'
import { Button } from './components/ui/controls'

/** Opens Cloudflare with everything Kloud needs already selected. */
export const cloudflareTokenUrl = `https://dash.cloudflare.com/profile/api-tokens?${new URLSearchParams(
  {
    permissionGroupKeys: JSON.stringify([
      { key: 'zone', type: 'read' },
      { key: 'dns', type: 'edit' },
    ]),
    accountId: '*',
    zoneId: 'all',
    name: 'Axilune Kloud DNS',
  },
)}`

/** The Cloudflare domain a name belongs to, preferring the most specific. */
export const matchingZone = <T extends { name: string }>(
  zones: T[],
  hostname: string,
) =>
  zones
    .filter(({ name }) => hostname === name || hostname.endsWith(`.${name}`))
    .sort((a, b) => b.name.length - a.name.length)[0]

/** Cloudflare documents no way to preselect this one in a link. */
export function TunnelPermissionNote() {
  return (
    <p className="text-sm text-muted-foreground">
      To also use Cloudflare Tunnels, choose <strong>Add more</strong> under
      Permissions there and add{' '}
      <strong>Account / Cloudflare Tunnel / Edit</strong>.
    </p>
  )
}

const pages = [
  ['DNS', 'dns/records'],
  ['Security rules', 'security/security-rules'],
  ['Redirects and rules', 'rules/overview'],
  ['SSL/TLS', 'ssl-tls'],
  ['Caching', 'caching/configuration'],
  ['Traffic', 'security/analytics'],
] as const

/** Without a known account, Cloudflare asks which account and domain to use. */
export const cloudflareZoneUrl = (
  page: string,
  zone: string,
  account?: string | null,
) =>
  account
    ? `https://dash.cloudflare.com/${encodeURIComponent(account)}/${encodeURIComponent(zone)}/${page}`
    : `https://dash.cloudflare.com/?to=/:account/:zone/${page}`

export function CloudflareZoneLinks({
  zone,
  account,
}: {
  zone: string
  account?: string | null
}) {
  return (
    <nav
      aria-label={`${zone} in Cloudflare`}
      className="flex flex-wrap items-center gap-2"
    >
      <span className="text-sm text-muted-foreground">Open in Cloudflare:</span>
      {pages.map(([label, page]) => (
        <Button key={page} asChild size="sm" variant="outline">
          <a
            href={cloudflareZoneUrl(page, zone, account)}
            target="_blank"
            rel="noopener noreferrer"
          >
            {label}
            <ExternalLink data-icon="inline-end" aria-hidden="true" />
          </a>
        </Button>
      ))}
    </nav>
  )
}

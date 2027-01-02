import type { Domain } from '@kloud/protocol/platform'
import { useEffect, useState } from 'react'
import { api } from './api'
import {
  day,
  type CertificateDetails,
  type UploadedCertificate,
} from './certificate-dialog'
import { matchingZone } from './cloudflare-links'
import type { State } from './components/state-mark'
import { dnsMoved, type DnsStatus } from './domain-dns'
import type { GateInfo } from './gate-dialog'
import { effectiveAddresses, type ServerAddresses } from './server-addresses'
import type { AppRow } from './workspace'

/** What the page of one app knows about each of its domains. */
interface Details {
  id: string
  connector_id: string
  target_connector: string | null
  config: Domain
  certificate_state: 'ready' | 'pending' | 'error'
  certificate: CertificateDetails | null
  uploaded: UploadedCertificate | null
  gate?: GateInfo | null
  wildcard?: { name: string } | null
  dns_status?: DnsStatus
  cloudflare_tunnel?: string | null
  open?: boolean
  desired: string | null
  applied: string | null
  error: string | null
}
type Host = ServerAddresses & { id: string; name: string }
export interface Zone {
  id: string
  name: string
}
export interface AppRoute {
  app: AppRow
  url: string
  label: string
  hostname: string
  /** Absent until it is loaded, or for who may not see it. */
  details?: Details
  /** Where visitors arrive, when this person may know it. */
  server?: Host
  zone?: Zone
}

const pathOf = (app: AppRow) =>
  `/projects/${app.project}/services/${app.slug}/domains`

interface Loaded {
  domains: Map<string, Details[]>
  hosts: Map<string, Host[]>
  zones: Map<string, Zone[]>
}
/**
 * Every address of these apps. Kloud sends the details per app, so this asks
 * for them less often than other lists.
 */
export function useAppRoutes(apps: AppRow[], turn = 0): AppRoute[] {
  const [loaded, setLoaded] = useState<Loaded>()
  const mine = apps.filter((app) => app.addresses.some((item) => item.url))
  const key = mine
    .map((app) => `${app.project}/${app.slug}/${app.can_deploy}`)
    .join()
  useEffect(() => {
    if (!mine.length) return
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    // One app that cannot be read does not hide the others.
    const get = <T>(path: string, other: T) =>
      api<T>(path, 'GET', undefined, abort.signal).catch(() => other)
    const load = async () => {
      const projects = [...new Set(mine.map((app) => app.project))]
      const deployable = new Set(
        mine.filter((app) => app.can_deploy).map((app) => app.project),
      )
      const [domains, hosts, zones] = await Promise.all([
        Promise.all(
          mine.map(
            async (app) =>
              [pathOf(app), await get<Details[]>(pathOf(app), [])] as const,
          ),
        ),
        Promise.all(
          projects.map(
            async (project) =>
              [
                project,
                deployable.has(project)
                  ? await get<Host[]>(`/projects/${project}/hosts`, [])
                  : [],
              ] as const,
          ),
        ),
        Promise.all(
          projects.map(
            async (project) =>
              [
                project,
                (await get<{ zones?: Zone[] }>(`/projects/${project}/dns`, {}))
                  .zones ?? [],
              ] as const,
          ),
        ),
      ])
      if (abort.signal.aborted) return
      setLoaded({
        domains: new Map(domains),
        hosts: new Map(hosts),
        zones: new Map(zones),
      })
      timer = setTimeout(() => void load(), 30000)
    }
    void load()
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
    // The apps are new objects each time, and the key says when they differ.
  }, [key, turn])
  return mine.flatMap((app) =>
    app.addresses.flatMap(({ label, url }) => {
      if (!url) return []
      const { hostname, pathname } = new URL(url)
      const details = loaded?.domains
        .get(pathOf(app))
        ?.find(
          ({ config }) =>
            config.hostname === hostname && (config.path || '/') === pathname,
        )
      return [
        {
          app,
          url,
          label,
          hostname,
          details,
          server: loaded?.hosts
            .get(app.project)
            ?.find((host) => host.id === details?.connector_id),
          zone: matchingZone(loaded?.zones.get(app.project) ?? [], hostname),
        },
      ]
    }),
  )
}

/** The address its DNS record should have, if Kloud can know that. */
export function wantedAddress({ app, details, server }: AppRoute) {
  return app.can_deploy &&
    details &&
    !details.cloudflare_tunnel &&
    !details.wildcard
    ? effectiveAddresses(server).ipv4
    : ''
}
/** The record that Kloud made leads to where the server was before. */
export const pointsElsewhere = (route: AppRoute) =>
  !!wantedAddress(route) && dnsMoved(route.server, route.details?.dns_status)

export function routeState(route: AppRoute): { state: State; label?: string } {
  const { details } = route
  if (!details) return { state: route.app.state }
  if (details.error) return { state: 'failed', label: 'Not working' }
  if (pointsElsewhere(route))
    return { state: 'warning', label: 'Points elsewhere' }
  if (
    details.cloudflare_tunnel
      ? !details.open
      : !details.applied || details.applied !== details.desired
  )
    return { state: 'deploying', label: 'Being set up' }
  if (
    !details.cloudflare_tunnel &&
    details.config.https &&
    details.certificate_state !== 'ready'
  )
    return details.certificate_state === 'error'
      ? { state: 'failed', label: 'No certificate' }
      : { state: 'deploying', label: 'Getting a certificate' }
  return { state: 'running', label: 'Works' }
}
export function routeCertificate({ details }: AppRoute) {
  if (!details) return ''
  if (details.cloudflare_tunnel) return 'By Cloudflare'
  if (!details.config.https) return 'None, without HTTPS'
  if (details.wildcard) return 'Shared'
  if (details.certificate?.expires)
    return `Until ${day(details.certificate.expires)}`
  return details.certificate_state === 'error' ? 'Missing' : 'On its way'
}
/** The DNS record of this domain, which also remembers where it leads. */
export const recordPath = (route: AppRoute) =>
  route.details && `${pathOf(route.app)}/${route.details.id}/dns`

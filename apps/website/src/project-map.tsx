import { Link } from '@tanstack/react-router'
import {
  Box,
  ChevronRight,
  Database,
  Globe,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { api } from './api'
import {
  day,
  type CertificateDetails,
  type UploadedCertificate,
} from './certificate-dialog'
import { bytes } from './components'
import { StateIcon, stateLabel, type State } from './components/state-mark'
import { Card } from './components/ui/card'
import { Section } from './page'
import { appHref, type AppRow } from './workspace'

interface Route {
  config: { hostname: string; path: string }
  certificate: CertificateDetails | null
  uploaded: UploadedCertificate | null
  wildcard?: { expires: string | null } | null
  error: string | null
}

/** The domains of these apps, by what the list of apps calls them. */
function useRoutes(project: string, apps: AppRow[]) {
  const [routes, setRoutes] = useState<Record<string, Route>>({})
  const slugs = apps
    .filter((app) => app.addresses.some((address) => address.url))
    .map((app) => app.slug)
    .join()
  useEffect(() => {
    if (!slugs) return
    const abort = new AbortController()
    void Promise.allSettled(
      slugs
        .split(',')
        .map((slug) =>
          api<Route[]>(
            `/projects/${project}/services/${slug}/domains`,
            'GET',
            undefined,
            abort.signal,
          ),
        ),
    ).then((answers) => {
      if (abort.signal.aborted) return
      setRoutes(
        Object.fromEntries(
          answers
            .flatMap((answer) =>
              answer.status === 'fulfilled' ? answer.value : [],
            )
            .map((route) => [
              route.config.hostname +
                (route.config.path === '/' ? '' : route.config.path),
              route,
            ]),
        ),
      )
    })
    return () => abort.abort()
  }, [project, slugs])
  return routes
}

/** Where visitors arrive, what answers them and where the data is. */
export function ProjectMap({
  project,
  apps: all,
}: {
  project: string
  apps: AppRow[]
}) {
  const apps = all.filter((app) => app.type === 'service')
  const databases = all.filter((app) => app.type === 'database')
  const routes = useRoutes(project, apps)
  const addresses = apps.flatMap((app) =>
    app.addresses.map((address) => ({ app, ...address })),
  )
  // One app without anything around it has nothing to fit together.
  if (!apps.length || !(addresses.length || databases.length)) return null
  const columns = [
    !!addresses.length && (
      <Column key="addresses" title="Visitors arrive at">
        {addresses.map(({ app, label, url }) => {
          const route = url ? routes[label] : undefined
          const expires =
            route?.certificate?.expires ??
            route?.uploaded?.expires ??
            route?.wildcard?.expires
          return (
            <Item
              key={`${app.slug} ${label}`}
              icon={Globe}
              name={label}
              to={appHref(app)}
              tab="domains"
              detail={[
                `Leads to ${app.name}`,
                route?.error
                  ? 'not working'
                  : expires && `certificate valid until ${day(expires)}`,
              ]
                .filter(Boolean)
                .join(', ')}
              state={route && (route.error ? 'failed' : 'running')}
              stateText={route?.error ? 'Not working' : 'Works'}
            />
          )
        })}
      </Column>
    ),
    <Column key="apps" title="Apps">
      {apps.map((app) => (
        <Item
          key={app.slug}
          icon={Box}
          name={app.name}
          to={appHref(app)}
          detail={app.kind}
          state={app.state}
        />
      ))}
    </Column>,
    !!databases.length && (
      <Column key="databases" title="What they store in">
        {databases.map((app) => {
          const size = app.volumes.reduce((sum, item) => sum + item.size, 0)
          return (
            <Item
              key={app.id ?? app.slug}
              icon={Database}
              name={app.name}
              to={appHref(app)}
              detail={size ? `${app.kind}, ${bytes(size)}` : app.kind}
              state={app.state}
            />
          )
        })}
      </Column>
    ),
  ].filter(Boolean)
  return (
    <Section
      title="How it fits together"
      description="Drawn from the domains, ports and databases of this project."
    >
      <Card className="flex-row flex-wrap items-stretch gap-x-4 gap-y-5">
        {columns.map((column, index) => (
          <div
            key={index}
            className="flex min-w-0 flex-[1_1_min(240px,100%)] items-stretch gap-4"
          >
            {!!index && (
              <ChevronRight
                aria-hidden="true"
                className="size-[18px] shrink-0 self-center text-dim max-desk:hidden"
              />
            )}
            {column}
          </div>
        ))}
      </Card>
    </Section>
  )
}

function Column({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="min-w-0 flex-1">
      <h3 className="text-[12.5px] font-normal text-dim">{title}</h3>
      <ul className="m-0 mt-2.5 flex list-none flex-col gap-2.5 p-0">
        {children}
      </ul>
    </div>
  )
}
function Item({
  icon: Icon,
  name,
  detail,
  to,
  tab,
  state,
  stateText,
}: {
  icon: LucideIcon
  name: string
  detail: string
  to: string
  tab?: string
  state?: State
  stateText?: string
}) {
  return (
    <li>
      <Link
        to={to}
        search={tab ? { tab } : {}}
        className="flex items-center gap-3 rounded-lg border border-border bg-background px-[15px] py-3 hover:border-control-hover"
      >
        <Icon
          className="size-[17px] shrink-0 text-muted-foreground"
          strokeWidth={1.8}
          aria-hidden="true"
        />
        <span className="min-w-0 flex-1">
          <span className="block font-semibold break-words">{name}</span>
          <span className="block text-[12.5px] leading-normal break-words text-muted-foreground">
            {detail}
          </span>
        </span>
        {state && (
          <>
            <StateIcon state={state} />
            <span className="sr-only">{stateText ?? stateLabel(state)}</span>
          </>
        )}
      </Link>
    </li>
  )
}

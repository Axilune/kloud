import { Link, useNavigate } from '@tanstack/react-router'
import {
  Copy,
  ExternalLink,
  MoreHorizontal,
  Plus,
  Settings2,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { hasServer, type Project } from '../api'
import {
  pointsElsewhere,
  routeCertificate,
  routeState,
  useAppRoutes,
  wantedAddress,
  type AppRoute,
} from '../app-routes'
import { Callout } from '../components/callout'
import { StateMark } from '../components/state-mark'
import { TableCard } from '../components/ui/card'
import { Button } from '../components/ui/controls'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu'
import { Field, FieldLabel } from '../components/ui/field'
import { Form } from '../components/ui/form'
import { SearchSelect } from '../components/ui/search-select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table'
import { copyText } from '../copy-text'
import { DnsPage } from '../dns'
import { describeGate } from '../gate-dialog'
import { activeTab, Nothing, Page, Section } from '../page'
import { appHref, useWorkspace, type AppRow } from '../workspace'
import { Wildcards } from './wildcards'

export function DomainsPage({
  tab: wanted,
  project: wantedProject,
}: {
  tab?: string
  project?: string
}) {
  const { apps, projects, user } = useWorkspace()
  const [chosen, setChosen] = useState(wantedProject ?? '')
  useEffect(() => setChosen(wantedProject ?? ''), [wantedProject])
  // The button of a tab sits in the header, and the tab knows what it does.
  const [header, setHeader] = useState<HTMLElement | null>(null)
  const [adding, setAdding] = useState(false)
  const [turn, setTurn] = useState(0)
  const tabs = [
    { id: 'addresses', label: 'Addresses' },
    ...(projects.length ? [{ id: 'records', label: 'DNS records' }] : []),
    ...(hasServer(user, 'dns.manage')
      ? [{ id: 'wildcards', label: 'Wildcard domains' }]
      : []),
  ]
  const tab = activeTab(tabs, wanted)
  const routes = useAppRoutes(tab === 'wildcards' ? [] : apps, turn)
  const project =
    projects.find((item) => item.slug === chosen)?.slug ?? projects[0]?.slug
  const able = apps.filter((app) => app.type === 'service' && app.can_deploy)
  return (
    <Page
      title="Domains"
      lead="Every address of your apps, and how each one is doing."
      actions={
        <>
          {tab === 'addresses' && !!able.length && (
            <Button variant="primary" onClick={() => setAdding(true)}>
              <Plus aria-hidden="true" />
              Add a domain
            </Button>
          )}
          <div ref={setHeader} className="contents" />
        </>
      }
      tabs={tabs}
      tab={tab}
    >
      {tab === 'addresses' && <Addresses routes={routes} />}
      {tab === 'wildcards' && <Wildcards header={header} />}
      {tab === 'records' && project && (
        <DnsPage
          key={project}
          user={user}
          projects={projects as unknown as Project[]}
          project={project}
          onProject={setChosen}
          routes={routes.filter((route) => route.app.project === project)}
          header={header}
          onFixed={() => setTurn((n) => n + 1)}
        />
      )}
      {adding && <ChooseApp apps={able} onClose={() => setAdding(false)} />}
    </Page>
  )
}

/** A domain belongs to an app, so the rest happens on its page. */
function ChooseApp({ apps, onClose }: { apps: AppRow[]; onClose: () => void }) {
  const navigate = useNavigate()
  const { projects } = useWorkspace()
  const keyOf = (app: AppRow) => `${app.project}/${app.slug}`
  const [chosen, setChosen] = useState(keyOf(apps[0]!))
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>Add a domain</DialogTitle>
        <DialogDescription>
          Choose the app that visitors should get to. You type the domain on the
          next page.
        </DialogDescription>
        <Form
          onSubmit={(event) => {
            event.preventDefault()
            const app = apps.find((item) => keyOf(item) === chosen)
            if (app)
              void navigate({ to: appHref(app), search: { tab: 'domains' } })
          }}
        >
          <Field>
            <FieldLabel>App</FieldLabel>
            <SearchSelect
              value={chosen}
              onChange={(event) => setChosen(event.target.value)}
            >
              {apps.map((app) => {
                const home = projects.find((item) => item.slug === app.project)
                return (
                  <option key={keyOf(app)} value={keyOf(app)}>
                    {home && !home.standalone
                      ? `${app.name} (${home.name})`
                      : app.name}
                  </option>
                )
              })}
            </SearchSelect>
          </Field>
          <DialogFooter>
            <Button type="button" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary">Continue</Button>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  )
}

/** Names that share a certificate come last, and those without a zone too. */
function groupsOf(routes: AppRoute[]) {
  const groups = new Map<
    string,
    { title: string; detail: string; order: number; routes: AppRoute[] }
  >()
  for (const route of routes) {
    const shared = route.details?.wildcard?.name
    const [id, title, detail, order] = shared
      ? ([
          `*.${shared}`,
          shared,
          'These names share one certificate, so they are not listed anywhere.',
          1,
        ] as const)
      : route.zone
        ? ([
            route.zone.id,
            route.zone.name,
            'In Cloudflare, connected',
            0,
          ] as const)
        : ([
            '',
            'Other addresses',
            'Their domain is not connected, so you manage its DNS records yourself.',
            2,
          ] as const)
    const group = groups.get(id) ?? { title, detail, order, routes: [] }
    group.routes.push(route)
    groups.set(id, group)
  }
  return [...groups.values()].sort(
    (a, b) => a.order - b.order || a.title.localeCompare(b.title),
  )
}

function Addresses({ routes }: { routes: AppRoute[] }) {
  const moved = routes.filter(pointsElsewhere)
  if (!routes.length)
    return (
      <Nothing title="No addresses yet">
        <p className="max-w-[56ch] text-[13px] text-muted-foreground">
          Open an app and choose Domains to give it one.
        </p>
        <Button asChild>
          <Link to="/apps">Open apps</Link>
        </Button>
      </Nothing>
    )
  return (
    <>
      {moved.map((route) => (
        <Callout
          key={route.url}
          tone="warning"
          title={`${route.hostname} points somewhere else`}
          action={
            <Button asChild variant="primary">
              {route.zone ? (
                <Link
                  to="/domains"
                  search={{ tab: 'records', project: route.app.project }}
                >
                  Fix the record
                </Link>
              ) : (
                <Link to={appHref(route.app)} search={{ tab: 'domains' }}>
                  See the record
                </Link>
              )}
            </Button>
          }
        >
          Its record was made for {route.details?.dns_status?.A?.address}, and{' '}
          {route.server?.name} is at {wantedAddress(route)} now.{' '}
          {route.zone
            ? 'Cloudflare is connected, so Kloud can change it.'
            : 'Change it where you manage the domain.'}
        </Callout>
      ))}
      {groupsOf(routes).map((group) => (
        <Section
          key={`${group.order}/${group.title}`}
          title={group.title}
          description={group.detail}
        >
          <AddressTable routes={group.routes} />
        </Section>
      ))}
    </>
  )
}

function AddressTable({ routes }: { routes: AppRoute[] }) {
  return (
    <TableCard>
      <Table className="table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead>Address</TableHead>
            <TableHead className="w-[16%] max-sm:hidden">Goes to</TableHead>
            <TableHead className="w-[12%] max-desk:hidden">Server</TableHead>
            <TableHead className="w-[17%] max-desk:hidden">
              Certificate
            </TableHead>
            <TableHead className="w-[180px] max-sm:hidden">State</TableHead>
            <TableHead className="w-[60px]">
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {routes.map((route) => {
            const { app, details, url, label } = route
            const { state, label: word } = routeState(route)
            const notes = [
              details?.cloudflare_tunnel && 'Through a Cloudflare Tunnel.',
              describeGate(details?.gate),
              details?.target_connector &&
                route.server &&
                `Visitors arrive at ${route.server.name}.`,
            ].filter(Boolean)
            const problem = details?.error || details?.certificate?.error
            return (
              <TableRow key={`${app.project}/${app.slug}/${url}`}>
                <TableCell className="whitespace-normal">
                  <a
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    className="font-semibold [overflow-wrap:anywhere] hover:underline"
                  >
                    {label}
                  </a>
                  {!!notes.length && (
                    <p className="mt-0.5 text-[12.5px] text-muted-foreground">
                      {notes.join(' ')}
                    </p>
                  )}
                  {problem && (
                    <p className="mt-0.5 text-[12.5px] break-words text-status-danger">
                      {problem}
                    </p>
                  )}
                  <p className="mt-0.5 text-[12.5px] text-muted-foreground sm:hidden">
                    Leads to {app.name}
                  </p>
                  <StateMark
                    state={state}
                    label={word}
                    className="mt-1 sm:hidden"
                  />
                </TableCell>
                <TableCell className="truncate max-sm:hidden">
                  <Link
                    to={appHref(app)}
                    className="text-primary hover:underline"
                  >
                    {app.name}
                  </Link>
                </TableCell>
                <TableCell className="truncate text-[13px] text-muted-foreground max-desk:hidden">
                  {app.servers.join(', ')}
                </TableCell>
                <TableCell className="text-[13px] whitespace-normal text-muted-foreground max-desk:hidden">
                  {routeCertificate(route)}
                </TableCell>
                <TableCell className="max-sm:hidden">
                  <StateMark state={state} label={word} />
                </TableCell>
                <TableCell className="text-right">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Actions for ${label}`}
                      >
                        <MoreHorizontal aria-hidden="true" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem asChild>
                        <a href={url} target="_blank" rel="noreferrer">
                          <ExternalLink aria-hidden="true" />
                          Open it
                        </a>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() => void copyText(url).catch(() => {})}
                      >
                        <Copy aria-hidden="true" />
                        Copy the address
                      </DropdownMenuItem>
                      <DropdownMenuItem asChild>
                        <Link to={appHref(app)} search={{ tab: 'domains' }}>
                          <Settings2 aria-hidden="true" />
                          Change it
                        </Link>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </TableCard>
  )
}

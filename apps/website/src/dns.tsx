import { SearchSelect } from './components/ui/search-select'
import { useConfirmation } from './components/ui/confirmation-dialog'
import { Separator } from '@/components/ui/separator'
import {
  Table,
  TableHeader,
  TableRow,
  TableHead,
  TableBody,
  TableCell,
} from '@/components/ui/table'
import {
  FieldGroup,
  Field,
  FieldLabel,
  FieldSet,
  FieldLegend,
} from '@/components/ui/field'
import { Form } from '@/components/ui/form'
import { TableCard, Card } from './components/ui/card'
import { Link } from '@tanstack/react-router'
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight, Folder, Plus, RefreshCw, Trash2 } from 'lucide-react'
import {
  dnsActions,
  dnsFields,
  dnsTypes,
  dnsRecordSchema,
  type DnsAction,
  type DnsRule,
  type DnsGrant,
  type DnsRecord,
  type DnsLiveRecord,
} from '@kloud/protocol/dns'
import { api, hasServer, type Project, type User } from './api'
import { recordPath, wantedAddress, type AppRoute } from './app-routes'
import { CloudflareZoneLinks } from './cloudflare-links'
import { ErrorMessage, useLive, usePolling } from './components'
import { SearchField } from './components/search-field'
import { StateMark } from './components/state-mark'
import { Badge } from './components/ui/badge'
import { ToggleGroup, ToggleGroupItem } from './components/ui/toggle-group'
import { Button, Input, Checkbox } from './components/ui/controls'
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from './components/ui/dialog'
import { Filters, Nothing, Row, RowList, Section } from './page'
import { useAction } from './use-action'
import { useWildcards } from './wildcard-names'
import { useWorkspace } from './workspace'

type ZoneChoice = {
  id: string
  name: string
  provider_name: string
  origin: string
  account_id?: string | null
}
type ZoneRecords = { records: DnsLiveRecord[]; creation_scopes: DnsRule[] }
type ManagedZone = {
  id: string
  name: string
  delegations: { project: string; rules: DnsRule[] }[]
}
const fullRule = (): DnsRule => ({
  kind: 'zone',
  target: null,
  types: [...dnsTypes],
  actions: [...dnsActions],
})
const message = (e: unknown) =>
  e instanceof Error ? e.message : 'Request failed'

function writeScopesOverlap(a: DnsRule, b: DnsRule, records: DnsLiveRecord[]) {
  if (
    !a.actions.some((v) => v !== 'read') ||
    !b.actions.some((v) => v !== 'read') ||
    !a.types.some((t) => b.types.includes(t))
  )
    return false
  if (a.kind === 'zone' || b.kind === 'zone') return true
  if (a.kind === 'record' || b.kind === 'record') {
    if (a.kind === 'record' && b.kind === 'record') return a.target === b.target
    const id = a.kind === 'record' ? a : b,
      scope = a.kind === 'record' ? b : a,
      record = records.find((r) => r.id === id.target)
    return (
      !!record &&
      scope.types.includes(record.type) &&
      id.types.includes(record.type) &&
      (scope.kind === 'name'
        ? record.name === scope.target
        : record.name === scope.target ||
          record.name.endsWith(`.${scope.target}`))
    )
  }
  if (a.kind === 'name' && b.kind === 'name') return a.target === b.target
  if (a.kind === 'name')
    return a.target === b.target || a.target!.endsWith(`.${b.target}`)
  if (b.kind === 'name')
    return b.target === a.target || b.target!.endsWith(`.${a.target}`)
  return (
    a.target === b.target ||
    a.target!.endsWith(`.${b.target}`) ||
    b.target!.endsWith(`.${a.target}`)
  )
}

export function DnsRuleEditor({
  rules,
  onChange,
  records = [],
  allowed = [fullRule()],
}: {
  rules: DnsRule[]
  onChange: (rules: DnsRule[]) => void
  records?: DnsLiveRecord[]
  allowed?: DnsRule[]
}) {
  const [kind, setKind] = useState<DnsRule['kind']>(allowed[0]?.kind ?? 'zone'),
    [target, setTarget] = useState(allowed[0]?.target ?? '')
  const availableTypes = dnsTypes.filter((t) =>
    allowed.some((r) => r.types.includes(t)),
  )
  const availableActions = dnsActions.filter(
    (a) =>
      (kind !== 'record' || a !== 'create') &&
      allowed.some((r) => r.actions.includes(a)),
  )
  const [types, setTypes] = useState<string[]>([]),
    [actions, setActions] = useState<DnsAction[]>(['read'])
  return (
    <div className="flex flex-col gap-3 min-w-0">
      <ul className="flex flex-col gap-2">
        {rules.map((r, i) => (
          <li
            key={i}
            className="flex flex-wrap items-center gap-3 rounded border border-border p-3 text-sm"
          >
            <span className="min-w-0 flex-1 break-all">
              {r.kind === 'zone' ? 'Whole zone' : `${r.kind}: ${r.target}`} ·{' '}
              {r.types.join(', ')} · {r.actions.join(', ')}
            </span>
            <Button
              type="button"
              aria-label={`Remove DNS rule ${i + 1}`}
              onClick={() => onChange(rules.filter((_, j) => j !== i))}
            >
              <Trash2 data-icon="inline-start" />
            </Button>
          </li>
        ))}
      </ul>
      <FieldGroup className="grid min-w-0 gap-4 sm:grid-cols-2 sm:items-end">
        <Field>
          <FieldLabel>Scope</FieldLabel>
          <SearchSelect
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as DnsRule['kind'])
              setTarget('')
            }}
          >
            {allowed.some((r) => r.kind === 'zone') && (
              <option value="zone">Whole zone</option>
            )}
            <option value="name">Exact name</option>
            {allowed.some((r) => r.kind === 'zone' || r.kind === 'subtree') && (
              <option value="subtree">Name and descendants</option>
            )}
            <option value="record">Existing record</option>
          </SearchSelect>
        </Field>
        {kind === 'record' ? (
          <Field>
            <FieldLabel>Record</FieldLabel>
            <SearchSelect
              value={target}
              onChange={(e) => setTarget(e.target.value)}
            >
              <option value="">Choose record</option>
              {records.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} · {r.type} · {r.content ?? r.id}
                </option>
              ))}
            </SearchSelect>
          </Field>
        ) : (
          kind !== 'zone' && (
            <Field>
              <FieldLabel>Fully qualified DNS name</FieldLabel>
              <Input
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                placeholder="voice.example.com"
              />
            </Field>
          )
        )}
      </FieldGroup>
      <FieldSet className="flex flex-wrap gap-3">
        <FieldLegend className="text-sm text-muted-foreground mb-2">
          Record types
        </FieldLegend>
        {availableTypes.map((type) => (
          <Field orientation="horizontal" key={type} className="checkbox">
            <Checkbox
              checked={types.includes(type)}
              onCheckedChange={(checked) =>
                setTypes(
                  checked ? [...types, type] : types.filter((t) => t !== type),
                )
              }
            />
            <FieldLabel>{type}</FieldLabel>
          </Field>
        ))}
      </FieldSet>
      <FieldSet className="flex flex-wrap gap-3">
        <FieldLegend className="text-sm text-muted-foreground mb-2">
          Actions
        </FieldLegend>
        {availableActions.map((action) => (
          <Field orientation="horizontal" key={action} className="checkbox">
            <Checkbox
              checked={actions.includes(action)}
              onCheckedChange={(checked) =>
                setActions(
                  checked
                    ? [...actions, action]
                    : actions.filter((a) => a !== action),
                )
              }
            />
            <FieldLabel>{action}</FieldLabel>
          </Field>
        ))}
      </FieldSet>
      <Button
        type="button"
        disabled={
          !types.length ||
          !actions.some((a) => availableActions.includes(a)) ||
          (kind !== 'zone' && !target)
        }
        onClick={async () => {
          onChange([
            ...rules,
            {
              kind,
              target: kind === 'zone' ? null : target,
              types: types.filter((t) => availableTypes.includes(t)),
              actions: actions.filter((a) => availableActions.includes(a)),
            },
          ])
        }}
      >
        <Plus data-icon="inline-start" />
        Add DNS rule
      </Button>
      <p className="text-sm text-muted-foreground">
        Write actions include read. Exact and subtree rules include future
        matching records. Wildcard names are literal.
      </p>
    </div>
  )
}

/** What each project may change in the domains of one connection. */
export function ProviderZones({
  base,
  projects,
  revision,
  action,
  disabled,
}: {
  base: string
  projects: Project[]
  revision: number
  action: (path: string, method: string, body?: unknown) => Promise<boolean>
  disabled: boolean
}) {
  const { confirm, confirmationDialog } = useConfirmation()
  const { data, error } = usePolling<ManagedZone[]>(`${base}/zones`, revision)
  const [zone, setZone] = useState(''),
    [target, setTarget] = useState(''),
    [editing, setEditing] = useState(false)
  const current = data?.find((z) => z.id === zone)
  const live = usePolling<DnsLiveRecord[]>(
    current && current.delegations.length > 1
      ? `${base}/zones/${zone}/records`
      : null,
    revision,
  )
  const overlaps =
    current?.delegations.flatMap((a, i) =>
      current.delegations
        .slice(i + 1)
        .filter((b) =>
          a.rules.some((ar) =>
            b.rules.some((br) => writeScopesOverlap(ar, br, live.data ?? [])),
          ),
        )
        .map(
          (b) =>
            `${projects.find((p) => p.slug === a.project)?.name ?? a.project} and ${projects.find((p) => p.slug === b.project)?.name ?? b.project}`,
        ),
    ) ?? []
  return (
    <FieldGroup className="flex min-w-0 flex-col gap-4 pt-4">
      {confirmationDialog}
      <Separator className="basis-full" />
      <ErrorMessage message={error} />
      <Field>
        <FieldLabel>Discovered zone</FieldLabel>
        <SearchSelect
          value={zone}
          onChange={(e) => {
            setZone(e.target.value)
            setEditing(false)
          }}
        >
          <option value="">Choose zone</option>
          {data?.map((z) => (
            <option key={z.id} value={z.id}>
              {z.name}
            </option>
          ))}
        </SearchSelect>
      </Field>
      {data?.length === 0 && (
        <p>Discover zones to begin. Discovery grants no project access.</p>
      )}
      {current && (
        <>
          <h3>Project delegations</h3>
          {current.delegations.map((d) => (
            <Card
              size="compact"
              key={d.project}
              className="flex flex-col gap-2"
            >
              <strong>
                {projects.find((p) => p.slug === d.project)?.name ?? d.project}
              </strong>
              <ul className="text-sm text-muted-foreground">
                {d.rules.map((r, i) => (
                  <li key={i}>
                    {r.kind}: {r.target ?? current.name} · {r.types.join(', ')}{' '}
                    · {r.actions.join(', ')}
                  </li>
                ))}
              </ul>
              <Button
                disabled={disabled}
                onClick={async () => {
                  setTarget(d.project)
                  setEditing(true)
                }}
              >
                Edit delegation
              </Button>
              <Button
                disabled={disabled}
                variant="destructive"
                onClick={async () => {
                  if (
                    await confirm({
                      title: 'Revoke project zone access?',
                      description: 'Live DNS records will remain.',
                      actionLabel: 'Revoke access',
                      variant: 'destructive',
                    })
                  )
                    void action(
                      `${base}/zones/${zone}/projects/${d.project}`,
                      'PUT',
                      { rules: [] },
                    )
                }}
              >
                Revoke access
              </Button>
            </Card>
          ))}
          {current.delegations.length > 1 && (
            <p className="text-sm text-muted-foreground">
              This zone is shared. Projects with matching writable scopes edit
              the same live records.
            </p>
          )}
          {overlaps.length > 0 && (
            <p className="text-sm text-muted-foreground">
              Overlapping write access: {overlaps.join('; ')}. These projects
              can change the same records.
            </p>
          )}
          <Field>
            <FieldLabel>Project</FieldLabel>
            <SearchSelect
              value={target}
              onChange={(e) => {
                setTarget(e.target.value)
                setEditing(false)
              }}
            >
              <option value="">Choose project</option>
              {projects.map((p) => (
                <option key={p.slug} value={p.slug}>
                  {p.name}
                </option>
              ))}
            </SearchSelect>
          </Field>
          <Button
            disabled={!target || disabled}
            onClick={() => setEditing(true)}
          >
            Configure access
          </Button>
          {editing && target && (
            <DelegationEditor
              key={`${zone}:${target}:${revision}`}
              base={base}
              zone={current}
              target={target}
              action={action}
              disabled={disabled}
            />
          )}
        </>
      )}
    </FieldGroup>
  )
}
function DelegationEditor({
  base,
  zone,
  target,
  action,
  disabled,
}: {
  base: string
  zone: ManagedZone
  target: string
  action: (path: string, method: string, body?: unknown) => Promise<boolean>
  disabled: boolean
}) {
  const [rules, setRules] = useState(
    zone.delegations.find((d) => d.project === target)?.rules ?? [],
  )
  const records = usePolling<DnsLiveRecord[]>(
    `${base}/zones/${zone.id}/records`,
  )
  return (
    <FieldSet disabled={disabled} className="flex flex-col gap-4">
      <FieldLegend className="font-medium">Access to {zone.name}</FieldLegend>
      <ErrorMessage message={records.error} />
      <DnsRuleEditor rules={rules} onChange={setRules} records={records.data} />
      <Button
        onClick={() =>
          void action(`${base}/zones/${zone.id}/projects/${target}`, 'PUT', {
            rules,
          })
        }
      >
        Save project DNS access
      </Button>
    </FieldSet>
  )
}

/** The first record of a domain that leads to another place than its app. */
interface Fix {
  route: AppRoute
  record: DnsLiveRecord
  address: string
}
function fixesFor(routes: AppRoute[], records: DnsLiveRecord[]): Fix[] {
  const seen = new Set<string>()
  return routes.flatMap((route) => {
    const address = wantedAddress(route)
    if (!address || seen.has(route.hostname)) return []
    seen.add(route.hostname)
    const mine = records.filter(
      (record) => record.type === 'A' && record.name === route.hostname,
    )
    // With several addresses, somebody has set it up on purpose.
    const [record] = mine
    return mine.length === 1 &&
      record!.content !== address &&
      record!.actions?.includes('update')
      ? [{ route, record: record!, address }]
      : []
  })
}

export function DnsPage({
  user,
  projects,
  project,
  onProject,
  routes,
  header,
  onFixed,
}: {
  user: User
  projects: Project[]
  project: string
  onProject: (project: string) => void
  /** The addresses of the apps of this project. */
  routes: AppRoute[]
  /** Where the main button of this page goes. */
  header: HTMLElement | null
  onFixed: () => void
}) {
  const [revision, setRevision] = useState(0),
    [zone, setZone] = useState('')
  const base = `/projects/${project}/dns`,
    zones = usePolling<{ can_manage_providers: boolean; zones: ZoneChoice[] }>(
      base,
      revision,
    )
  const choices = zones.data?.zones ?? []
  const selected = choices.find((z) => z.id === zone) ?? choices[0]
  const several = new Set(choices.map((z) => z.provider_name)).size > 1
  const refresh = () => setRevision((n) => n + 1)
  const pickers = (
    <>
      {projects.length > 1 && (
        <SearchSelect
          aria-label="Domains of"
          value={project}
          onChange={(e) => onProject(e.target.value)}
        >
          {projects.map((item) => (
            <option key={item.slug} value={item.slug}>
              {item.name}
            </option>
          ))}
        </SearchSelect>
      )}
      {!!choices.length && (
        <SearchSelect
          aria-label="Domain"
          value={selected?.id ?? ''}
          onChange={(e) => setZone(e.target.value)}
        >
          {choices.map((z) => (
            <option key={z.id} value={z.id}>
              {several ? `${z.name} (${z.provider_name})` : z.name}
            </option>
          ))}
        </SearchSelect>
      )}
    </>
  )
  return (
    <>
      <ErrorMessage message={zones.error} />
      {selected ? (
        <DnsRecords
          key={selected.id}
          base={`${base}/zones/${selected.id}/records`}
          zone={selected}
          project={project}
          routes={routes}
          pickers={pickers}
          header={header}
          revision={revision}
          refresh={refresh}
          onFixed={onFixed}
        />
      ) : (
        <>
          {projects.length > 1 && <Filters>{pickers}</Filters>}
          {zones.data && (
            <Nothing title="No domain is connected here">
              <p className="max-w-[56ch] text-[13px] text-muted-foreground">
                Once a domain is connected with Cloudflare and this project may
                use it, its records show up here.
              </p>
              {hasServer(user, 'dns.manage') && (
                <Button asChild>
                  <Link to="/connect/cloudflare">Connect Cloudflare</Link>
                </Button>
              )}
            </Nothing>
          )}
        </>
      )}
      {selected?.origin === 'server' && hasServer(user, 'dns.manage') && (
        <ZoneAccess key={`access-${selected.id}`} zone={selected} />
      )}
    </>
  )
}

const valueOf = (record: DnsLiveRecord) =>
  record.content ?? JSON.stringify(record.data)
/** `@` is the domain itself, as in Cloudflare. */
const nameIn = (zone: string, name: string) =>
  name === zone
    ? '@'
    : name.endsWith(`.${zone}`)
      ? name.slice(0, -zone.length - 1)
      : name

function DnsRecords({
  base,
  zone,
  project,
  routes,
  pickers,
  header,
  revision,
  refresh,
  onFixed,
}: {
  base: string
  zone: ZoneChoice
  project: string
  routes: AppRoute[]
  pickers: ReactNode
  header: HTMLElement | null
  revision: number
  refresh: () => void
  onFixed: () => void
}) {
  const { list } = useWorkspace()
  const { confirm, confirmationDialog } = useConfirmation()
  const { data, error } = usePolling<ZoneRecords>(base, revision)
  const wildcards = useWildcards(`project=${project}`)
  const [query, setQuery] = useState(''),
    [type, setType] = useState(''),
    [use, setUse] = useState('all'),
    [left, setLeft] = useState<string[]>([]),
    [edit, setEdit] = useState<DnsLiveRecord | 'new' | null>(null)
  const { busy, error: failed, run } = useAction(refresh)

  const fixes = fixesFor(routes, data?.records ?? [])
  // Also apps of other projects, as they can share a domain.
  const names = new Map<string, string[]>()
  for (const app of list?.apps ?? [])
    for (const { url } of app.addresses) {
      if (!url) continue
      const { hostname } = new URL(url)
      const known = names.get(hostname) ?? []
      if (!known.includes(app.name)) names.set(hostname, [...known, app.name])
    }
  const usedBy = (record: DnsLiveRecord) => {
    if (!['A', 'AAAA', 'CNAME'].includes(record.type)) return ''
    if (wildcards.some((item) => `*.${item.name}` === record.name))
      return 'Wildcard'
    return names.get(record.name)?.join(', ') ?? ''
  }
  const needle = query.trim().toLowerCase()
  const records = data?.records.filter(
    (record) =>
      (!type || record.type === type) &&
      (use === 'all' || (use === 'apps') === !!usedBy(record)) &&
      `${record.name} ${valueOf(record)}`.toLowerCase().includes(needle),
  )

  async function remove(record: DnsLiveRecord) {
    if (
      await confirm({
        title: `Delete ${record.type} ${record.name}?`,
        description:
          'This DNS record is removed from Cloudflare. Whatever relies on it may no longer be reachable.',
        actionLabel: 'Delete record',
        variant: 'destructive',
      })
    )
      await run('delete', () => api(`${base}/${record.id}`, 'DELETE'))
  }
  async function change({ route, record, address }: Fix) {
    const { id, actions: _, ...rest } = record
    const done = await run('fix', async () => {
      const body = dnsRecordSchema.parse({
        // Empty fields of a record are not valid when it is sent back.
        ...Object.fromEntries(
          Object.entries(rest).filter(
            ([, value]) => value !== null && value !== undefined,
          ),
        ),
        content: address,
      })
      await api(`${base}/${id}`, 'PUT', body)
      // Kloud remembers where the record leads. Without the right to create
      // records it cannot, and the record itself is fine.
      const path = recordPath(route)
      if (path)
        await api(path, 'POST', { zone: zone.id, type: 'A', address }).catch(
          () => {},
        )
    })
    if (done) onFixed()
  }
  const open = fixes.filter(({ record }) => !left.includes(record.id))
  return (
    <>
      {confirmationDialog}
      {header &&
        !!data?.creation_scopes.length &&
        createPortal(
          <Button variant="primary" onClick={() => setEdit('new')}>
            <Plus aria-hidden="true" />
            Add a record
          </Button>,
          header,
        )}
      <div className="flex min-w-0 flex-col gap-3.5">
        <ErrorMessage message={failed || error} />
        <Filters>
          {pickers}
          <SearchField
            label="Find a record"
            className="max-sm:col-span-2"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <SearchSelect
            aria-label="Type"
            value={type}
            onChange={(e) => setType(e.target.value)}
          >
            <option value="">All types</option>
            {dnsTypes.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </SearchSelect>
          <div className="flex items-center gap-2 max-sm:col-span-2">
            <ToggleGroup
              type="single"
              aria-label="What it is for"
              value={use}
              onValueChange={(value) => value && setUse(value)}
            >
              <ToggleGroupItem value="all">All</ToggleGroupItem>
              <ToggleGroupItem value="apps">For apps</ToggleGroupItem>
              <ToggleGroupItem value="other">Others</ToggleGroupItem>
            </ToggleGroup>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Read the records again"
              title="Read the records again"
              onClick={refresh}
            >
              <RefreshCw aria-hidden="true" />
            </Button>
          </div>
        </Filters>
        {open.map((fix) => (
          <Card
            key={fix.record.id}
            role="group"
            aria-label={`Change ${fix.record.name}`}
            className="flex-row flex-wrap items-center gap-2.5 border-warning-border"
          >
            <div className="min-w-0 flex-[1_1_300px]">
              <p className="font-semibold break-words">
                Change {fix.record.name}
              </p>
              <p className="mt-2 flex flex-wrap items-center gap-x-3.5 gap-y-2 text-[13px] text-muted-foreground">
                <del className="font-mono text-[12.5px] text-status-danger">
                  {fix.record.content}
                </del>
                <ChevronRight className="size-[15px]" aria-hidden="true" />
                <span className="sr-only">becomes</span>
                <ins className="font-mono text-[12.5px] text-status-success no-underline">
                  {fix.address}
                </ins>
                <span>
                  The address of {fix.route.server?.name}, where{' '}
                  {fix.route.app.name} gets its visitors. Nothing else is
                  touched.
                </span>
              </p>
            </div>
            <Button onClick={() => setLeft((ids) => [...ids, fix.record.id])}>
              Leave it
            </Button>
            <Button
              variant="primary"
              disabled={!!busy}
              onClick={() => void change(fix)}
            >
              {busy === 'fix' ? 'Changing…' : 'Change the record'}
            </Button>
          </Card>
        ))}
        {!data && !error && (
          <p className="text-[13px] text-muted-foreground">Loading records…</p>
        )}
        {records && !records.length && <Nothing title="No matching records" />}
        {!!records?.length && (
          <TableCard>
            <Table className="min-w-[680px] table-fixed">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[10%]">Type</TableHead>
                  <TableHead className="w-[21%]">Name</TableHead>
                  <TableHead>Value</TableHead>
                  <TableHead className="w-[13%]">Cloudflare</TableHead>
                  <TableHead className="w-[16%]">Used by</TableHead>
                  <TableHead className="w-[130px]">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {records.map((record) => {
                  const used = usedBy(record)
                  const wrong = fixes.some((fix) => fix.record === record)
                  return (
                    <TableRow key={record.id}>
                      <TableCell>
                        <Badge variant="secondary" className="font-mono">
                          {record.type}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-mono text-[12.5px] [overflow-wrap:anywhere] whitespace-normal">
                        {nameIn(zone.name, record.name)}
                      </TableCell>
                      <TableCell className="font-mono text-[12.5px] [overflow-wrap:anywhere] whitespace-normal">
                        {valueOf(record)}
                      </TableCell>
                      <TableCell className="text-[13px] text-muted-foreground">
                        {record.proxied ? (
                          <Badge
                            variant="secondary"
                            className="text-status-warning"
                          >
                            Proxied
                          </Badge>
                        ) : (
                          'Direct'
                        )}
                        {record.ttl !== 1 && (
                          <span className="block text-[12.5px] text-dim">
                            TTL {record.ttl}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-normal">
                        {used ? (
                          <StateMark
                            state={wrong ? 'warning' : 'done'}
                            label={wrong ? `${used}, wrong` : used}
                            className="whitespace-normal"
                          />
                        ) : (
                          <span className="text-[13px] text-dim">No app</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1">
                          {record.actions?.includes('update') && (
                            <Button
                              size="sm"
                              disabled={!!busy}
                              aria-label={`Change ${record.type} ${record.name}`}
                              onClick={() => setEdit(record)}
                            >
                              Change
                            </Button>
                          )}
                          {record.actions?.includes('delete') && (
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              disabled={!!busy}
                              aria-label={`Delete ${record.type} ${record.name}`}
                              title="Delete"
                              onClick={() => void remove(record)}
                            >
                              <Trash2 aria-hidden="true" />
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </TableCard>
        )}
        <CloudflareZoneLinks zone={zone.name} account={zone.account_id} />
      </div>
      <Dialog
        open={edit !== null}
        onOpenChange={(value) => {
          if (!value && !busy) setEdit(null)
        }}
      >
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
          <DialogTitle>
            {edit === 'new' ? 'Add a DNS record' : 'Change a DNS record'}
          </DialogTitle>
          <DialogDescription>
            This changes the live records in Cloudflare.
          </DialogDescription>
          {edit && (
            <DnsRecordEditor
              key={typeof edit === 'string' ? edit : edit.id}
              record={edit === 'new' ? undefined : edit}
              scopes={data?.creation_scopes ?? []}
              busy={!!busy}
              onSave={async (body) => {
                // The form shows what went wrong, right where it is fixed.
                await api(
                  edit === 'new' ? base : `${base}/${edit.id}`,
                  edit === 'new' ? 'POST' : 'PUT',
                  body,
                )
                setEdit(null)
                refresh()
              }}
            />
          )}
          <Button type="button" disabled={!!busy} onClick={() => setEdit(null)}>
            Cancel
          </Button>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** What one rule allows, such as "Names below sam.example.com". */
export function describeRule(rule: DnsRule, zone: string) {
  const where =
    rule.kind === 'zone'
      ? `Every record of ${zone}`
      : rule.kind === 'name'
        ? `Only ${rule.target}`
        : rule.kind === 'subtree'
          ? `${rule.target} and names below it`
          : 'One existing record'
  const limits = [
    rule.types.length < dnsTypes.length && rule.types.join(', '),
    rule.actions.length < dnsActions.length && `may ${rule.actions.join(', ')}`,
  ].filter(Boolean)
  return limits.length ? `${where} (${limits.join('; ')})` : where
}

/** Which projects may change this domain, for who manages its connection. */
function ZoneAccess({ zone }: { zone: ZoneChoice }) {
  const [turn, setTurn] = useState(0)
  const [found, setFound] = useState<{ base: string; zone: ManagedZone }>()
  const [error, setError] = useState('')
  const [all, setAll] = useState(false)
  const [target, setTarget] = useState<string>()
  const { data: projects } = useLive<{ slug: string; name: string }[]>(
    '/admin/dns/projects',
  )
  const action = useAction(() => {
    setTarget(undefined)
    setTurn((n) => n + 1)
  })
  const { confirm, confirmationDialog } = useConfirmation()
  useEffect(() => {
    let stopped = false
    // A domain does not say which connection it came from.
    void (async () => {
      const providers = await api<{ id: string }[]>('/admin/dns/providers')
      const lists = await Promise.all(
        providers.map(async ({ id }) => {
          const base = `/admin/dns/providers/${id}`
          const zones = await api<ManagedZone[]>(`${base}/zones`)
          return zones.map((item) => ({ base, zone: item }))
        }),
      )
      if (!stopped)
        setFound(lists.flat().find((item) => item.zone.id === zone.id))
    })().catch((e) => !stopped && setError(message(e)))
    return () => {
      stopped = true
    }
  }, [zone.id, turn])
  if (!found) return <ErrorMessage message={error} />
  const nameOf = (slug: string) =>
    projects?.find((item) => item.slug === slug)?.name ?? slug
  const rows = found.zone.delegations
  const shown = all ? rows : rows.slice(0, 6)
  const without = (projects ?? []).filter(
    (item) => !rows.some((row) => row.project === item.slug),
  )
  return (
    <Section
      title="Who may change what"
      action={
        <Button size="sm" onClick={() => setTarget('')}>
          <Plus aria-hidden="true" />
          Add a project
        </Button>
      }
    >
      {confirmationDialog}
      <ErrorMessage
        message={error || (target === undefined ? action.error : '')}
      />
      {rows.length ? (
        <RowList>
          {shown.map((row) => (
            <Row
              icon={
                <Folder
                  className="size-4 shrink-0 self-center text-dim"
                  aria-hidden="true"
                />
              }
              key={row.project}
              title={nameOf(row.project)}
              detail={row.rules
                .map((rule) => describeRule(rule, zone.name))
                .join('. ')}
            >
              <Button
                size="sm"
                aria-label={`Change what ${nameOf(row.project)} may do`}
                onClick={() => setTarget(row.project)}
              >
                Change
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={!!action.busy}
                aria-label={`Stop ${nameOf(row.project)}`}
                onClick={async () => {
                  if (
                    await confirm({
                      title: `Stop ${nameOf(row.project)} from using ${zone.name}?`,
                      description:
                        'The project can no longer see or change these records. The records themselves stay.',
                      actionLabel: 'Stop access',
                      variant: 'destructive',
                    })
                  )
                    void action.run('stop', () =>
                      api(
                        `${found.base}/zones/${zone.id}/projects/${row.project}`,
                        'PUT',
                        { rules: [] },
                      ),
                    )
                }}
              >
                Stop access
              </Button>
            </Row>
          ))}
        </RowList>
      ) : (
        <Nothing title="No project may use this domain yet" />
      )}
      {rows.length > shown.length && (
        <div className="flex justify-center">
          <Button onClick={() => setAll(true)}>Show all {rows.length}</Button>
        </div>
      )}
      <Dialog
        open={target !== undefined}
        onOpenChange={(open) => !open && setTarget(undefined)}
      >
        <DialogContent className="max-w-2xl">
          <DialogTitle>
            {target && rows.some((row) => row.project === target)
              ? `What ${nameOf(target)} may change`
              : 'Add a project'}
          </DialogTitle>
          <DialogDescription>
            A project can only see and change the records that these rules
            cover.
          </DialogDescription>
          <ErrorMessage message={action.error} />
          {!rows.some((row) => row.project === target) && (
            <Field>
              <FieldLabel>Project</FieldLabel>
              <SearchSelect
                value={target ?? ''}
                onChange={(e) => setTarget(e.target.value)}
              >
                <option value="">Choose project</option>
                {/* Those with rules already open with these filled in. */}
                {[
                  ...rows.map((row) => row.project),
                  ...without.map((p) => p.slug),
                ].map((slug) => (
                  <option key={slug} value={slug}>
                    {nameOf(slug)}
                  </option>
                ))}
              </SearchSelect>
            </Field>
          )}
          {target && (
            <DelegationEditor
              key={target}
              base={found.base}
              zone={found.zone}
              target={target}
              disabled={!!action.busy}
              action={(path, method, body) =>
                action.run('save', () => api(path, method, body))
              }
            />
          )}
        </DialogContent>
      </Dialog>
    </Section>
  )
}

export function DnsRecordEditor({
  record,
  scopes,
  busy,
  onSave,
}: {
  record?: DnsLiveRecord
  scopes: DnsRule[]
  busy: boolean
  onSave: (r: DnsRecord) => Promise<void>
}) {
  const permittedTypes = record
    ? dnsTypes
    : dnsTypes.filter((t) => scopes.some((s) => s.types.includes(t)))
  const [type, setType] = useState(record?.type ?? permittedTypes[0] ?? 'A'),
    [error, setError] = useState('')
  const [name, setName] = useState(
    record?.name ?? scopes.find((s) => s.kind === 'name')?.target ?? '',
  )
  const fields = dnsFields[type] ?? {}
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setError('')
    const values = new FormData(e.currentTarget)
    const structured = !Object.hasOwn(fields, 'content')
    const entries = Object.fromEntries(
      Object.entries(fields).map(([key, spec]) => [
        key,
        typeof spec === 'number' ||
        (type === 'LOC' &&
          ['altitude', 'size', 'precision_horz', 'precision_vert'].includes(
            key,
          ))
          ? Number(values.get(key))
          : String(values.get(key) ?? ''),
      ]),
    )
    const body = {
      type,
      name,
      ttl: Number(values.get('ttl')),
      ...(structured ? { data: entries } : entries),
      ...(['A', 'AAAA', 'CNAME'].includes(type)
        ? {
            proxied: values.get('proxied') === 'on',
            settings: {
              ipv4_only: values.get('ipv4_only') === 'on',
              ipv6_only: values.get('ipv6_only') === 'on',
            },
          }
        : {}),
      comment: String(values.get('comment') ?? ''),
      tags: String(values.get('tags') ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    }
    const parsed = dnsRecordSchema.safeParse(body)
    if (!parsed.success) {
      setError(
        parsed.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; '),
      )
      return
    }
    void onSave(parsed.data).catch((e) => setError(message(e)))
  }
  return (
    <Form onSubmit={submit} className="flex flex-col gap-4 mt-4">
      <ErrorMessage message={error} />
      <FieldSet disabled={busy} className="flex flex-col gap-4">
        <FieldGroup className="flex flex-wrap gap-3 flex-row">
          <Field>
            <FieldLabel>Record type</FieldLabel>
            <SearchSelect
              value={type}
              onChange={(e) => setType(e.target.value)}
            >
              {permittedTypes.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </SearchSelect>
          </Field>
          <Field>
            <FieldLabel>DNS name</FieldLabel>
            <Input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
        </FieldGroup>
        {!record && (
          <p className="text-sm text-muted-foreground">
            Allowed creation scopes:{' '}
            {scopes
              .map(
                (s) =>
                  `${s.kind}: ${s.target ?? 'whole zone'} (${s.types.join(', ')})`,
              )
              .join('; ')}
          </p>
        )}
        <div key={type} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {Object.entries(fields).map(([key, spec]) => {
            const numeric =
              typeof spec === 'number' ||
              (type === 'LOC' &&
                [
                  'altitude',
                  'size',
                  'precision_horz',
                  'precision_vert',
                ].includes(key))
            const value =
              record?.type === type
                ? (record.data?.[key] ??
                  (record as unknown as Record<string, unknown>)[key])
                : undefined
            return (
              <Field key={key}>
                <FieldLabel>
                  {key === 'content' ? spec : key.replaceAll('_', ' ')}
                </FieldLabel>
                <Input
                  name={key}
                  required
                  type={numeric ? 'number' : 'text'}
                  step={numeric ? 'any' : undefined}
                  max={typeof spec === 'number' ? spec : undefined}
                  defaultValue={String(value ?? (numeric ? 0 : ''))}
                />
              </Field>
            )
          })}
        </div>
        <Field>
          <FieldLabel>TTL (1 = automatic)</FieldLabel>
          <Input
            type="number"
            required
            name="ttl"
            defaultValue={record?.ttl ?? 1}
          />
        </Field>
        {['A', 'AAAA', 'CNAME'].includes(type) && (
          <Field orientation="horizontal" className="checkbox">
            <Checkbox name="proxied" defaultChecked={record?.proxied} />
            <FieldLabel>Cloudflare proxy</FieldLabel>
          </Field>
        )}
        {['A', 'AAAA', 'CNAME'].includes(type) && (
          <FieldGroup className="flex flex-wrap gap-3 flex-row">
            <Field orientation="horizontal" className="checkbox">
              <Checkbox
                name="ipv4_only"
                defaultChecked={record?.settings?.ipv4_only}
              />
              <FieldLabel>Proxy IPv4 only</FieldLabel>
            </Field>
            <Field orientation="horizontal" className="checkbox">
              <Checkbox
                name="ipv6_only"
                defaultChecked={record?.settings?.ipv6_only}
              />
              <FieldLabel>Proxy IPv6 only</FieldLabel>
            </Field>
          </FieldGroup>
        )}
        <Field>
          <FieldLabel>Comment</FieldLabel>
          <Input name="comment" defaultValue={record?.comment ?? ''} />
        </Field>
        <Field>
          <FieldLabel>Tags (comma-separated)</FieldLabel>
          <Input name="tags" defaultValue={record?.tags?.join(', ') ?? ''} />
        </Field>
        <Button disabled={busy} type="submit">
          {busy ? 'Saving…' : 'Save DNS record'}
        </Button>
      </FieldSet>
    </Form>
  )
}

export function DnsMemberGrants({
  project,
  grants,
  onChange,
  disabled,
}: {
  project: string
  grants: DnsGrant[]
  onChange: (v: DnsGrant[]) => void
  disabled: boolean
}) {
  const zones = usePolling<{ zones: (ZoneChoice & { rules: DnsRule[] })[] }>(
    `/projects/${project}/dns/access-scopes`,
  )
  const [zone, setZone] = useState(''),
    current = zones.data?.zones.find((z) => z.id === zone)
  const records = usePolling<ZoneRecords>(
    zone ? `/projects/${project}/dns/zones/${zone}/records` : null,
  )
  return (
    <FieldSet disabled={disabled} className="flex flex-col gap-3">
      <FieldLegend className="font-medium">Cloud DNS permissions</FieldLegend>
      <ErrorMessage message={zones.error} />
      {disabled ? (
        <p className="text-sm text-muted-foreground">
          Project administrators receive all DNS access delegated to this
          project.
        </p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            Members receive only these grants, within the project’s delegation.
          </p>
          <ul>
            {grants
              .filter((g) => !zones.data?.zones.some((z) => z.id === g.zone_id))
              .map((g, i) => (
                <li key={i}>
                  Unavailable zone · {g.kind}: {g.target ?? 'whole zone'}{' '}
                  <Button
                    type="button"
                    onClick={() =>
                      onChange(grants.filter((item) => item !== g))
                    }
                  >
                    Remove grant
                  </Button>
                </li>
              ))}
          </ul>
          <Field>
            <FieldLabel>Domain</FieldLabel>
            <SearchSelect
              value={zone}
              onChange={(e) => setZone(e.target.value)}
            >
              <option value="">Choose domain</option>
              {zones.data?.zones.map((z) => (
                <option key={z.id} value={z.id}>
                  {z.name}
                </option>
              ))}
            </SearchSelect>
          </Field>
          {current && (
            <>
              <p className="text-sm text-muted-foreground">
                Project limits:{' '}
                {current.rules
                  .map(
                    (r) =>
                      `${r.kind}: ${r.target ?? current.name} (${r.types.join(', ')}; ${r.actions.join(', ')})`,
                  )
                  .join('; ')}
              </p>
              <ErrorMessage message={records.error} />
              <DnsRuleEditor
                key={zone}
                allowed={current.rules}
                rules={grants
                  .filter((g) => g.zone_id === zone)
                  .map(({ zone_id: _, ...r }) => r)}
                records={records.data?.records}
                onChange={(rules) =>
                  onChange([
                    ...grants.filter((g) => g.zone_id !== zone),
                    ...rules.map((r) => ({ ...r, zone_id: zone })),
                  ])
                }
              />
            </>
          )}
        </>
      )}
    </FieldSet>
  )
}

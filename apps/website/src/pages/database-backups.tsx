import { useNavigate } from '@tanstack/react-router'
import { Download, Ellipsis, LoaderCircle, Trash2, Upload } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  databaseEngines,
  restoreProblem,
  type DatabaseEngine,
} from '@kloud/protocol/databases'
import { api, organizationApiPath } from '../api'
import { bytes, ErrorMessage, useLive } from '../components'
import { StateMark } from '../components/state-mark'
import { Badge } from '../components/ui/badge'
import { Card, TableCard } from '../components/ui/card'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { Button, Checkbox, Input } from '../components/ui/controls'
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
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from '../components/ui/field'
import { Form } from '../components/ui/form'
import { SearchSelect } from '../components/ui/search-select'
import { Switch } from '../components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table'
import { cn } from '@/lib/utils'
import { Columns, Facts, Nothing, Row, RowList, Section } from '../page'
import { useAction } from '../use-action'
import { ago } from '../workspace'
import { organizationSlug } from '../organization-switcher'

export interface Resource {
  id: string
  name: string
  slug: string
  connector_id: string
  state: string
  engine: DatabaseEngine
  version: string
  permissions: Record<string, boolean>
}
export interface List {
  resources: Resource[]
  can_create: boolean
  can_restore: boolean
  can_destinations: boolean
  can_manage_access: boolean
}
export interface Destination {
  id: string
  name: string
  kind: 'disk' | 's3'
  connector_id: string
  built_in?: boolean
  /** S3 storage that runs on the server of these databases. */
  same_server?: boolean
}
interface Item {
  name: string
  bytes: number
}
export interface Archive {
  id: string
  state: string
  destination_name: string
  /** Gone when it was made by hand, or its schedule was deleted. */
  policy?: string | null
  created: string
  metadata: {
    size?: number
    error?: string
    kind?: 'disk' | 's3'
    sourceVersion?: string
    rdb?: number
    native?: boolean
    partial?: boolean
    items?: string[] | null
    before_restore?: boolean
  }
}
export interface Detail {
  public?: { hostname: string; port: number } | null
  items?: Item[] | null
  items_read?: string | null
  /** Missing while its container is not there. */
  runtime?: { state: string } | null
  /** Whether its server can show the log as it happens. */
  live_logs?: boolean
  jobs: {
    id: string
    kind: string
    state: string
    created: string
    log: string
    result: any
    has_import?: boolean
  }[]
  archives: Archive[]
  policies: {
    id: string
    name: string
    enabled: boolean
    next_run: string
    config: {
      cron?: string
      timezone?: string
      tables?: string[] | null
      destinations?: { destination: string; keep?: number }[]
    }
  }[]
}
export interface Host {
  id: string
  name: string
  seen: string | null
}

/** Asks again until there is an answer, for work that a server does. */
export async function until<T>(
  load: () => Promise<T>,
  done: (value: T) => boolean,
  signal?: AbortSignal,
) {
  for (;;) {
    signal?.throwIfAborted()
    const value = await load()
    if (done(value)) return value
    await new Promise((resolve) => setTimeout(resolve, 1500))
  }
}
const few = (items: string[], most = 4) =>
  items.length > most
    ? `${items.slice(0, most).join(', ')} and ${items.length - most} more`
    : items.join(', ')
const one = (items: 'tables' | 'collections') => items.slice(0, -1)

/** Copies of one moment, which one job made in up to two places. */
export function madeBackups(detail?: Detail) {
  const found = new Map<string, Archive[]>()
  for (const item of detail?.archives ?? [])
    if (item.state !== 'pruned')
      found.set(item.created, [...(found.get(item.created) ?? []), item])
  return [...found.values()]
}
type Day = { date: Date; state: 'made' | 'failed' | 'none' }
/** What became of the backups of each day, the oldest first. */
export function backupDays(detail: Detail, count = 14, now = new Date()) {
  const key = (date: Date) => date.toDateString()
  const made = new Set<string>(),
    failed = new Set<string>()
  // One that was deleted later was still made on its day.
  for (const item of detail.archives)
    if (!item.metadata.before_restore)
      (item.state === 'failed' ? failed : made).add(key(new Date(item.created)))
  for (const job of detail.jobs)
    if (job.kind === 'backup' && job.state === 'failed')
      failed.add(key(new Date(job.created)))
  return Array.from({ length: count }, (_, index): Day => {
    const date = new Date(now)
    date.setDate(date.getDate() - (count - 1 - index))
    return {
      date,
      state: failed.has(key(date))
        ? 'failed'
        : made.has(key(date))
          ? 'made'
          : 'none',
    }
  })
}
/** One bar for each day. The shape says the same as the colour. */
export function BackupDays({
  detail,
  size = 'small',
}: {
  detail: Detail
  size?: 'small' | 'large'
}) {
  const days = backupDays(detail)
  const count = (state: Day['state']) =>
    days.filter((day) => day.state === state).length
  const named = (day: Day) =>
    day.date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
  const broken = days.filter((day) => day.state === 'failed')
  const text = [
    `${count('made')} ${count('made') === 1 ? 'day' : 'days'} with a backup`,
    broken.length && `did not work on ${broken.map(named).join(', ')}`,
    count('none') && `${count('none')} without one`,
  ]
    .filter(Boolean)
    .join(', ')
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div
        role="img"
        aria-label={`Last 14 days: ${text}`}
        className={cn('flex', size === 'large' ? 'gap-1.5' : 'gap-[3px]')}
      >
        {days.map((day) => (
          <span
            key={day.date.toDateString()}
            title={`${named(day)}: ${
              day.state === 'made'
                ? 'made'
                : day.state === 'failed'
                  ? 'did not work'
                  : 'none'
            }`}
            className={cn(
              'rounded-[2px] border',
              size === 'large' ? 'h-8 flex-1' : 'h-5 w-2',
              day.state === 'made'
                ? 'border-primary bg-primary'
                : day.state === 'failed'
                  ? 'border-status-danger'
                  : 'border-border',
            )}
          />
        ))}
      </div>
      {size === 'large' && (
        <div className="flex justify-between gap-3 text-[12.5px] text-muted-foreground">
          <span>{named(days[0]!)}</span>
          {!!broken.length && (
            <span className="text-center text-status-danger">
              Did not work on {broken.map(named).join(', ')}
            </span>
          )}
          <span>Today</span>
        </div>
      )}
    </div>
  )
}

export function DatabaseBackups({
  project,
  resource,
  list,
  detail,
  hosts,
  refresh,
}: {
  project: string
  resource: Resource
  list?: List
  detail?: Detail
  hosts: Host[]
  refresh: () => void
}) {
  const base = `/projects/${project}/databases`
  const path = `${base}/${resource.id}`
  const may = resource.permissions
  const engine = databaseEngines[resource.engine]
  const { data: destinations } = useLive<Destination[]>(
    `${base}/destinations/list`,
  )
  const action = useAction(refresh)
  const { confirm, confirmationDialog } = useConfirmation()
  const [dialog, setDialog] = useState<
    'schedule' | 'place' | 'upload' | Archive[]
  >()
  const [place, setPlace] = useState<Place>()
  const [fetching, setFetching] = useState('')
  const abort = useRef<AbortController>(undefined)
  useEffect(() => () => abort.current?.abort(), [])
  const storages = (destinations ?? []).filter(
    (item) =>
      item.connector_id === resource.connector_id &&
      !item.built_in &&
      item.kind === 's3',
  )
  const nameOf = (id: string) =>
    destinations?.find((item) => item.id === id)?.name ?? 'a removed place'
  const backups = madeBackups(detail)
  const complete = backups
    .flat()
    .filter((archive) => archive.state === 'complete')
  const running = detail?.jobs.find(
    (job) =>
      ['backup', 'replace'].includes(job.kind) &&
      ['queued', 'running'].includes(job.state),
  )
  const close = () => {
    setDialog(undefined)
    refresh()
  }
  const download = (archive: Archive) =>
    void action.run('download', async () => {
      abort.current = new AbortController()
      const { signal } = abort.current
      setFetching(archive.id)
      try {
        const { id } = await api<{ id: string }>(
          `${path}/archives/${archive.id}/download`,
          'POST',
        )
        const answer = await until(
          () =>
            api<{ ready: boolean; error: string | null }>(
              `${path}/downloads/${id}`,
            ),
          (value) => value.ready || !!value.error,
          signal,
        )
        if (answer.error) throw new Error(answer.error)
        window.location.assign(
          organizationApiPath(`${path}/downloads/${id}/file`),
        )
      } finally {
        setFetching('')
      }
    })
  const remove = async (archive: Archive) => {
    if (
      await confirm({
        title: 'Delete this backup?',
        description: `The backup of ${moment(archive.created)} is removed from ${archive.destination_name}. This cannot be undone.`,
        actionLabel: 'Delete backup',
        variant: 'destructive',
      })
    )
      void action.run('remove', () =>
        api(`${path}/archives/${archive.id}`, 'DELETE'),
      )
  }
  const what = (tables: string[] | null | undefined) =>
    tables ? `Only ${few(tables)}` : 'Everything'
  const side = (
    <>
      <Section
        title="Schedule"
        action={
          may.backup && (
            <Button size="sm" onClick={() => setDialog('schedule')}>
              Add a schedule
            </Button>
          )
        }
      >
        {detail && !detail.policies.length && (
          <Card>
            <p className="text-[13px] text-muted-foreground">
              Nothing is backed up automatically yet.
            </p>
          </Card>
        )}
        {detail?.policies.map((policy) => (
          <Card key={policy.id}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-[17px] leading-snug font-semibold">
                  {policy.name}
                </h3>
                {policy.config.timezone && (
                  <p className="mt-0.5 text-[13px] text-muted-foreground">
                    In the time of {policy.config.timezone}
                  </p>
                )}
              </div>
              {may.backup && (
                <Switch
                  aria-label={`Run ${policy.name} on schedule`}
                  checked={policy.enabled}
                  disabled={!!action.busy}
                  onCheckedChange={(enabled) =>
                    void action.run('policy', () =>
                      api(`${path}/policies/${policy.id}`, 'PUT', { enabled }),
                    )
                  }
                />
              )}
            </div>
            <Facts
              items={[
                [
                  'Next one',
                  policy.enabled ? moment(policy.next_run) : 'Paused',
                ],
                ['What', what(policy.config.tables)],
                !!destinations && [
                  'Kept on',
                  policy.config.destinations?.map((item) => (
                    <span key={item.destination} className="block">
                      {nameOf(item.destination)}
                      {item.keep ? `, the last ${item.keep}` : ', all of them'}
                    </span>
                  )),
                ],
              ]}
            />
            {policy.config.destinations?.some(
              (item) =>
                destinations?.find((d) => d.id === item.destination)
                  ?.same_server,
            ) && (
              <p className="text-[13px] text-status-warning">
                That storage runs on the same server as this database. If the
                server is lost, both are.
              </p>
            )}
            {may.backup && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button
                  size="sm"
                  disabled={!!action.busy}
                  onClick={() =>
                    void action.run('backup', () =>
                      api(`${path}/backups`, 'POST', {
                        policy: policy.id,
                        request_key: crypto.randomUUID(),
                      }),
                    )
                  }
                >
                  Run now
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  title="Delete schedule"
                  aria-label={`Delete schedule ${policy.name}`}
                  disabled={!!action.busy}
                  onClick={async () => {
                    if (
                      await confirm({
                        title: `Delete the schedule ${policy.name}?`,
                        description:
                          'No new backups are made by it. The ones that exist stay until you delete them.',
                        actionLabel: 'Delete schedule',
                        variant: 'destructive',
                      })
                    )
                      void action.run('remove', () =>
                        api(`${path}/policies/${policy.id}`, 'DELETE'),
                      )
                  }}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </div>
            )}
          </Card>
        ))}
      </Section>
      {list?.can_destinations && (
        <Section
          title="Where backups go"
          action={
            <Button size="sm" onClick={() => setDialog('place')}>
              Add a place
            </Button>
          }
        >
          {storages.length ? (
            <RowList>
              {storages.map((item) => (
                <Row key={item.id} title={item.name} detail="S3 storage">
                  <Button
                    size="sm"
                    disabled={!!action.busy}
                    aria-label={`Change ${item.name}`}
                    onClick={() =>
                      void action.run('place', async () => {
                        setPlace(await loadPlace(base, item.id))
                        setDialog('place')
                      })
                    }
                  >
                    Change
                  </Button>
                </Row>
              ))}
            </RowList>
          ) : (
            <p className="text-[13px] text-muted-foreground">
              Backups stay on the server of this database. An S3 storage keeps
              them when that server is lost.
            </p>
          )}
        </Section>
      )}
    </>
  )
  return (
    <>
      {confirmationDialog}
      <ErrorMessage message={action.error} />
      <Columns side={side}>
        <Section
          title="Backups"
          action={
            may.restore && (
              <Button onClick={() => setDialog('upload')}>
                <Upload aria-hidden="true" />
                Restore from a file
              </Button>
            )
          }
        >
          {running && (
            <StateMark
              state="deploying"
              label={
                running.kind === 'backup'
                  ? 'A backup is being made'
                  : 'A backup is being restored'
              }
            />
          )}
          {detail && !backups.length && <Nothing title="No backups yet" />}
          {!!backups.length && (
            <TableCard>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Made</TableHead>
                    <TableHead>Size</TableHead>
                    <TableHead>Kept on</TableHead>
                    <TableHead>
                      <span className="sr-only">State</span>
                    </TableHead>
                    <TableHead>
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {backups.map((copies) => (
                    <BackupRow
                      key={copies[0]!.created}
                      copies={copies}
                      what={what}
                      may={may}
                      busy={!!action.busy}
                      fetching={fetching}
                      onRestore={setDialog}
                      onDownload={download}
                      onDelete={(archive) => void remove(archive)}
                    />
                  ))}
                </TableBody>
              </Table>
            </TableCard>
          )}
          <p className="max-w-[72ch] text-[13px] text-muted-foreground">
            {!!complete.length &&
              `These take ${bytes(
                complete.reduce(
                  (sum, archive) => sum + (archive.metadata.size ?? 0),
                  0,
                ),
              )} together. `}
            {may.restore &&
              'A restore first shows what it replaces, and keeps what was there as a backup. '}
            {!engine.items &&
              `${engine.label} is always backed up and restored as a whole. It has no tables to choose from.`}
          </p>
        </Section>
      </Columns>
      {dialog === 'schedule' && (
        <BackupDialog base={base} resource={resource} planned onClose={close} />
      )}
      {dialog === 'place' && (
        <PlaceDialog
          base={base}
          place={place}
          connector={resource.connector_id}
          server={
            hosts.find((item) => item.id === resource.connector_id)?.name ??
            'the server'
          }
          onClose={() => {
            setPlace(undefined)
            close()
          }}
        />
      )}
      {dialog && (dialog === 'upload' || typeof dialog === 'object') && (
        <RestoreDialog
          project={project}
          resource={resource}
          resources={list?.resources ?? [resource]}
          canCreate={!!list?.can_restore}
          copies={typeof dialog === 'object' ? dialog : []}
          onClose={close}
        />
      )}
    </>
  )
}
const moment = (date: string) =>
  new Date(date).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })

function BackupRow({
  copies,
  what,
  may,
  busy,
  fetching,
  onRestore,
  onDownload,
  onDelete,
}: {
  copies: Archive[]
  what: (tables: string[] | null | undefined) => string
  may: Record<string, boolean>
  busy: boolean
  fetching: string
  onRestore: (copies: Archive[]) => void
  onDownload: (archive: Archive) => void
  onDelete: (archive: Archive) => void
}) {
  // The one on the server itself comes first, because it is the fastest.
  const good = copies
    .filter((item) => item.state === 'complete')
    .sort(
      (a, b) =>
        Number(b.metadata.kind === 'disk') - Number(a.metadata.kind === 'disk'),
    )
  const bad = copies.filter((item) => item.state !== 'complete')
  const first = good[0]
  const { created, policy, metadata } = first ?? copies[0]!
  const when = moment(created)
  const several = good.length > 1
  return (
    <TableRow>
      <TableCell className="min-w-44 whitespace-normal">
        <div className="font-semibold whitespace-nowrap">{when}</div>
        <div className="mt-0.5 text-[12.5px] break-words text-muted-foreground">
          {[
            metadata.before_restore && 'Before a restore',
            policy && 'From a schedule',
            metadata.partial && what(metadata.items),
          ]
            .filter(Boolean)
            .join('. ')}
          {bad.map(
            (item) =>
              item.metadata.error && (
                <span key={item.id} className="block text-status-danger">
                  {item.destination_name}: {item.metadata.error}
                </span>
              ),
          )}
        </div>
      </TableCell>
      <TableCell className="text-muted-foreground">
        {first ? bytes(first.metadata.size ?? 0) : ''}
      </TableCell>
      <TableCell>
        <div className="flex flex-wrap gap-1.5">
          {good.map((item) => (
            <Badge key={item.id} variant="secondary">
              {item.destination_name}
            </Badge>
          ))}
        </div>
      </TableCell>
      <TableCell>
        {bad.length ? (
          <StateMark
            state="failed"
            label={
              good.length
                ? `Not on ${bad.map((item) => item.destination_name).join(', ')}`
                : 'Did not work'
            }
          />
        ) : good.every((item) => item.metadata.kind === 'disk') ? (
          <StateMark state="warning" label="Only on its server" />
        ) : (
          <StateMark state="done" label="Complete" />
        )}
      </TableCell>
      <TableCell>
        <div className="flex items-center justify-end gap-1.5">
          {first && may.restore && (
            <>
              <Button
                size="sm"
                aria-label={`Restore the backup of ${when}`}
                onClick={() => onRestore(good)}
              >
                Restore
              </Button>
              <Button
                size="icon-sm"
                title={fetching === first.id ? 'Fetching…' : 'Download'}
                aria-label={`Download the backup of ${when}`}
                aria-busy={fetching === first.id}
                disabled={busy}
                onClick={() => onDownload(first)}
              >
                {fetching === first.id ? (
                  <LoaderCircle className="animate-spin" aria-hidden="true" />
                ) : (
                  <Download aria-hidden="true" />
                )}
              </Button>
            </>
          )}
          {first && may.backup && !several && (
            <Button
              variant="ghost"
              size="icon-sm"
              title="Delete backup"
              aria-label={`Delete backup of ${when}`}
              disabled={busy}
              onClick={() => onDelete(first)}
            >
              <Trash2 aria-hidden="true" />
            </Button>
          )}
          {several && (may.backup || may.restore) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  title="More actions"
                  aria-label={`More for the backup of ${when}`}
                  disabled={busy}
                >
                  <Ellipsis aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {may.restore &&
                  good.slice(1).map((item) => (
                    <DropdownMenuItem
                      key={item.id}
                      onSelect={() => onDownload(item)}
                    >
                      <Download aria-hidden="true" />
                      Download from {item.destination_name}
                    </DropdownMenuItem>
                  ))}
                {may.backup &&
                  good.map((item) => (
                    <DropdownMenuItem
                      key={item.id}
                      variant="destructive"
                      onSelect={() => onDelete(item)}
                    >
                      <Trash2 aria-hidden="true" />
                      Delete from {item.destination_name}
                    </DropdownMenuItem>
                  ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </TableCell>
    </TableRow>
  )
}

export function Modal({
  title,
  description,
  onClose,
  wide,
  children,
}: {
  title: string
  description: ReactNode
  wide?: boolean
  onClose: () => void
  children: ReactNode
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className={wide ? 'sm:max-w-4xl' : 'sm:max-w-xl'}>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
        {children}
      </DialogContent>
    </Dialog>
  )
}

const rhythms = {
  daily: 'Every day',
  weekly: 'Every week',
  monthly: 'Every month',
  custom: 'Something else (cron)',
}
const days = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
]
/** Makes one now, or plans them. */
export function BackupDialog({
  base,
  resource,
  planned = false,
  onClose,
}: {
  base: string
  resource: Resource
  planned?: boolean
  onClose: () => void
}) {
  const path = `${base}/${resource.id}`
  const engine = databaseEngines[resource.engine]
  const { data: known } = useLive<Destination[]>(`${base}/destinations/list`)
  const places = (known ?? []).filter(
    (item) => item.connector_id === resource.connector_id && !item.built_in,
  )
  const [rhythm, setRhythm] = useState<keyof typeof rhythms>('daily'),
    [time, setTime] = useState('02:00'),
    [day, setDay] = useState('0'),
    [cron, setCron] = useState('0 */6 * * *'),
    [keep, setKeep] = useState('7'),
    [chosen, setChosen] = useState<string[]>(['server']),
    [tables, setTables] = useState<string[] | null>(null)
  const { busy, error, run } = useAction(onClose)
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const all = [
    { id: 'server', name: 'This server', kind: 'disk' as const },
    ...places,
  ]
  const [hour, minute] = time.split(':').map(Number)
  const expression = {
    daily: `${minute} ${hour} * * *`,
    weekly: `${minute} ${hour} * * ${day}`,
    monthly: `${minute} ${hour} 1 * *`,
    custom: cron,
  }[rhythm]
  const destinations = chosen.map((destination) => ({
    destination,
    ...(planned && keep ? { keep: Number(keep) } : {}),
  }))
  return (
    <Modal
      title={planned ? 'Add a schedule' : 'Back up now'}
      description={
        planned
          ? `Kloud makes a backup of ${resource.name} by itself.`
          : `${resource.name} keeps running while the backup is made.`
      }
      onClose={onClose}
    >
      <Form
        onSubmit={(event) => {
          event.preventDefault()
          void run('save', () =>
            planned
              ? api(`${path}/policies`, 'POST', {
                  name:
                    rhythm === 'custom'
                      ? `Schedule ${cron}`
                      : rhythm === 'weekly'
                        ? `Every ${days[Number(day)]} at ${time}`
                        : `${rhythms[rhythm]} at ${time}`,
                  cron: expression,
                  timezone: zone,
                  enabled: true,
                  tables,
                  destinations,
                })
              : api(`${path}/backups`, 'POST', {
                  tables,
                  destinations,
                  request_key: crypto.randomUUID(),
                }),
          )
        }}
      >
        {planned && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel>How often</FieldLabel>
              <SearchSelect
                value={rhythm}
                onChange={(event) =>
                  setRhythm(event.target.value as keyof typeof rhythms)
                }
              >
                {Object.entries(rhythms).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </SearchSelect>
            </Field>
            {rhythm === 'custom' ? (
              <Field>
                <FieldLabel>Cron</FieldLabel>
                <Input
                  required
                  spellCheck={false}
                  value={cron}
                  onChange={(event) => setCron(event.target.value)}
                />
                <FieldDescription>In the time of {zone}.</FieldDescription>
              </Field>
            ) : (
              <Field>
                <FieldLabel>Time</FieldLabel>
                <Input
                  type="time"
                  required
                  value={time}
                  onChange={(event) => setTime(event.target.value)}
                />
                <FieldDescription>In the time of {zone}.</FieldDescription>
              </Field>
            )}
            {rhythm === 'weekly' && (
              <Field>
                <FieldLabel>Day</FieldLabel>
                <SearchSelect
                  value={day}
                  onChange={(event) => setDay(event.target.value)}
                >
                  {days.map((name, index) => (
                    <option key={name} value={index}>
                      {name}
                    </option>
                  ))}
                </SearchSelect>
              </Field>
            )}
            <Field>
              <FieldLabel>How many to keep</FieldLabel>
              <Input
                type="number"
                min={1}
                max={1000}
                placeholder="All of them"
                value={keep}
                onChange={(event) => setKeep(event.target.value)}
              />
              <FieldDescription>
                The oldest goes when a new one is complete.
              </FieldDescription>
            </Field>
          </div>
        )}
        <TablePicker
          path={path}
          resource={resource}
          value={tables}
          onChange={setTables}
        />
        <FieldGroup className="gap-2">
          <h3 className="text-[13px] font-medium">Where it goes</h3>
          {all.map((place) => (
            <Field key={place.id} orientation="horizontal">
              <Checkbox
                checked={chosen.includes(place.id)}
                onCheckedChange={(on) =>
                  setChosen(
                    on
                      ? [
                          // One folder and one S3 storage at the same time.
                          ...chosen.filter(
                            (id) =>
                              all.find((item) => item.id === id)?.kind !==
                              place.kind,
                          ),
                          place.id,
                        ]
                      : chosen.filter((id) => id !== place.id),
                  )
                }
              />
              <FieldLabel>
                {place.name}
                {place.kind === 's3' && ' (S3)'}
              </FieldLabel>
            </Field>
          ))}
          {!chosen.some(
            (id) => all.find((item) => item.id === id)?.kind === 's3',
          ) && (
            <p className="text-[13px] text-muted-foreground">
              A backup on the same server is lost when the server is. An S3
              storage or a download keeps a copy elsewhere.
            </p>
          )}
        </FieldGroup>
        <ErrorMessage message={error} />
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={
              !!busy ||
              !chosen.length ||
              (!!engine.items && !tables?.length && tables !== null)
            }
          >
            {planned ? 'Add schedule' : 'Back up'}
          </Button>
        </DialogFooter>
      </Form>
    </Modal>
  )
}

/** Everything, or the tables or collections that someone picks. */
function TablePicker({
  path,
  resource,
  value,
  onChange,
}: {
  path: string
  resource: Resource
  value: string[] | null
  onChange: (value: string[] | null) => void
}) {
  const { items, label } = databaseEngines[resource.engine]
  const [found, setFound] = useState<Item[]>(),
    [search, setSearch] = useState('')
  const { error, run } = useAction()
  const load = useRef<AbortController>(undefined)
  useEffect(() => () => load.current?.abort(), [])
  if (!items)
    return (
      <p className="text-[13px] text-muted-foreground">
        {label} is always backed up as a whole.
      </p>
    )
  const read = () =>
    void run('tables', async () => {
      load.current?.abort()
      load.current = new AbortController()
      const { signal } = load.current
      const before = (await api<Detail>(path)).items_read
      await api(`${path}/tables`, 'POST')
      const started = Date.now()
      const answer = await until(
        () => api<Detail>(path),
        (value) => {
          if (Date.now() - started > 60_000)
            throw new Error(
              `The server did not send the list of ${items}. Check that the database is running.`,
            )
          return value.items_read !== before
        },
        signal,
      )
      setFound(answer.items ?? [])
    }).catch(() => undefined)
  const shown = found?.filter((item) =>
    item.name.toLowerCase().includes(search.toLowerCase()),
  )
  return (
    <FieldGroup className="gap-2">
      <Field orientation="horizontal">
        <Switch
          checked={value === null}
          onCheckedChange={(on) => {
            onChange(on ? null : [])
            if (!on && !found) read()
          }}
        />
        <FieldLabel>Everything in the database</FieldLabel>
      </Field>
      {value && (
        <>
          {found ? (
            <>
              {found.length > 8 && (
                <Input
                  aria-label={`Search ${items}`}
                  placeholder={`Search ${items}`}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              )}
              <div className="flex max-h-56 flex-col gap-2 overflow-y-auto rounded-md border border-border p-3">
                {shown?.map((item) => (
                  <Field key={item.name} orientation="horizontal">
                    <Checkbox
                      checked={value.includes(item.name)}
                      onCheckedChange={(on) =>
                        onChange(
                          on
                            ? [...value, item.name]
                            : value.filter((name) => name !== item.name),
                        )
                      }
                    />
                    <FieldLabel className="min-w-0 flex-1 break-all">
                      {item.name}
                    </FieldLabel>
                    <span className="text-[13px] text-dim">
                      {bytes(item.bytes)}
                    </span>
                  </Field>
                ))}
                {!shown?.length && (
                  <p className="text-[13px] text-dim">
                    {found.length
                      ? 'None with this name.'
                      : `This database has no ${items} yet.`}
                  </p>
                )}
              </div>
              <p className="text-[13px] text-muted-foreground">
                {value.length} chosen. New {items} are not added by themselves.
              </p>
            </>
          ) : error ? (
            <>
              <ErrorMessage message={error} />
              <Button type="button" className="self-start" onClick={read}>
                Try again
              </Button>
            </>
          ) : (
            <p role="status" className="text-[13px] text-muted-foreground">
              Reading the {items} from the server…
            </p>
          )}
        </>
      )}
    </FieldGroup>
  )
}

interface Review {
  source: {
    engine: DatabaseEngine
    version: string | null
    items: string[] | null
  }
  current: Item[] | null
  bytes: number
}
function RestoreDialog({
  project,
  resource,
  resources,
  canCreate,
  copies,
  onClose,
}: {
  project: string
  resource: Resource
  resources: Resource[]
  canCreate: boolean
  /** The same backup in each of its places. Empty to upload a file. */
  copies: Archive[]
  onClose: () => void
}) {
  const base = `/projects/${project}/databases`
  const navigate = useNavigate()
  const [copy, setCopy] = useState(copies[0]?.id)
  const archive = copies.find((item) => item.id === copy)
  const [target, setTarget] = useState(resource.id),
    [name, setName] = useState(`${resource.name} copy`),
    [file, setFile] = useState<File>(),
    [progress, setProgress] = useState(''),
    [source, setSource] = useState<
      { archive: string } | { transfer: string }
    >(),
    [review, setReview] = useState<Review>(),
    [all, setAll] = useState(true),
    [outcome, setOutcome] = useState<{ state: string; log: string }>()
  const { busy, error, run } = useAction()
  const abort = useRef<AbortController>(undefined)
  useEffect(() => {
    abort.current = new AbortController()
    return () => abort.current?.abort()
  }, [])
  const into = resources.find((item) => item.id === target) ?? resource
  const path = `${base}/${into.id}`
  const engine = databaseEngines[into.engine]
  // Only where this backup fits, and where its file can be reached.
  const targets = archive
    ? resources.filter(
        (item) =>
          item.permissions.restore &&
          (archive.metadata.kind !== 'disk' ||
            item.connector_id === resource.connector_id) &&
          !restoreProblem(
            item.engine,
            {
              engine: resource.engine,
              version: archive.metadata.sourceVersion,
              format: archive.metadata.rdb,
              native: archive.metadata.native,
            },
            item.version,
          ),
      )
    : [resource]
  async function check() {
    const signal = abort.current!.signal
    let from: { archive: string } | { transfer: string }
    if (archive) from = { archive: archive.id }
    else {
      const upload = await api<{ id: string; part_bytes: number }>(
        `${path}/uploads`,
        'POST',
        { name: file!.name, size: file!.size },
      )
      const parts = Math.ceil(file!.size / upload.part_bytes)
      for (let part = 0; part < parts; part++) {
        signal.throwIfAborted()
        setProgress(`Uploading, ${Math.round((part / parts) * 100)}%`)
        await api(
          `${path}/uploads/${upload.id}/parts/${part}`,
          'PUT',
          file!.slice(part * upload.part_bytes, (part + 1) * upload.part_bytes),
        )
      }
      await api(`${path}/uploads/${upload.id}/complete`, 'POST')
      from = { transfer: upload.id }
    }
    setProgress('The server is looking at the backup…')
    const { id } = await api<{ id: string }>(
      `${path}/inspections`,
      'POST',
      from,
    )
    const answer = await until(
      () =>
        api<{ state: string; log: string; result: Review }>(
          `${path}/inspections/${id}`,
        ),
      (value) => !['queued', 'running'].includes(value.state),
      signal,
    )
    if (answer.state !== 'succeeded')
      throw new Error(answer.log || 'The server could not read this backup')
    setSource(from)
    setReview(answer.result)
  }
  async function restore() {
    const signal = abort.current!.signal
    const { id } = await api<{ id: string }>(`${path}/replace`, 'POST', {
      ...source!,
      all,
      confirm: true,
      request_key: crypto.randomUUID(),
    })
    setProgress('Restoring. You can close this, it continues on the server.')
    const job = await until(
      async () => (await api<Detail>(path)).jobs.find((item) => item.id === id),
      (value) => !value || !['queued', 'running'].includes(value.state),
      signal,
    )
    setOutcome(job ?? { state: 'succeeded', log: '' })
  }
  const start = (name: string, action: () => Promise<void>) =>
    void run(name, async () => {
      try {
        await action()
      } catch (e) {
        if (!abort.current?.signal.aborted) throw e
      } finally {
        setProgress('')
      }
    })
  const incoming = review?.source.items
  const kept = review?.current?.filter(
    (item) => !all && incoming && !incoming.includes(item.name),
  )
  const gone = review?.current?.filter((item) => !kept?.includes(item))
  if (outcome)
    return (
      <Modal
        title={
          outcome.state === 'succeeded'
            ? 'The data is restored'
            : 'The restore did not work'
        }
        description={
          outcome.state === 'succeeded'
            ? `${into.name} now has the data of the backup. What it had before is kept as the backup "Before a restore", so you can go back.`
            : `${into.name} could not take this backup.`
        }
        onClose={onClose}
      >
        {outcome.state !== 'succeeded' && (
          <p
            role="alert"
            className="text-[13px] break-words whitespace-pre-wrap text-status-danger"
          >
            {outcome.log || 'The server lost contact. Look under Logs.'}
          </p>
        )}
        <DialogFooter>
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </Modal>
    )
  return (
    <Modal
      title={
        review
          ? `Replace the data in ${into.name}?`
          : archive
            ? 'Restore this backup'
            : 'Restore from a file'
      }
      description={
        review
          ? 'Kloud first saves what is there now, so you can undo this.'
          : 'Nothing changes yet. You first see what would be replaced.'
      }
      onClose={onClose}
    >
      <Form
        onSubmit={(event) => {
          event.preventDefault()
          if (review) start('restore', restore)
          else if (target === 'new')
            start('create', async () => {
              const made = await api<{ resource: string }>(
                `${base}/${resource.id}/restores`,
                'POST',
                {
                  slug: organizationSlug(name),
                  name: name.trim(),
                  connector_id: resource.connector_id,
                  archive: archive!.id,
                  request_key: crypto.randomUUID(),
                },
              )
              onClose()
              await navigate({
                to: '/projects/$projectSlug/databases/$databaseId',
                params: { projectSlug: project, databaseId: made.resource },
              })
            })
          else start('check', check)
        }}
      >
        {!review && copies.length > 1 && (
          <Field>
            <FieldLabel>Read it from</FieldLabel>
            <SearchSelect
              value={copy}
              disabled={!!busy}
              onChange={(event) => {
                setCopy(event.target.value)
                // Not every place can be reached from every database.
                setTarget(resource.id)
              }}
            >
              {copies.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.destination_name}
                </option>
              ))}
            </SearchSelect>
          </Field>
        )}
        {!review && archive && (
          <Field>
            <FieldLabel>Restore into</FieldLabel>
            <SearchSelect
              value={target}
              disabled={!!busy}
              onChange={(event) => setTarget(event.target.value)}
            >
              {targets.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                  {item.id === resource.id ? ' (this database)' : ''}
                </option>
              ))}
              {canCreate && <option value="new">A new database</option>}
            </SearchSelect>
          </Field>
        )}
        {!review && target === 'new' && (
          <Field>
            <FieldLabel>Name of the new database</FieldLabel>
            <Input
              required
              maxLength={60}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
        )}
        {!review && !archive && (
          <Field>
            <FieldLabel>Backup file</FieldLabel>
            <Input
              type="file"
              required
              disabled={!!busy}
              accept={engine.accept}
              onChange={(event) => setFile(event.target.files?.[0])}
            />
            <FieldDescription>
              A download from another {engine.label} in Kloud
              {resource.engine === 'libsql' &&
                ', or the file of an SQLite database'}
              , up to 2 GB.
            </FieldDescription>
          </Field>
        )}
        {review && (
          <div className="flex flex-col gap-4 text-[13px]">
            <div>
              <h3 className="font-semibold">In the backup</h3>
              <p className="break-words text-muted-foreground">
                {databaseEngines[review.source.engine].label}
                {review.source.version && ` ${review.source.version}`}
                {incoming &&
                  engine.items &&
                  `, ${incoming.length} ${incoming.length === 1 ? one(engine.items) : engine.items}: ${few(incoming, 12)}`}
              </p>
            </div>
            {engine.items && incoming && (
              <Field orientation="horizontal">
                <Switch
                  checked={all}
                  disabled={!!busy}
                  onCheckedChange={setAll}
                />
                <FieldLabel>
                  Also remove {engine.items} that are not in the backup
                </FieldLabel>
              </Field>
            )}
            <div>
              <h3 className="font-semibold">
                Replaced or removed in {into.name}
              </h3>
              <p className="break-words text-muted-foreground">
                {gone
                  ? gone.length
                    ? gone
                        .slice(0, 12)
                        .map((item) => `${item.name} (${bytes(item.bytes)})`)
                        .join(', ') +
                      (gone.length > 12 ? ` and ${gone.length - 12} more` : '')
                    : 'Nothing, it is empty.'
                  : `All data, ${bytes(review.bytes)}.`}
              </p>
            </div>
            {!!kept?.length && (
              <div>
                <h3 className="font-semibold">Stays as it is</h3>
                <p className="break-words text-muted-foreground">
                  {few(
                    kept.map((item) => item.name),
                    12,
                  )}
                </p>
              </div>
            )}
          </div>
        )}
        <ErrorMessage message={error} />
        <DialogFooter className="items-center">
          {progress && (
            <span role="status" className="text-[13px] text-dim sm:mr-auto">
              {progress}
            </span>
          )}
          <Button type="button" onClick={onClose}>
            {busy === 'restore' ? 'Close' : 'Cancel'}
          </Button>
          <Button
            variant={review ? 'destructive' : 'primary'}
            disabled={!!busy || (!archive && !file)}
          >
            {review
              ? 'Replace the data'
              : target === 'new'
                ? 'Create and restore'
                : 'Look at it first'}
          </Button>
        </DialogFooter>
      </Form>
    </Modal>
  )
}

export const storageFields = [
  ['endpoint', 'Address', 'https://s3.example.com'],
  ['region', 'Region', 'us-east-1'],
  ['bucket', 'Bucket', 'backups'],
  ['prefix', 'Folder in the bucket', 'kloud'],
  ['accessKey', 'Access key', ''],
  ['secretKey', 'Secret key', ''],
] as const
export interface Place {
  id: string
  name: string
  config: Record<string, string>
}
/** With its keys, for someone who may change it. */
export const loadPlace = async (base: string, id: string): Promise<Place> => ({
  id,
  ...(await api<Omit<Place, 'id'>>(`${base}/destinations/${id}`)),
})
export function PlaceDialog({
  base,
  place,
  connector,
  server,
  onClose,
}: {
  base: string
  /** One that exists, to change it. */
  place?: Place
  connector: string
  server: string
  onClose: () => void
}) {
  const [kind, setKind] = useState<'disk' | 's3'>('s3'),
    [name, setName] = useState(place?.name ?? ''),
    [values, setValues] = useState<Record<string, string>>({
      prefix: 'kloud',
      root: '',
      ...place?.config,
    })
  const { busy, error, run } = useAction(onClose)
  const set = (key: string, value: string) =>
    setValues((old) => ({ ...old, [key]: value }))
  return (
    <Modal
      title={place ? `Change ${place.name}` : 'Add a place for backups'}
      description={
        place
          ? 'Kloud looks for the backups you already have at the new address and folder too, so only change those if the files moved there.'
          : `Databases on ${server} can keep their backups there. Keys are stored encrypted.`
      }
      onClose={onClose}
    >
      <Form
        onSubmit={(event) => {
          event.preventDefault()
          void run('save', () =>
            api(
              place
                ? `${base}/destinations/${place.id}`
                : `${base}/destinations`,
              place ? 'PUT' : 'POST',
              {
                name: name.trim(),
                ...(place ? {} : { connector_id: connector }),
                config:
                  kind === 'disk'
                    ? { kind, root: values.root }
                    : {
                        kind,
                        ...Object.fromEntries(
                          storageFields.map(([key]) => [
                            key,
                            values[key] ?? '',
                          ]),
                        ),
                      },
              },
            ),
          )
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel>Name</FieldLabel>
            <Input
              required
              maxLength={100}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel>Kind</FieldLabel>
            <SearchSelect
              disabled={!!place}
              value={kind}
              onChange={(event) => setKind(event.target.value as 'disk' | 's3')}
            >
              <option value="s3">S3 storage</option>
              <option value="disk">Another folder on the server</option>
            </SearchSelect>
          </Field>
          {kind === 's3' ? (
            storageFields.map(([key, label, example]) => (
              <Field key={key}>
                <FieldLabel>{label}</FieldLabel>
                <Input
                  required
                  autoComplete="off"
                  spellCheck={false}
                  type={key === 'secretKey' ? 'password' : 'text'}
                  placeholder={example}
                  value={values[key] ?? ''}
                  onChange={(event) => set(key, event.target.value)}
                />
              </Field>
            ))
          ) : (
            <Field className="sm:col-span-2">
              <FieldLabel>Folder</FieldLabel>
              <Input
                required
                spellCheck={false}
                placeholder="/var/lib/kloud/backups/disk2"
                value={values.root}
                onChange={(event) => set('root', event.target.value)}
              />
              <FieldDescription>
                It has to exist already, inside the backup folder of the
                connector.
              </FieldDescription>
            </Field>
          )}
        </div>
        <ErrorMessage message={error} />
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!!busy}>
            {place ? 'Save' : 'Add'}
          </Button>
        </DialogFooter>
      </Form>
    </Modal>
  )
}
export const lastBackup = (detail?: Detail) => {
  const last = detail?.archives.find(
    (item) => item.state === 'complete' && !item.metadata.before_restore,
  )
  return last && { ...last, text: ago(last.created) }
}

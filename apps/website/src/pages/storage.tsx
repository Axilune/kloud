import { Link } from '@tanstack/react-router'
import { Folder } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { api } from '../api'
import { bytes, ErrorMessage, useLive } from '../components'
import { Card, TableCard } from '../components/ui/card'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { SearchField } from '../components/search-field'
import { Button, Checkbox } from '../components/ui/controls'
import { SearchSelect } from '../components/ui/search-select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table'
import { Filters, Nothing, Page, Row, RowList, Section } from '../page'
import { part } from '../server-usage'
import { useAction } from '../use-action'
import { ago, appHref, ownSpace, useWorkspace } from '../workspace'
import { cn } from '@/lib/utils'
import { volumeName } from './usage'

interface UsedBy {
  name: string
  foreign: boolean
  app: {
    type: 'service' | 'database'
    project: string
    slug?: string
    id?: string
  } | null
  container: string
  running: boolean
}
interface Item {
  server: string
  name: string
  size: number | null
  share: number | null
  over: boolean
  state: 'used' | 'hidden' | 'unused' | 'kloud' | 'kept'
  used_by: UsedBy[]
  last: { app: string; project: string | null } | null
  can_delete: boolean
  /** A folder of the server, which Docker does not measure. */
  folder?: boolean
}
interface ServerRow {
  id: string
  name: string
  measured: string | null
  stale: boolean
  used: number | null
  total: number | null
}
interface Overview {
  servers: ServerRow[]
  volumes: Item[]
  folders: { server: string; path: string; used_by: UsedBy[] }[]
  everything: boolean
  deleted: {
    server: string
    name: string
    size: number
    app_name: string | null
    deleted_by: string
    deleted: string
  }[]
}
const total = (items: Item[]) =>
  items.reduce((sum, item) => sum + (item.size ?? 0), 0)

const isUnused = (item: Item) =>
  item.state === 'unused' || item.state === 'kept'

/** What fills a server: apps, volumes of nothing, and everything else. */
function ServerBars({
  servers,
  volumes,
}: {
  servers: ServerRow[]
  volumes: Item[]
}) {
  const parts = [
    { name: 'Volumes in use', color: 'bg-primary' },
    { name: 'Volumes used by nothing', color: 'bg-status-warning' },
    { name: 'Docker images and the system', color: 'bg-dim' },
  ]
  return (
    <Card>
      {servers.map((server) => {
        const own = volumes.filter((item) => item.server === server.id)
        const unused = total(own.filter(isUnused))
        const used = total(own) - unused
        const known = server.used !== null && !!server.total
        const sizes = [
          used,
          unused,
          Math.max(0, (server.used ?? 0) - used - unused),
        ]
        const text = known
          ? part(server.used!, server.total!)
          : `${bytes(used + unused)} in volumes`
        return (
          <div key={server.id} className="flex flex-col gap-2">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <h2 className="min-w-0 break-words">{server.name}</h2>
              <span className="text-[13px] text-muted-foreground">{text}</span>
            </div>
            {known && (
              <div
                role="img"
                aria-label={`${text}. ${parts.map((item, index) => `${item.name}: ${bytes(sizes[index]!)}`).join(', ')}`}
                className="flex h-3.5 gap-0.5 overflow-hidden rounded-md bg-border"
              >
                {parts.map((item, index) => (
                  <span
                    key={item.name}
                    title={`${item.name}: ${bytes(sizes[index]!)}`}
                    className={item.color}
                    style={{
                      width: `${(sizes[index]! / server.total!) * 100}%`,
                    }}
                  />
                ))}
              </div>
            )}
            <p className="text-[12.5px] text-dim">
              {server.measured
                ? `Measured ${ago(server.measured)}, about once an hour`
                : 'Not measured yet. This takes a few minutes after the server connects.'}
              {server.stale && '. Offline now'}
            </p>
          </div>
        )
      })}
      <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-[12.5px] text-muted-foreground">
        {parts.map((item) => (
          <li key={item.name} className="flex items-center gap-[7px]">
            <span
              aria-hidden="true"
              className={cn('size-2.5 rounded-[3px]', item.color)}
            />
            {item.name}
          </li>
        ))}
      </ul>
    </Card>
  )
}

function Users({ item }: { item: Item }) {
  if (item.used_by.length)
    return item.used_by.map((by, index) => (
      <span key={by.container} title={by.container}>
        {index ? ', ' : ''}
        {by.app ? (
          <Link
            to={appHref({ ...by.app, slug: by.app.slug ?? '' })}
            className="text-primary hover:underline"
          >
            {by.name}
          </Link>
        ) : (
          by.name
        )}
        {!by.running && ' (stopped)'}
      </span>
    ))
  if (item.state === 'kloud') return 'Kloud itself'
  if (item.state === 'hidden') return 'A container that is not shown in Kloud'
  if (item.state === 'kept')
    return `The old copy of ${item.last?.app ?? 'an app'}, which moved. Remove it on the page of that app.`
  return item.last
    ? `Last used by ${item.last.app}`
    : 'Kloud does not know what made it'
}

const keyOf = (item: Item) =>
  `${item.server}/${item.folder ? 'folder' : 'volume'}/${item.name}`

function StorageTable({
  label,
  use,
  items,
  servers,
  oneServer,
  kind,
  selected,
  onSelect,
}: {
  label: string
  /** The heading above what a volume is for. */
  use: string
  items: Item[]
  servers: Map<string, ServerRow>
  oneServer: boolean
  /** What the app that uses it is, such as PostgreSQL. */
  kind?: (item: Item) => string | undefined
  /** Only where something can be deleted. */
  selected?: Set<string>
  onSelect?: (items: Item[], on: boolean) => void
}) {
  const [all, setAll] = useState(false)
  const shown = all ? items : items.slice(0, 20)
  const most = Math.max(...items.map((item) => item.size ?? 0))
  const possible = shown.filter((item) => item.can_delete)
  const ticked = possible.filter((item) => selected?.has(keyOf(item)))
  const choose = !!onSelect && !!possible.length
  return (
    <>
      <TableCard>
        <Table aria-label={label}>
          <TableHeader>
            <TableRow>
              {choose && (
                <TableHead className="w-8">
                  <Checkbox
                    aria-label="Select all volumes that can be deleted"
                    checked={
                      !ticked.length
                        ? false
                        : ticked.length === possible.length || 'indeterminate'
                    }
                    onCheckedChange={(on) => onSelect(possible, on === true)}
                  />
                </TableHead>
              )}
              <TableHead>Volume</TableHead>
              <TableHead className="max-desk:hidden">{use}</TableHead>
              <TableHead className="w-36">Size</TableHead>
              {!oneServer && (
                <TableHead className="max-desk:hidden">Server</TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((item) => {
              const name = item.folder ? item.name : volumeName(item.name)
              const detail = kind?.(item)
              return (
                <TableRow key={keyOf(item)}>
                  {choose && (
                    <TableCell>
                      {item.can_delete && (
                        <Checkbox
                          aria-label={`Select ${name}`}
                          checked={!!selected?.has(keyOf(item))}
                          onCheckedChange={(on) =>
                            onSelect([item], on === true)
                          }
                        />
                      )}
                    </TableCell>
                  )}
                  <TableCell className="whitespace-normal">
                    <code className="flex items-start gap-1.5 text-[13px] [overflow-wrap:anywhere]">
                      {item.folder && (
                        <Folder
                          className="mt-0.5 size-3.5 shrink-0 text-dim"
                          aria-label="Folder"
                        />
                      )}
                      {name}
                    </code>
                    {detail && (
                      <span className="text-[12.5px] text-dim">{detail}</span>
                    )}
                    <span className="block text-[13px] text-dim desk:hidden">
                      <Users item={item} />
                      {!oneServer && `, on ${servers.get(item.server)?.name}`}
                    </span>
                  </TableCell>
                  <TableCell className="break-words whitespace-normal text-muted-foreground max-desk:hidden">
                    <Users item={item} />
                  </TableCell>
                  <TableCell className="min-w-[110px]">
                    <span
                      className={cn(
                        item.over && 'font-semibold text-status-warning',
                        item.size === null && 'text-[13px] text-dim',
                      )}
                    >
                      {item.size === null ? 'Not measured' : bytes(item.size)}
                    </span>
                    {item.size !== null && (
                      <div
                        aria-hidden="true"
                        className="mt-1.5 h-[5px] overflow-hidden rounded-full bg-border"
                      >
                        <div
                          className={cn(
                            'h-full rounded-full',
                            item.over || isUnused(item)
                              ? 'bg-status-warning'
                              : 'bg-primary',
                          )}
                          style={{
                            width: `${most > 0 ? (item.size / most) * 100 : 0}%`,
                          }}
                        />
                      </div>
                    )}
                    {item.share !== null && item.share >= 1 && (
                      <span className="text-[12.5px] text-dim">
                        {Math.round(item.share)}% of the server
                      </span>
                    )}
                  </TableCell>
                  {!oneServer && (
                    <TableCell className="break-words whitespace-normal text-muted-foreground max-desk:hidden">
                      {servers.get(item.server)?.name}
                    </TableCell>
                  )}
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </TableCard>
      {items.length > shown.length && (
        <Button className="self-start" onClick={() => setAll(true)}>
          Show all {items.length}
        </Button>
      )}
    </>
  )
}

/** Volumes by what uses them. Of one server, or of all of them. */
export function StorageList({ server: only }: { server?: string }) {
  const { projects, list, space, user } = useWorkspace()
  const [turn, setTurn] = useState(0),
    [filter, setFilter] = useState(''),
    [sort, setSort] = useState('size'),
    [chosen, setChosen] = useState(''),
    [selected, setSelected] = useState(new Set<string>())
  const { data, error } = useLive<Overview>('/storage', turn)
  const action = useAction()
  const { confirm, confirmationDialog } = useConfirmation()
  if (!data) return <ErrorMessage message={error} />
  // The page of a server shows all of it, other pages only the open space.
  const own = !!only || space === ownSpace || !!user.servers?.length
  const servers = new Map(data.servers.map((item) => [item.id, item]))
  const everything: Item[] = [
    ...data.volumes,
    ...data.folders.map((item) => ({
      server: item.server,
      name: item.path,
      size: null,
      share: null,
      over: false,
      state: 'used' as const,
      used_by: item.used_by,
      last: null,
      can_delete: false,
      folder: true,
    })),
  ].filter((item) => !only || item.server === only)
  const shownServers = data.servers.filter((item) => !only || item.id === only)
  const text = filter.trim().toLowerCase()
  const items = everything
    .filter(
      (item) =>
        (!chosen || item.server === chosen) &&
        [
          item.name,
          item.last?.app ?? '',
          servers.get(item.server)?.name ?? '',
          ...item.used_by.flatMap((by) => [by.name, by.container]),
        ].some((value) => value.toLowerCase().includes(text)),
    )
    .sort((a, b) =>
      sort === 'size'
        ? (b.size ?? -1) - (a.size ?? -1)
        : a.name.localeCompare(b.name),
    )
  const here = new Map(
    (only ? (list?.projects ?? []) : projects).map((item) => [item.slug, item]),
  )
  const spaceOf = new Map(
    list?.projects.map((item) => [item.slug, item.space ?? ownSpace]),
  )
  const elsewhere = new Map<string, Item[]>()
  const rest = {
    used: [] as Item[],
    unused: [] as Item[],
    foreign: [] as Item[],
    other: [] as Item[],
    kloud: [] as Item[],
  }
  for (const item of items) {
    const slugs = item.used_by.flatMap((by) => (by.app ? [by.app.project] : []))
    if (slugs.some((slug) => here.has(slug))) rest.used.push(item)
    else if (slugs.length) {
      const id = spaceOf.get(slugs[0]!) ?? ''
      if (own && id && id !== ownSpace)
        elsewhere.set(id, [...(elsewhere.get(id) ?? []), item])
    } else if (isUnused(item)) {
      const from = item.last?.project
      if (from ? here.has(from) || own : own) rest.unused.push(item)
    } else if (!own) continue
    else if (item.used_by.some((by) => by.foreign)) rest.foreign.push(item)
    else if (item.state === 'kloud') rest.kloud.push(item)
    else rest.other.push(item)
  }
  const deletable = rest.unused.filter((item) => item.can_delete)
  // What is filtered away is not deleted along.
  const chosenItems = deletable.filter((item) => selected.has(keyOf(item)))
  const remove = async () => {
    const one = chosenItems.length === 1
    if (
      !(await confirm({
        title: one
          ? 'Delete this volume?'
          : `Delete these ${chosenItems.length} volumes?`,
        description: (
          <>
            {chosenItems.map((item) => (
              <span key={keyOf(item)} className="block">
                <code className="break-all">{volumeName(item.name)}</code> on{' '}
                {servers.get(item.server)?.name}
                {item.size !== null && `, with ${bytes(item.size)}`}
                {item.last ? `, last used by ${item.last.app}` : ''}
              </span>
            ))}
            <span className="mt-2 block">
              Everything in {one ? 'it' : 'them'} is gone for good, and no
              backup is made.
            </span>
          </>
        ),
        actionLabel: 'Delete for good',
        variant: 'destructive',
      }))
    )
      return
    await action.run('delete', async () => {
      // One after the other, so that a problem stops the rest.
      for (const item of chosenItems) {
        await api('/storage/delete', 'POST', {
          server: item.server,
          name: item.name,
        })
        setSelected((old) => {
          const next = new Set(old)
          next.delete(keyOf(item))
          return next
        })
      }
    })
    // Also after a problem, as some of them can be gone by then.
    setTurn((n) => n + 1)
  }
  const kind = (item: Item) => {
    const app = item.used_by.find((by) => by.app)?.app
    return list?.apps.find(
      (row) =>
        row.project === app?.project &&
        (app?.type === 'database' ? row.id === app.id : row.slug === app?.slug),
    )?.kind
  }
  const table = { servers, oneServer: !!only || servers.size < 2, kind }
  const section = (title: string, rows: Item[], description?: ReactNode) =>
    !!rows.length && (
      <Section
        key={title}
        title={title}
        description={description}
        action={
          <span className="text-[13px] text-muted-foreground">
            {bytes(total(rows))}
          </span>
        }
      >
        <StorageTable {...table} label={title} use="Used by" items={rows} />
      </Section>
    )
  const shown =
    rest.used.length +
    elsewhere.size +
    rest.unused.length +
    rest.foreign.length +
    rest.other.length +
    rest.kloud.length
  return (
    <>
      {confirmationDialog}
      <ErrorMessage message={error || action.error} />
      {own && data.everything && !!shownServers.length && (
        <ServerBars servers={shownServers} volumes={data.volumes} />
      )}
      {!!everything.length && (
        <Filters>
          <SearchField
            label="Filter volumes"
            placeholder="Filter by volume, app or server"
            className="max-sm:col-span-2"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
          {!only && servers.size > 1 && (
            <div>
              <SearchSelect
                aria-label="Server"
                value={chosen}
                onChange={(event) => setChosen(event.target.value)}
              >
                <option value="">All servers</option>
                {data.servers.map((server) => (
                  <option key={server.id} value={server.id}>
                    {server.name}
                  </option>
                ))}
              </SearchSelect>
            </div>
          )}
          <div>
            <SearchSelect
              aria-label="Order"
              value={sort}
              onChange={(event) => setSort(event.target.value)}
            >
              <option value="size">Largest first</option>
              <option value="name">By name</option>
            </SearchSelect>
          </div>
        </Filters>
      )}
      {!shown && (
        <Nothing
          title={text || chosen ? 'No volume matches that' : 'No volumes yet'}
        >
          <p className="max-w-[56ch] text-[13px] text-muted-foreground">
            A volume keeps the files of an app or database when its container is
            replaced.
          </p>
        </Nothing>
      )}
      {!!rest.unused.length && (
        <Section
          title="Used by nothing"
          description={
            deletable.length
              ? `You get ${bytes(total(deletable))} back if you delete ${deletable.length === 1 ? 'this' : 'these'}. Look at what it was first: this cannot be undone.`
              : 'Left over from apps that were deleted or moved.'
          }
          action={
            !!deletable.length && (
              <Button
                variant="destructive"
                disabled={!chosenItems.length || !!action.busy}
                onClick={() => void remove()}
              >
                {action.busy
                  ? 'Deleting…'
                  : `Delete selected${chosenItems.length ? ` (${bytes(total(chosenItems))})` : ''}`}
              </Button>
            )
          }
        >
          <StorageTable
            {...table}
            label="Used by nothing"
            use="What it was"
            items={rest.unused}
            selected={selected}
            onSelect={(items, on) =>
              setSelected((old) => {
                const next = new Set(old)
                for (const item of items)
                  if (on) next.add(keyOf(item))
                  else next.delete(keyOf(item))
                return next
              })
            }
          />
        </Section>
      )}
      {section('In use', rest.used)}
      {section(
        'Apps of others on your servers',
        rest.foreign,
        'They are in spaces that you cannot open.',
      )}
      {section(
        'Containers that Kloud did not deploy',
        rest.other,
        'Other things that run on your servers.',
      )}
      {section('Kloud itself', rest.kloud)}
      {!!elsewhere.size && (
        <Section title="In the spaces of friends">
          <RowList>
            {[...elsewhere].map(([id, rows]) => (
              <Row
                key={id}
                title={
                  list?.spaces.find((item) => item.id === id)?.name ?? 'A space'
                }
                detail={`${rows.length} ${rows.length === 1 ? 'volume' : 'volumes'}`}
              >
                <span className="tabular-nums">{bytes(total(rows))}</span>
              </Row>
            ))}
          </RowList>
        </Section>
      )}
      {!only && own && !!data.deleted.length && (
        <Section title="Deleted volumes">
          <RowList>
            {data.deleted.map((item) => (
              <Row
                key={`${item.server}/${item.name}/${item.deleted}`}
                title={
                  <code className="text-[13px] break-all">
                    {volumeName(item.name)}
                  </code>
                }
                detail={`On ${item.server}${item.app_name ? `, from ${item.app_name}` : ''}. Deleted by ${item.deleted_by} ${ago(item.deleted)}`}
              >
                <span className="tabular-nums">{bytes(item.size)}</span>
              </Row>
            ))}
          </RowList>
        </Section>
      )}
    </>
  )
}

export function StoragePage() {
  return (
    <Page
      title="Storage"
      lead="Volumes keep the files of apps and databases when their container is replaced."
    >
      <StorageList />
    </Page>
  )
}

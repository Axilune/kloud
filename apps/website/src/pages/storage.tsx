import { Link } from '@tanstack/react-router'
import { Folder } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { api } from '../api'
import { bytes, ErrorMessage, useLive } from '../components'
import { Card, TableCard } from '../components/ui/card'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { Button, Input } from '../components/ui/controls'
import { SearchSelect } from '../components/ui/search-select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table'
import { Nothing, Page, Row, RowList, Section } from '../page'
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

/** How full a server is, and how much of that is in volumes. */
function ServerCard({ server, items }: { server: ServerRow; items: Item[] }) {
  const volumes = total(items)
  const percent =
    server.used !== null && server.total
      ? Math.round((server.used / server.total) * 100)
      : null
  return (
    <Card>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="min-w-0 truncate" title={server.name}>
          {server.name}
        </h2>
        {percent !== null && (
          <span className="shrink-0 text-[13px] text-muted-foreground tabular-nums">
            {percent}% full
          </span>
        )}
      </div>
      {percent !== null && (
        <div
          role="img"
          aria-label={`${bytes(server.used!)} of ${bytes(server.total!)} used, ${bytes(volumes)} of that in volumes`}
          className="flex h-2 overflow-hidden rounded-full bg-control"
        >
          <span
            className="bg-primary"
            style={{ width: `${(volumes / server.total!) * 100}%` }}
          />
          <span
            className="bg-dim"
            style={{
              width: `${(Math.max(0, server.used! - volumes) / server.total!) * 100}%`,
            }}
          />
        </div>
      )}
      <p className="text-[13px] text-muted-foreground tabular-nums">
        {bytes(volumes)} in volumes
        {percent !== null &&
          `, ${bytes(Math.max(0, server.used! - volumes))} other files, ${bytes(server.total! - server.used!)} free`}
      </p>
      <p className="text-[13px] text-dim">
        {server.measured
          ? `Measured ${ago(server.measured)}, about once an hour`
          : 'Not measured yet. This takes a few minutes after the server connects.'}
        {server.stale && '. Offline now'}
      </p>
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
  const last = item.last && `. Last used by ${item.last.app}`
  return item.state === 'kept' ? (
    <>The old copy of an app that moved{last}</>
  ) : (
    <>Nothing{last}</>
  )
}

function StorageTable({
  items,
  servers,
  oneServer,
  onDelete,
}: {
  items: Item[]
  servers: Map<string, ServerRow>
  oneServer: boolean
  onDelete: (item: Item) => void
}) {
  const [all, setAll] = useState(false)
  const shown = all ? items : items.slice(0, 20)
  const deletes = items.some((item) => item.can_delete)
  return (
    <>
      <TableCard>
        <Table className="table-fixed">
          <TableHeader>
            <TableRow>
              <TableHead className="desk:w-[36%]">Volume</TableHead>
              <TableHead className="w-28 text-right">Size</TableHead>
              <TableHead className="max-desk:hidden">Used by</TableHead>
              {!oneServer && (
                <TableHead className="w-[18%] max-desk:hidden">
                  Server
                </TableHead>
              )}
              {deletes && (
                <TableHead className="w-24">
                  <span className="sr-only">Actions</span>
                </TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((item) => (
              <TableRow
                key={`${item.server}/${item.folder ? 'folder' : 'volume'}/${item.name}`}
              >
                <TableCell>
                  <code className="flex items-start gap-1.5 text-[13px] break-all whitespace-normal">
                    {item.folder && (
                      <Folder
                        className="mt-0.5 size-3.5 shrink-0 text-dim"
                        aria-label="Folder"
                      />
                    )}
                    {item.folder ? item.name : volumeName(item.name)}
                  </code>
                  <span className="text-[13px] whitespace-normal text-dim desk:hidden">
                    <Users item={item} />
                    {!oneServer && `, ${servers.get(item.server)?.name}`}
                  </span>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  <span
                    className={cn(
                      'block',
                      item.over && 'font-semibold text-status-warning',
                      item.size === null && 'text-[13px] text-dim',
                    )}
                  >
                    {item.size === null ? 'Not measured' : bytes(item.size)}
                  </span>
                  {item.share !== null && item.share >= 1 && (
                    <span className="text-[13px] text-dim">
                      {Math.round(item.share)}% of server
                    </span>
                  )}
                </TableCell>
                <TableCell className="break-words whitespace-normal text-muted-foreground max-desk:hidden">
                  <Users item={item} />
                </TableCell>
                {!oneServer && (
                  <TableCell className="break-words whitespace-normal text-muted-foreground max-desk:hidden">
                    {servers.get(item.server)?.name}
                  </TableCell>
                )}
                {deletes && (
                  <TableCell className="text-right">
                    {item.can_delete && (
                      <Button
                        size="sm"
                        aria-label={`Delete ${volumeName(item.name)}`}
                        onClick={() => onDelete(item)}
                      >
                        Delete
                      </Button>
                    )}
                  </TableCell>
                )}
              </TableRow>
            ))}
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

/** Volumes in the groups of the Apps page. One server, or all of them. */
export function StorageList({ server: only }: { server?: string }) {
  const { projects, list, space, user } = useWorkspace()
  const [turn, setTurn] = useState(0),
    [filter, setFilter] = useState(''),
    [sort, setSort] = useState('size'),
    [chosen, setChosen] = useState('')
  const { data, error } = useLive<Overview>('/storage', turn)
  const action = useAction(() => setTurn((n) => n + 1))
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
  const groups = new Map<string, { title: string; items: Item[] }>()
  const elsewhere = new Map<string, Item[]>()
  const rest = {
    unused: [] as Item[],
    foreign: [] as Item[],
    other: [] as Item[],
    kloud: [] as Item[],
  }
  for (const item of items) {
    const slugs = item.used_by.flatMap((by) => (by.app ? [by.app.project] : []))
    const project = slugs.map((slug) => here.get(slug)).find(Boolean)
    if (project) {
      const id = project.standalone ? '' : project.slug
      const group = groups.get(id) ?? {
        title: project.standalone ? 'Standalone' : project.name,
        items: [],
      }
      group.items.push(item)
      groups.set(id, group)
    } else if (slugs.length) {
      const id = spaceOf.get(slugs[0]!) ?? ''
      if (own && id && id !== ownSpace)
        elsewhere.set(id, [...(elsewhere.get(id) ?? []), item])
    } else if (item.state === 'unused' || item.state === 'kept') {
      const from = item.last?.project
      if (from ? here.has(from) || own : own) rest.unused.push(item)
    } else if (!own) continue
    else if (item.used_by.some((by) => by.foreign)) rest.foreign.push(item)
    else if (item.state === 'kloud') rest.kloud.push(item)
    else rest.other.push(item)
  }
  const sections = [...groups.values()].sort((a, b) =>
    sort === 'size'
      ? total(b.items) - total(a.items)
      : a.title.localeCompare(b.title),
  )
  const remove = async (item: Item) => {
    if (
      await confirm({
        title: 'Delete this volume?',
        description: (
          <>
            <code className="break-all">{volumeName(item.name)}</code> on{' '}
            {servers.get(item.server)?.name}
            {item.size !== null && `, with ${bytes(item.size)}`}
            {item.last ? `, last used by ${item.last.app}` : ''}. Everything in
            it is gone for good, and no backup of it is made.
          </>
        ),
        actionLabel: 'Delete for good',
        variant: 'destructive',
      })
    )
      void action.run('delete', () =>
        api('/storage/delete', 'POST', {
          server: item.server,
          name: item.name,
        }),
      )
  }
  const section = (title: string, rows: Item[], description?: ReactNode) =>
    !!rows.length && (
      <Section
        key={title}
        title={title}
        description={description}
        action={
          <span className="text-[13px] text-muted-foreground tabular-nums">
            {bytes(total(rows))}
          </span>
        }
      >
        <StorageTable
          items={rows}
          servers={servers}
          oneServer={!!only || servers.size < 2}
          onDelete={(item) => void remove(item)}
        />
      </Section>
    )
  const shown =
    sections.length +
    elsewhere.size +
    rest.unused.length +
    rest.foreign.length +
    rest.other.length +
    rest.kloud.length
  return (
    <>
      {confirmationDialog}
      <ErrorMessage message={error || action.error} />
      {!only && own && data.everything && (
        <div className="grid gap-4 desk:grid-cols-2">
          {data.servers.map((server) => (
            <ServerCard
              key={server.id}
              server={server}
              items={data.volumes.filter((item) => item.server === server.id)}
            />
          ))}
        </div>
      )}
      {!!everything.length && (
        <div className="flex flex-wrap items-center gap-3">
          <Input
            type="search"
            aria-label="Filter volumes"
            placeholder="Filter by volume, app or server"
            className="desk:max-w-[340px] max-desk:basis-full"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
          {!only && servers.size > 1 && (
            <div className="min-w-[140px] flex-1 desk:max-w-44">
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
          <div className="min-w-[140px] flex-1 desk:max-w-44">
            <SearchSelect
              aria-label="Order"
              value={sort}
              onChange={(event) => setSort(event.target.value)}
            >
              <option value="size">Largest first</option>
              <option value="name">By name</option>
            </SearchSelect>
          </div>
        </div>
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
      {sections.map((group) => section(group.title, group.items))}
      {section(
        'Not used by any container',
        rest.unused,
        'Often left over from apps that were deleted. Look at what it was before you delete it.',
      )}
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
    <Page title="Storage">
      <StorageList />
    </Page>
  )
}

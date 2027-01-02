import { Link } from '@tanstack/react-router'
import { HardDrive, Server } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api, currentOrganization } from '../api'
import { bytes, ErrorMessage, useLive } from '../components'
import { Callout } from '../components/callout'
import { StateMark } from '../components/state-mark'
import { Badge } from '../components/ui/badge'
import { TableCard } from '../components/ui/card'
import { Button } from '../components/ui/controls'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table'
import {
  BackupDays,
  lastBackup,
  loadPlace,
  madeBackups,
  PlaceDialog,
  until,
  type Archive,
  type Destination,
  type Detail,
  type List,
  type Place,
} from './database-backups'
import { activeTab, Nothing, Page, Row, RowList, Section } from '../page'
import { useAction } from '../use-action'
import { appHref, ownSpace, useWorkspace, type AppRow } from '../workspace'
import { NewButton } from './home'
import { KloudBackup } from './kloud-backup'

const allTabs = [
  { id: 'databases', label: 'Databases' },
  { id: 'kloud', label: 'Kloud itself' },
  { id: 'places', label: 'Where backups go' },
]
export function BackupsPage({ tab: wanted }: { tab?: string }) {
  const { apps, list, projects, user, space } = useWorkspace()
  // The whole installation, so only for its administrators.
  const operator =
    user.admin && space === ownSpace && currentOrganization() === 'default'
  const tabs = allTabs.filter((item) => item.id !== 'kloud' || operator)
  const tab = activeTab(tabs, wanted)
  const databases = apps.filter((app) => app.type === 'database')
  const shown = tab === 'databases' ? databases : []
  const [turn, setTurn] = useState(0),
    [started, setStarted] = useState('')
  const details = useDetails(shown.map(pathOf), turn)
  const action = useAction(() => setTurn((n) => n + 1))
  const planned = shown.flatMap((app) => {
    const policy = policyOf(details[pathOf(app)]?.data)
    return policy ? [{ app, policy }] : []
  })
  const files = apps.filter(
    (app) => app.type === 'service' && app.volumes.length,
  )
  const backUp = (path: string, policy: string) =>
    api(`${path}/backups`, 'POST', { policy, request_key: crypto.randomUUID() })
  const backUpAll = () =>
    void action.run('all', async () => {
      setStarted('')
      const results = await Promise.allSettled(
        planned.map(({ app, policy }) => backUp(pathOf(app), policy.id)),
      )
      setTurn((n) => n + 1)
      const failed = results.flatMap((result, index) =>
        result.status === 'rejected'
          ? [`${planned[index]!.app.name}: ${result.reason.message}`]
          : [],
      )
      const count = results.length - failed.length
      const rest = shown.length - planned.length
      if (count)
        setStarted(
          `${count} ${count === 1 ? 'backup is' : 'backups are'} being made.${
            rest
              ? ` ${rest} ${rest === 1 ? 'database has' : 'databases have'} no schedule, so ${rest === 1 ? 'it was' : 'they were'} left out.`
              : ''
          }`,
        )
      if (failed.length) throw new Error(failed.join('. '))
    })
  const onlyHere = shown.filter((app) =>
    onServerOnly(details[pathOf(app)]?.data),
  )
  return (
    <Page
      title="Backups"
      lead="Everything you would need after losing a server."
      actions={
        !!planned.length && (
          <Button
            variant="primary"
            disabled={!!action.busy}
            onClick={backUpAll}
          >
            {action.busy === 'all' ? 'Starting…' : 'Back up all now'}
          </Button>
        )
      }
      tabs={tabs}
      tab={tab}
    >
      {tab === 'kloud' && <KloudBackup />}
      {tab !== 'kloud' && list && !databases.length && (
        <Nothing title="No databases to back up yet">
          <NewButton />
        </Nothing>
      )}
      {!!shown.length && (
        <>
          <ErrorMessage message={action.error} />
          {started && (
            <p role="status" className="text-[13px] text-muted-foreground">
              {started}
            </p>
          )}
          <TableCard>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Database</TableHead>
                  <TableHead>Last 14 days</TableHead>
                  <TableHead>Last one</TableHead>
                  <TableHead>Kept on</TableHead>
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((app) => (
                  <DatabaseRow
                    key={app.id}
                    app={app}
                    {...details[pathOf(app)]}
                    busy={!!action.busy}
                    onBackUp={(policy) =>
                      void action.run(app.id!, () =>
                        backUp(pathOf(app), policy),
                      )
                    }
                  />
                ))}
              </TableBody>
            </Table>
          </TableCard>
          {!!onlyHere.length && (
            <Callout
              tone="warning"
              title={
                onlyHere.length === 1
                  ? `${onlyHere[0]!.name} is only kept on the server it runs on`
                  : `${onlyHere.length} databases are only kept on the server they run on`
              }
              action={
                onlyHere.length === 1 && (
                  <Button asChild>
                    <Link
                      to={appHref(onlyHere[0]!)}
                      search={{ tab: 'backups' }}
                    >
                      Add a second place
                    </Link>
                  </Button>
                )
              }
            >
              {onlyHere.length > 1 &&
                `${onlyHere.map((app) => app.name).join(', ')}. `}
              If that server is lost, the backups are too. Add an S3 storage as
              a second place.
            </Callout>
          )}
        </>
      )}
      {tab === 'databases' && !!files.length && (
        <Section
          title="Not backed up"
          description="Kloud backs up databases, not the files in volumes or S3 storage."
        >
          <RowList>
            {files.map((app) => (
              <Row
                key={`${app.project}/${app.slug}`}
                icon={
                  <HardDrive
                    className="size-[18px] shrink-0 self-center text-muted-foreground"
                    aria-hidden="true"
                  />
                }
                title={
                  <Link to={appHref(app)} className="hover:underline">
                    {app.name}
                  </Link>
                }
                detail={`${bytes(
                  app.volumes.reduce((sum, volume) => sum + volume.size, 0),
                )} in ${app.volumes.length} ${app.volumes.length === 1 ? 'volume' : 'volumes'}`}
              />
            ))}
          </RowList>
        </Section>
      )}
      {tab === 'places' &&
        projects
          .filter((project) =>
            databases.some((app) => app.project === project.slug),
          )
          .map((project) => (
            <Places
              key={project.slug}
              project={project}
              databases={databases.filter(
                (app) => app.project === project.slug,
              )}
            />
          ))}
    </Page>
  )
}
const pathOf = (app: AppRow) => `/projects/${app.project}/databases/${app.id}`
const policyOf = (detail?: Detail) =>
  detail?.policies.find((item) => item.enabled) ?? detail?.policies[0]
/** The copies of the newest backup that worked. */
const newestCopies = (detail?: Detail): Archive[] =>
  madeBackups(detail)
    .map((copies) =>
      copies.filter(
        (item) => item.state === 'complete' && !item.metadata.before_restore,
      ),
    )
    .find((copies) => copies.length) ?? []
const onServerOnly = (detail?: Detail) => {
  const copies = newestCopies(detail)
  return (
    !!copies.length && copies.every((item) => item.metadata.kind === 'disk')
  )
}

/** Like `useLive`, for a list that is as long as there are databases. */
function useDetails(paths: string[], turn: number) {
  const [details, setDetails] = useState<
    Record<string, { data?: Detail; error?: string }>
  >({})
  const key = paths.join()
  useEffect(() => {
    if (!key) return
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const load = async () => {
      await Promise.all(
        key.split(',').map(async (path) => {
          let next: { data?: Detail; error?: string }
          try {
            next = {
              data: await api<Detail>(path, 'GET', undefined, abort.signal),
            }
          } catch (e) {
            next = {
              error: e instanceof Error ? e.message : 'Unable to load data',
            }
          }
          if (!abort.signal.aborted)
            setDetails((old) => ({
              ...old,
              [path]: { ...old[path], error: undefined, ...next },
            }))
        }),
      )
      if (!abort.signal.aborted) timer = setTimeout(() => void load(), 5000)
    }
    void load()
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
  }, [key, turn])
  return details
}

function DatabaseRow({
  app,
  data,
  error,
  busy,
  onBackUp,
}: {
  app: AppRow
  data?: Detail
  error?: string
  busy: boolean
  onBackUp: (policy: string) => void
}) {
  const last = lastBackup(data)
  const latest = data?.archives[0]
  const policy = policyOf(data)
  return (
    <TableRow>
      <TableCell className="min-w-44 whitespace-normal">
        <Link
          to={appHref(app)}
          search={{ tab: 'backups' }}
          className="font-semibold break-words hover:underline"
        >
          {app.name}
        </Link>
        <div className="mt-0.5 text-[12.5px] break-words text-muted-foreground">
          {app.kind}
          {data &&
            (policy
              ? `, ${policy.name.charAt(0).toLowerCase()}${policy.name.slice(1)}${policy.enabled ? '' : ', paused'}`
              : ', no schedule')}
          {latest?.metadata.error && (
            <span className="block text-status-danger">
              The latest backup failed: {latest.metadata.error}
            </span>
          )}
          {error && (
            <span role="alert" className="block text-status-danger">
              {error}
            </span>
          )}
        </div>
      </TableCell>
      <TableCell>{data && <BackupDays detail={data} />}</TableCell>
      <TableCell className="text-[13px] text-muted-foreground">
        {data && (last ? last.text : 'None yet')}
        {last && (
          <span className="block text-[12.5px]">
            {bytes(last.metadata.size ?? 0)}
          </span>
        )}
      </TableCell>
      <TableCell>
        <div className="flex flex-wrap gap-1.5">
          {newestCopies(data).map((item) => (
            <Badge key={item.id} variant="secondary">
              {item.destination_name}
            </Badge>
          ))}
        </div>
      </TableCell>
      <TableCell className="text-right">
        {policy ? (
          <Button
            size="sm"
            disabled={busy}
            aria-label={`Back up ${app.name} now`}
            onClick={() => onBackUp(policy.id)}
          >
            Back up now
          </Button>
        ) : (
          data && (
            <Button asChild size="sm">
              <Link to={appHref(app)} search={{ tab: 'backups' }}>
                Set up backups
              </Link>
            </Button>
          )
        )}
      </TableCell>
    </TableRow>
  )
}

type Test = { state: 'running' | 'works' | 'failed'; log?: string }
function Places({
  project,
  databases,
}: {
  project: { slug: string; name: string }
  databases: AppRow[]
}) {
  const base = `/projects/${project.slug}/databases`
  const [turn, setTurn] = useState(0)
  const { data: list } = useLive<List>(base)
  const { data, error } = useLive<Destination[]>(
    `${base}/destinations/list`,
    turn,
  )
  const action = useAction()
  const [tests, setTests] = useState<Record<string, Test>>({}),
    [changing, setChanging] = useState<Place>()
  const abort = useRef<AbortController>(undefined)
  useEffect(() => {
    abort.current = new AbortController()
    return () => abort.current?.abort()
  }, [])
  const first = databases[0]!
  const serverOf = (connector: string) => {
    const resource = list?.resources.find(
      (item) => item.connector_id === connector,
    )
    return databases.find((app) => app.id === resource?.id)?.servers[0]
  }
  const test = async (place: Destination, resource: string) => {
    const signal = abort.current!.signal
    const show = (value: Test) =>
      !signal.aborted && setTests((old) => ({ ...old, [place.id]: value }))
    show({ state: 'running' })
    try {
      const { id } = await api<{ id: string }>(
        `${base}/destinations/${place.id}/test`,
        'POST',
        { resource, request_key: crypto.randomUUID() },
      )
      const job = await until(
        async () =>
          (await api<Detail>(`${base}/${resource}`)).jobs.find(
            (item) => item.id === id,
          ),
        (value) => !value || !['queued', 'running'].includes(value.state),
        signal,
      )
      show(
        job?.state === 'succeeded'
          ? { state: 'works' }
          : {
              state: 'failed',
              log: job?.log || 'The server did not say how it ended.',
            },
      )
    } catch (e) {
      show({
        state: 'failed',
        log: e instanceof Error ? e.message : 'That did not work',
      })
    }
  }
  return (
    <Section title={project.name}>
      <ErrorMessage message={error || action.error} />
      {data && !data.length && (
        <p className="text-[13px] text-muted-foreground">
          No place yet.{' '}
          <Link
            to={appHref(first)}
            search={{ tab: 'backups' }}
            className="text-primary hover:underline"
          >
            Add one with {first.name}
          </Link>
        </p>
      )}
      {!!data?.length && (
        <RowList>
          {data.map((place) => {
            const resource = list?.resources.find(
              (item) => item.connector_id === place.connector_id,
            )
            const server = serverOf(place.connector_id)
            const result = tests[place.id]
            const Icon = place.kind === 's3' ? HardDrive : Server
            return (
              <Row
                key={place.id}
                icon={
                  <Icon
                    className="size-[18px] shrink-0 self-center text-muted-foreground"
                    aria-hidden="true"
                  />
                }
                title={place.name}
                detail={
                  <>
                    {place.kind === 's3'
                      ? `S3 storage${server ? `, for databases on ${server}` : ''}`
                      : `Folder on ${server ?? 'the server'}`}
                    {place.same_server && (
                      <span className="block text-status-warning">
                        It runs on the same server as these databases. If the
                        server is lost, both are.
                      </span>
                    )}
                    {result?.log && (
                      <span
                        role="alert"
                        className="block whitespace-pre-wrap text-status-danger"
                      >
                        {result.log}
                      </span>
                    )}
                  </>
                }
              >
                {result && (
                  <StateMark
                    state={
                      result.state === 'running'
                        ? 'deploying'
                        : result.state === 'works'
                          ? 'done'
                          : 'failed'
                    }
                    label={
                      result.state === 'running'
                        ? 'Testing'
                        : result.state === 'works'
                          ? 'Works'
                          : 'Did not work'
                    }
                  />
                )}
                {list?.can_destinations && resource && (
                  <Button
                    size="sm"
                    aria-label={`Test ${place.name}`}
                    disabled={result?.state === 'running'}
                    onClick={() => void test(place, resource.id)}
                  >
                    Test
                  </Button>
                )}
                {list?.can_destinations && place.kind === 's3' && (
                  <Button
                    size="sm"
                    aria-label={`Change ${place.name}`}
                    disabled={!!action.busy}
                    onClick={() =>
                      void action.run('place', async () =>
                        setChanging(await loadPlace(base, place.id)),
                      )
                    }
                  >
                    Change
                  </Button>
                )}
              </Row>
            )
          })}
        </RowList>
      )}
      {changing && (
        <PlaceDialog
          base={base}
          place={changing}
          // Only for a new place.
          connector=""
          server=""
          onClose={() => {
            setChanging(undefined)
            setTurn((n) => n + 1)
          }}
        />
      )}
    </Section>
  )
}

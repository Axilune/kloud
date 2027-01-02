import { Link } from '@tanstack/react-router'
import { ExternalLink } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { isNewer, isRelease } from '@kloud/protocol/version'
import { api, hasServer, type Connector } from '../api'
import { ErrorMessage, useLive } from '../components'
import { SettingRow } from '../components/setting-row'
import { StateIcon, type State } from '../components/state-mark'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert'
import { Card, TableCard } from '../components/ui/card'
import { Button } from '../components/ui/controls'
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { versionName } from '../kloud-version'
import { Columns, Row, RowList, Section } from '../page'
import { useAction } from '../use-action'
import { ago, useWorkspace } from '../workspace'

interface Release {
  version: string
  notes: string
  url: string
  published: string
}
interface Update {
  id: string
  from_version: string
  to_version: string
  state: 'waiting' | 'running' | 'complete' | 'back' | 'failed'
  step: string | null
  error: string | null
  log: string | null
  automatic: boolean
  requested_by: string | null
  created: string
  finished: string | null
}
interface Overview {
  version: string
  release: boolean
  revision: string | null
  automatic: boolean
  checked: string | null
  problem: string | null
  obstacle: string | null
  newer: Release[]
  notes: Release | null
  current: Update | null
  history: Update[]
}

/** The notes are Markdown from GitHub. Only its lists and headings matter here. */
function Notes({ text }: { text: string }) {
  const lines = text
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/<!--.*?-->/g, '')
        .replace(/^(\s*)\*\s/, '$1- ')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/[*_`]{1,3}/g, '')
        .trim(),
    )
    .filter(Boolean)
  return (
    <div className="flex max-w-[72ch] flex-col gap-1 text-[13px] text-muted-foreground">
      {lines.slice(0, 40).map((line, index) =>
        line.startsWith('#') ? (
          <p
            key={index}
            className="pt-2 font-semibold text-foreground first:pt-0"
          >
            {line.replace(/^#+\s*/, '')}
          </p>
        ) : /^[-+]\s|^\d+\.\s/.test(line) ? (
          <p key={index} className="flex gap-2">
            <span aria-hidden="true">•</span>
            <span className="min-w-0 break-words">
              {line.replace(/^([-+]|\d+\.)\s*/, '')}
            </span>
          </p>
        ) : (
          <p key={index} className="break-words">
            {line}
          </p>
        ),
      )}
    </div>
  )
}

/** What happened, in words that stand on their own in the list. */
const results = {
  complete: (from: string, to: string) => ['done', `From ${from} to ${to}`],
  back: (from: string, to: string) => [
    'warning',
    `Went back from ${to} to ${from}`,
  ],
  failed: (from: string, to: string) => [
    'failed',
    `${from} to ${to} did not work`,
  ],
} as const satisfies Record<
  string,
  (from: string, to: string) => readonly [State, string]
>
function took(from: string, to: string) {
  const seconds = Math.round((Date.parse(to) - Date.parse(from)) / 1000)
  if (!(seconds > 0)) return ''
  const minutes = Math.round(seconds / 60)
  return minutes
    ? `, ${minutes} minute${minutes === 1 ? '' : 's'}`
    : `, ${seconds} second${seconds === 1 ? '' : 's'}`
}

/** How the connector of a server compares with this dashboard. */
function serverVersion(
  server: Connector,
  kloud: Overview,
): { name: string; note: string; state: State } {
  const status = server.agent_status
  if (!status)
    return { name: 'Not known', note: 'Not connected yet', state: 'new' }
  const automatic = server.auto_update ?? status.updater.enabled
  const name = versionName({
    ...status,
    version: status.version.replace(/-source$/, ''),
    release: isRelease(status.version),
    revision: status.revision === 'unknown' ? null : status.revision,
  })
  if (status.updater.state === 'failed')
    return {
      name,
      note: status.updater.error ?? 'The last update did not work',
      state: 'failed',
    }
  if (!kloud.release || !isRelease(status.version))
    return {
      name,
      note: automatic ? 'Updates by itself' : 'Does not update by itself',
      state: 'done',
    }
  if (status.version === kloud.version)
    return { name, note: 'Same as the dashboard', state: 'done' }
  if (isNewer(status.version, kloud.version))
    return { name, note: 'Newer than the dashboard', state: 'done' }
  return {
    name,
    note: automatic
      ? status.updater.state === 'checking'
        ? 'Updating, once its jobs are finished'
        : 'Older than the dashboard, updates soon'
      : 'Older than the dashboard, and does not update by itself',
    state: 'warning',
  }
}

export function Updates() {
  const { user } = useWorkspace()
  const [turn, setTurn] = useState(0),
    [open, setOpen] = useState<string>()
  const { data, error } = useLive<Overview>('/kloud-updates', turn)
  const { data: servers } = useLive<Connector[]>(
    hasServer(user, 'connectors.manage') ? '/connectors' : null,
    turn,
  )
  const { busy, error: failed, run } = useAction(() => setTurn((n) => n + 1))
  const { confirm, confirmationDialog } = useConfirmation()
  const current = data?.current
  // While it restarts, the dashboard does not answer. That is expected.
  const updating = useRef(false)
  const first = useRef<string>(undefined)
  useEffect(() => {
    if (!data) return
    first.current ??= data.version
    updating.current = !!data.current
    // This page belongs to the version from before.
    if (first.current !== data.version && !data.current) location.reload()
  }, [data])
  const newest = data?.newer[0]
  const install = async (release: Release) => {
    if (
      await confirm({
        title: `Update Kloud to ${release.version}?`,
        description:
          'The dashboard is away for about a minute. Your apps keep running. If the new version does not start, Kloud goes back to this one by itself, with all its data.',
        actionLabel: 'Update now',
      })
    )
      void run('install', () =>
        api('/kloud-updates/install', 'POST', { version: release.version }),
      )
  }
  if (!data) return <ErrorMessage message={error} />
  return (
    <>
      {confirmationDialog}
      <ErrorMessage message={updating.current ? '' : error} />
      <ErrorMessage message={failed} />
      {current && (
        <Alert>
          <AlertTitle>Updating to Kloud {current.to_version}</AlertTitle>
          <AlertDescription>
            <span role="status">
              {error
                ? 'The dashboard restarts. This page comes back by itself.'
                : `${current.step ?? 'Starting'}. Your apps keep running.`}
            </span>
          </AlertDescription>
        </Alert>
      )}
      {!current && newest && (
        <section className="flex flex-col gap-4 rounded-xl border border-selected-border bg-selected px-5 py-[18px]">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-3.5">
            <div className="min-w-0 flex-[1_1_320px]">
              <h2>Kloud {newest.version} is ready</h2>
              <p className="mt-1 max-w-[72ch] text-[13px] leading-normal text-muted-foreground">
                Kloud backs itself up and then updates the dashboard. Your apps
                keep running. If the new version does not start, it goes back to{' '}
                {data.version}.
                {newest.published &&
                  ` Released ${new Date(newest.published).toLocaleDateString()}.`}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button asChild variant="ghost">
                <a href={newest.url} target="_blank" rel="noreferrer">
                  Open it on GitHub
                  <ExternalLink aria-hidden="true" />
                </a>
              </Button>
              <Button
                variant="primary"
                disabled={!!busy || !!data.obstacle}
                onClick={() => void install(newest)}
              >
                Update now
              </Button>
            </div>
          </div>
          {data.obstacle && (
            <div className="flex max-w-[72ch] flex-col gap-2 text-[13px]">
              <p>
                Kloud cannot update itself here. {data.obstacle} To update it by
                hand, run this in its folder:
              </p>
              <code className="break-words">
                docker compose -f compose.dashboard.yaml pull && docker compose
                -f compose.dashboard.yaml up -d
              </code>
            </div>
          )}
          {data.newer.slice(0, 5).map((release) => (
            <div
              key={release.version}
              className="flex flex-col gap-2 border-t border-selected-border pt-4"
            >
              <h3 className="font-semibold">
                {data.newer.length > 1
                  ? `What is new in ${release.version}`
                  : 'What is new'}
              </h3>
              <Notes
                text={release.notes || 'This release has no description.'}
              />
            </div>
          ))}
        </section>
      )}
      <Columns
        side={
          <>
            <Section title="Automatic updates">
              <Card>
                <SettingRow
                  title="Install new releases by themselves"
                  detail="Kloud waits until nothing is being deployed, then updates the dashboard. Your servers follow with the same release, unless you turned that off in the settings of a server."
                  checked={data.automatic}
                  disabled={!!busy}
                  onChange={(automatic) =>
                    void run('automatic', () =>
                      api('/kloud-updates', 'PUT', { automatic }),
                    )
                  }
                />
                {data.obstacle && !newest && (
                  <p className="text-[13px] text-status-warning">
                    This cannot work here yet. {data.obstacle}
                  </p>
                )}
              </Card>
            </Section>
            {data.notes && (
              <Section title={`What came with ${data.version}`}>
                <Card>
                  <Notes
                    text={
                      data.notes.notes || 'This release has no description.'
                    }
                  />
                </Card>
              </Section>
            )}
          </>
        }
      >
        <Section
          title="Versions"
          description={
            data.problem
              ? `New releases could not be looked up. ${data.problem}.`
              : data.checked
                ? `${newest ? 'Looked' : 'Nothing newer. Looked'} for releases ${ago(data.checked)}.`
                : undefined
          }
          action={
            <Button
              size="sm"
              disabled={!!busy}
              onClick={() =>
                void run('check', () => api('/kloud-updates/check', 'POST'))
              }
            >
              {busy === 'check' ? 'Looking…' : 'Look for updates'}
            </Button>
          }
        >
          <TableCard>
            <Table>
              <TableCaption className="sr-only">
                Versions of the dashboard and of your servers
              </TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>Part</TableHead>
                  <TableHead>Version</TableHead>
                  <TableHead className="max-desk:hidden">State</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <Version
                  part="Dashboard"
                  name={versionName(data)}
                  state={newest ? 'warning' : 'done'}
                  note={
                    data.release
                      ? newest
                        ? `${newest.version} is ready`
                        : 'The newest release'
                      : 'Not a numbered release, so it does not update by itself'
                  }
                />
                {servers
                  ?.filter((server) => !server.revoked)
                  .map((server) => {
                    const found = serverVersion(server, data)
                    const away = server.stale && server.seen
                    return (
                      <Version
                        key={server.id}
                        part={
                          <Link
                            to="/servers/$serverId"
                            params={{ serverId: server.id }}
                            search={{ tab: 'settings' }}
                            className="hover:underline"
                          >
                            {server.name}
                          </Link>
                        }
                        name={found.name}
                        state={
                          away && found.state === 'done'
                            ? 'unreachable'
                            : found.state
                        }
                        note={`${found.note}${away ? `. Offline, last seen ${ago(server.seen)}` : ''}`}
                      />
                    )
                  })}
              </TableBody>
            </Table>
          </TableCard>
        </Section>
        {!!data.history.length && (
          <Section title="Updates so far">
            <RowList>
              {data.history.map((item) => {
                const [state, title] = (
                  results[item.state as keyof typeof results] ?? results.failed
                )(item.from_version, item.to_version)
                return (
                  <Row
                    key={item.id}
                    icon={<StateIcon state={state} />}
                    title={title}
                    detail={
                      <>
                        {new Date(item.finished!).toLocaleString()}
                        {took(item.created, item.finished!)},{' '}
                        {item.automatic
                          ? 'by itself'
                          : `started by ${item.requested_by}`}
                        {item.error && (
                          <span className="block max-w-[72ch] text-status-danger">
                            {item.error}
                          </span>
                        )}
                        {item.log && open === item.id && (
                          <pre
                            tabIndex={0}
                            aria-label="Log of this update"
                            className="mt-2 max-h-80 overflow-auto rounded-md bg-rail p-3 font-mono text-[12.5px] whitespace-pre-wrap"
                          >
                            {item.log}
                          </pre>
                        )}
                      </>
                    }
                  >
                    {item.log && (
                      <Button
                        size="sm"
                        aria-expanded={open === item.id}
                        aria-label={`${open === item.id ? 'Hide the log' : 'Log'} of ${item.from_version} to ${item.to_version}`}
                        onClick={() =>
                          setOpen(open === item.id ? undefined : item.id)
                        }
                      >
                        {open === item.id ? 'Hide the log' : 'Log'}
                      </Button>
                    )}
                  </Row>
                )
              })}
            </RowList>
          </Section>
        )}
      </Columns>
    </>
  )
}

function Version({
  part,
  name,
  state,
  note,
}: {
  part: ReactNode
  name: string
  state: State
  note: string
}) {
  const text = (
    <span className="inline-flex items-baseline gap-[7px] text-[13px] text-muted-foreground">
      <StateIcon state={state} />
      <span className="min-w-0">{note}</span>
    </span>
  )
  return (
    <TableRow>
      <TableCell className="pl-[18px] align-top whitespace-normal">
        <span className="font-semibold break-words">{part}</span>
        <div className="mt-0.5 desk:hidden">{text}</div>
      </TableCell>
      <TableCell className="align-top font-mono text-[12.5px] whitespace-normal">
        {name}
      </TableCell>
      <TableCell className="pr-[18px] align-top whitespace-normal max-desk:hidden">
        {text}
      </TableCell>
    </TableRow>
  )
}

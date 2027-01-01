import { Link } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { isNewer, isRelease } from '@kloud/protocol/version'
import { api, hasServer, type Connector } from '../api'
import { ErrorMessage, useLive } from '../components'
import { StateMark } from '../components/state-mark'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert'
import { Card } from '../components/ui/card'
import { Button } from '../components/ui/controls'
import { Field, FieldDescription, FieldLabel } from '../components/ui/field'
import { Switch } from '../components/ui/switch'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { versionName } from '../kloud-version'
import { Facts, Row, RowList, Section } from '../page'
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

const results = {
  complete: { state: 'running', label: 'Installed' },
  back: { state: 'failed', label: 'Went back to the version from before' },
  failed: { state: 'failed', label: 'Did not work' },
} as const

/** How the connector of a server compares with this dashboard. */
function serverVersion(server: Connector, kloud: Overview) {
  const status = server.agent_status
  if (!status) return { name: 'Not known', note: 'Not connected yet' }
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
      bad: true,
    }
  if (!kloud.release || !isRelease(status.version))
    return {
      name,
      note: automatic ? 'Updates by itself' : 'Does not update by itself',
    }
  if (status.version === kloud.version)
    return { name, note: 'Same as the dashboard' }
  if (isNewer(status.version, kloud.version))
    return { name, note: 'Newer than the dashboard' }
  return {
    name,
    note: automatic
      ? status.updater.state === 'checking'
        ? 'Updating, once its jobs are finished'
        : 'Older than the dashboard, updates soon'
      : 'Older than the dashboard, and does not update by itself',
    old: true,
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
        <Section
          title={`Kloud ${newest.version} is available`}
          description={
            newest.published &&
            `Released ${new Date(newest.published).toLocaleDateString()}`
          }
          action={
            <Button
              variant="primary"
              disabled={!!busy || !!data.obstacle}
              onClick={() => void install(newest)}
            >
              Update now
            </Button>
          }
        >
          <Card>
            {data.obstacle && (
              <div className="flex max-w-[72ch] flex-col gap-2 text-[13px]">
                <p>
                  Kloud cannot update itself here. {data.obstacle} To update it
                  by hand, run this in its folder:
                </p>
                <code className="break-words">
                  docker compose -f compose.dashboard.yaml pull && docker
                  compose -f compose.dashboard.yaml up -d
                </code>
              </div>
            )}
            {data.newer.slice(0, 5).map((release) => (
              <div key={release.version} className="flex flex-col gap-2">
                <h3 className="font-semibold">
                  {data.newer.length > 1
                    ? `What changed in ${release.version}`
                    : 'What changed'}
                </h3>
                <Notes
                  text={release.notes || 'This release has no description.'}
                />
              </div>
            ))}
            <a
              href={newest.url}
              target="_blank"
              rel="noreferrer"
              className="self-start text-[13px] underline underline-offset-4"
            >
              Open it on GitHub
            </a>
          </Card>
        </Section>
      )}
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
            disabled={!!busy}
            onClick={() =>
              void run('check', () => api('/kloud-updates/check', 'POST'))
            }
          >
            {busy === 'check' ? 'Looking…' : 'Look for updates'}
          </Button>
        }
      >
        <RowList>
          <Row
            title="Dashboard"
            detail={
              data.release
                ? newest
                  ? `${newest.version} is available`
                  : 'The newest release'
                : 'Not a numbered release, so it does not update by itself'
            }
          >
            <span className="tabular-nums">{versionName(data)}</span>
          </Row>
          {servers
            ?.filter((server) => !server.revoked)
            .map((server) => {
              const { name, note, bad, old } = serverVersion(server, data) as {
                name: string
                note: string
                bad?: boolean
                old?: boolean
              }
              return (
                <Row
                  key={server.id}
                  title={
                    <Link
                      to="/servers/$serverId"
                      params={{ serverId: server.id }}
                      search={{ tab: 'settings' }}
                      className="hover:underline"
                    >
                      {server.name}
                    </Link>
                  }
                  detail={
                    <span
                      className={
                        bad
                          ? 'text-status-danger'
                          : old
                            ? 'text-status-warning'
                            : undefined
                      }
                    >
                      {note}
                      {server.stale && server.seen
                        ? `. Offline, last seen ${ago(server.seen)}`
                        : ''}
                    </span>
                  }
                >
                  <span className="tabular-nums">{name}</span>
                </Row>
              )
            })}
        </RowList>
      </Section>
      <Section title="Automatic updates">
        <Card>
          <Field orientation="horizontal" className="items-start">
            <Switch
              checked={data.automatic}
              disabled={!!busy}
              onCheckedChange={(automatic) =>
                void run('automatic', () =>
                  api('/kloud-updates', 'PUT', { automatic }),
                )
              }
            />
            <div className="flex flex-col gap-1">
              <FieldLabel>Install new releases by themselves</FieldLabel>
              <FieldDescription>
                Kloud waits until nothing is being deployed, then updates the
                dashboard. Your servers follow with the same release, unless you
                turned that off in the settings of a server. Apps keep running.
              </FieldDescription>
            </div>
          </Field>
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
              text={data.notes.notes || 'This release has no description.'}
            />
          </Card>
        </Section>
      )}
      {!!data.history.length && (
        <Section title="Updates so far">
          <RowList>
            {data.history.map((item) => {
              const result = results[item.state as keyof typeof results]
              return (
                <Row
                  key={item.id}
                  title={`${item.from_version} to ${item.to_version}`}
                  detail={
                    <>
                      {new Date(item.finished!).toLocaleString()},{' '}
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
                  <StateMark state={result.state} label={result.label} />
                  {item.log && (
                    <Button
                      aria-expanded={open === item.id}
                      onClick={() =>
                        setOpen(open === item.id ? undefined : item.id)
                      }
                    >
                      {open === item.id ? 'Hide the log' : 'Show the log'}
                    </Button>
                  )}
                </Row>
              )
            })}
          </RowList>
        </Section>
      )}
    </>
  )
}

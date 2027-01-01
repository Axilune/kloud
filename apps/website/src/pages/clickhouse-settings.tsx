import { useEffect, useState } from 'react'
import type { ClickhouseSettings as Settings } from '@kloud/protocol/databases'
import { api } from '../api'
import { bytes, ErrorMessage, useLive } from '../components'
import { Card } from '../components/ui/card'
import { Button, Input, Textarea } from '../components/ui/controls'
import { DialogFooter } from '../components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '../components/ui/field'
import { Form } from '../components/ui/form'
import { SearchSelect } from '../components/ui/search-select'
import { useAction } from '../use-action'
import { Modal } from './database-backups'

type Group = 'queries' | 'server'
interface Answer {
  ready: boolean
  settings: Settings
  logs: { queries: number; server: number; measured: string } | null
  busy?: string
  last?: { kind: string; state: string; log: string | null }
}
const groups: Record<Group, { title: string; about: string }> = {
  queries: {
    title: 'Query logs',
    about: 'Every query that ran, how long it took and what it read.',
  },
  server: {
    title: 'Server logs',
    about:
      'Measurements and traces of ClickHouse itself. These usually grow the most.',
  },
}

/** How ClickHouse keeps logs about itself, its limits and extra configuration. */
export function ClickhouseSettings({ path }: { path: string }) {
  const [turn, setTurn] = useState(0),
    [draft, setDraft] = useState<Settings>(),
    [asking, setAsking] = useState(false),
    [clearing, setClearing] = useState<Group>()
  const base = `${path}/settings`
  const { data, error } = useLive<Answer>(base, turn)
  const again = () => setTurn((n) => n + 1)
  const save = useAction(() => {
    setAsking(false)
    again()
  })
  const clear = useAction(() => {
    setClearing(undefined)
    again()
  })
  const ready = data?.ready
  // Sizes change all the time, so they are measured when someone looks.
  useEffect(() => {
    if (ready) void api(`${base}/log-sizes`, 'POST').catch(() => undefined)
  }, [ready, base])
  const saved = data && JSON.stringify(data.settings)
  useEffect(() => setDraft(undefined), [saved])
  if (!data) return <ErrorMessage message={error} />
  const value = draft ?? data.settings
  const set = (part: Partial<Settings>) => setDraft({ ...value, ...part })
  const changed = JSON.stringify(value) !== saved
  const working = data.busy === 'configure' || data.busy === 'clear-logs'
  const number = (
    key: 'memory_mb' | 'connections' | 'concurrent',
    label: string,
  ) => (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      <Input
        type="number"
        min={1}
        placeholder="Default"
        value={value[key] ?? ''}
        onChange={(event) =>
          set({
            [key]: event.target.value ? Number(event.target.value) : null,
          })
        }
      />
    </Field>
  )
  return (
    <>
      <ErrorMessage message={error} />
      {!data.ready && (
        <p className="text-[13px] text-status-warning">
          Update the connector on this server to change these settings.
        </p>
      )}
      {data.last?.state === 'failed' && !working && (
        <ErrorMessage
          message={data.last.log || 'The last change did not work.'}
        />
      )}
      <Form
        className="flex flex-col gap-6"
        onSubmit={(event) => {
          event.preventDefault()
          setAsking(true)
        }}
      >
        <Card>
          <h2>Logs of ClickHouse</h2>
          <p className="text-[13px] text-muted-foreground">
            ClickHouse writes about itself into its own tables. They are not
            your data and can fill a disk.
          </p>
          {(['queries', 'server'] as const).map((group) => {
            const keep = value[group]
            return (
              <div
                key={group}
                className="flex flex-wrap items-end justify-between gap-4 border-t border-border pt-4"
              >
                <Field className="max-w-[420px] min-w-0 flex-1 basis-[260px]">
                  <FieldLabel>{groups[group].title}</FieldLabel>
                  <div className="flex gap-3">
                    <SearchSelect
                      aria-label={groups[group].title}
                      value={typeof keep === 'number' ? 'days' : keep}
                      onChange={(event) =>
                        set({
                          [group]:
                            event.target.value === 'days'
                              ? 7
                              : event.target.value,
                        })
                      }
                    >
                      <option value="default">As ClickHouse does it</option>
                      <option value="days">Keep for some days</option>
                      <option value="off">Off</option>
                    </SearchSelect>
                    {typeof keep === 'number' && (
                      <Input
                        type="number"
                        required
                        min={1}
                        max={3650}
                        className="max-w-[90px]"
                        aria-label={`Days to keep ${groups[group].title.toLowerCase()}`}
                        value={keep || ''}
                        onChange={(event) =>
                          set({ [group]: Number(event.target.value) })
                        }
                      />
                    )}
                  </div>
                  <FieldDescription>{groups[group].about}</FieldDescription>
                </Field>
                <div className="flex items-center gap-3">
                  <span className="text-[13px] tabular-nums">
                    {data.logs
                      ? `${bytes(data.logs[group])} now`
                      : data.ready
                        ? 'Measuring…'
                        : ''}
                  </span>
                  <Button
                    type="button"
                    disabled={!data.ready || working || !data.logs?.[group]}
                    onClick={() => setClearing(group)}
                  >
                    Clear
                  </Button>
                </div>
              </div>
            )
          })}
        </Card>
        <Card>
          <h2>Limits</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            {number('memory_mb', 'Memory it may use (MB)')}
            {number('connections', 'Connections at the same time')}
            {number('concurrent', 'Queries at the same time')}
            <Field>
              <FieldLabel>Log file</FieldLabel>
              <SearchSelect
                value={value.level ?? ''}
                onChange={(event) =>
                  set({
                    level: (event.target.value || null) as Settings['level'],
                  })
                }
              >
                <option value="">Default</option>
                <option value="warning">Only warnings</option>
                <option value="information">Information</option>
                <option value="debug">Everything</option>
              </SearchSelect>
            </Field>
          </div>
        </Card>
        <Card>
          <h2>Your own configuration</h2>
          <Field>
            <FieldLabel>YAML or XML</FieldLabel>
            <Textarea
              rows={8}
              maxLength={32768}
              spellCheck={false}
              className="font-mono text-[12.5px]"
              placeholder="max_table_size_to_drop: 0"
              value={value.custom}
              onChange={(event) => set({ custom: event.target.value })}
            />
            <FieldDescription>
              Like a file in config.d. It is used after the settings above. XML
              starts with {'<clickhouse>'}.
            </FieldDescription>
          </Field>
        </Card>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="primary"
            disabled={!data.ready || !changed || working}
          >
            {data.busy === 'configure' ? 'Applying…' : 'Save and restart'}
          </Button>
          {changed && !working && (
            <Button type="button" onClick={() => setDraft(undefined)}>
              Undo changes
            </Button>
          )}
        </div>
      </Form>
      {asking && (
        <Modal
          title="Restart ClickHouse?"
          description="It uses the new settings after a restart, and cannot be reached for a few seconds. If it does not start with them, the old settings come back."
          onClose={() => setAsking(false)}
        >
          <p className="text-[13px] text-muted-foreground">
            Turning a log off keeps what it already wrote. Use Clear to free
            that space.
          </p>
          <ErrorMessage message={save.error} />
          <DialogFooter>
            <Button onClick={() => setAsking(false)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!!save.busy}
              onClick={() =>
                void save.run('save', () => api(base, 'PUT', value))
              }
            >
              Save and restart
            </Button>
          </DialogFooter>
        </Modal>
      )}
      {clearing && (
        <Modal
          title={`Clear the ${groups[clearing].title.toLowerCase()}?`}
          description={`This deletes ${bytes(data.logs?.[clearing] ?? 0)} of logs that ClickHouse wrote about itself. It cannot be undone. Your own tables are not touched.`}
          onClose={() => setClearing(undefined)}
        >
          <ErrorMessage message={clear.error} />
          <DialogFooter>
            <Button onClick={() => setClearing(undefined)}>Cancel</Button>
            <Button
              variant="destructive"
              disabled={!!clear.busy}
              onClick={() =>
                void clear.run('clear', () =>
                  api(`${base}/clear-logs`, 'POST', { logs: clearing }),
                )
              }
            >
              Clear
            </Button>
          </DialogFooter>
        </Modal>
      )}
    </>
  )
}

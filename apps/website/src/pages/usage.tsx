import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { api } from '../api'
import { bytes, ErrorMessage, useLive } from '../components'
import { overMemory, Sparkline } from '../components/sparkline'
import { Card } from '../components/ui/card'
import { Button, Input } from '../components/ui/controls'
import { DialogFooter } from '../components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '../components/ui/field'
import { Form } from '../components/ui/form'
import { SearchSelect } from '../components/ui/search-select'
import { Nothing, Row, RowList, Section } from '../page'
import { useAction } from '../use-action'
import { ago, appHref, type AppRow, type Volume } from '../workspace'
import { cn } from '@/lib/utils'
import { Modal } from './database-backups'

/** Memory now and in the last hour, and the limit that makes it red. */
export function MemoryUse({
  app,
  path,
  editable,
  onSaved,
}: {
  app: AppRow
  path: string
  editable: boolean
  onSaved: () => void
}) {
  const [open, setOpen] = useState(false)
  const over = app.memory !== null && overMemory(app.memory, app)
  return (
    <div className="flex flex-col items-start gap-1.5">
      <span className="text-[13px] text-muted-foreground">Memory</span>
      <span
        className={cn(
          'text-[15px] font-semibold tabular-nums',
          app.memory !== null &&
            (over ? 'text-status-danger' : 'text-status-success'),
        )}
      >
        {app.memory === null ? 'Not running' : bytes(app.memory)}
      </span>
      <Sparkline
        values={app.trend}
        limit={app.memory_warning ?? app.memory_limit}
        over={over}
      />
      <span className="text-[13px] text-muted-foreground">
        {app.memory_warning
          ? `Red above ${bytes(app.memory_warning)}`
          : app.memory_limit
            ? `It can use up to ${bytes(app.memory_limit)}`
            : 'No limit set'}
      </span>
      {editable && (
        <Button
          variant="link"
          className="h-auto p-0 text-[13px]"
          onClick={() => setOpen(true)}
        >
          {app.memory_warning ? 'Change the limit' : 'Set a limit'}
        </Button>
      )}
      {open && (
        <MemoryLimit
          app={app}
          path={path}
          onClose={() => {
            setOpen(false)
            onSaved()
          }}
        />
      )}
    </div>
  )
}
const units = { MiB: 1024 ** 2, GiB: 1024 ** 3 }
function MemoryLimit({
  app,
  path,
  onClose,
}: {
  app: AppRow
  path: string
  onClose: () => void
}) {
  const now = app.memory_warning
  const [unit, setUnit] = useState<keyof typeof units>(
      now && now % units.GiB ? 'MiB' : 'GiB',
    ),
    [amount, setAmount] = useState(now ? String(now / units[unit]) : '')
  const { busy, error, run } = useAction(onClose)
  const save = (value: number | null) =>
    void run('save', () => api(path, 'PUT', { bytes: value }))
  return (
    <Modal
      title={`Memory limit of ${app.name}`}
      description="The line turns red when it uses more than this. It is only a warning, the app keeps running."
      onClose={onClose}
    >
      <Form
        onSubmit={(event) => {
          event.preventDefault()
          save(Math.round(Number(amount) * units[unit]))
        }}
      >
        <div className="grid grid-cols-[minmax(0,1fr)_120px] gap-3">
          <Field>
            <FieldLabel>Red above</FieldLabel>
            <Input
              type="number"
              required
              autoFocus
              min={unit === 'GiB' ? 0.1 : 1}
              step="any"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel>Unit</FieldLabel>
            <SearchSelect
              value={unit}
              onChange={(event) =>
                setUnit(event.target.value as keyof typeof units)
              }
            >
              <option value="MiB">MiB</option>
              <option value="GiB">GiB</option>
            </SearchSelect>
          </Field>
        </div>
        <ErrorMessage message={error} />
        <DialogFooter>
          {now && (
            <Button
              type="button"
              className="mr-auto"
              disabled={!!busy}
              onClick={() => save(null)}
            >
              Remove the limit
            </Button>
          )}
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!!busy}>
            Save
          </Button>
        </DialogFooter>
      </Form>
    </Modal>
  )
}

// Docker gives storage without a name 64 characters that mean nothing.
const volumeName = (name: string) =>
  /^[a-f0-9]{64}$/.test(name) ? `Without a name (${name.slice(0, 8)})` : name
function VolumeSize({ volume }: { volume: Volume }) {
  return (
    <span
      className={cn(
        'text-[13px] tabular-nums',
        volume.over ? 'font-semibold text-status-warning' : undefined,
      )}
    >
      {bytes(volume.size)}
      {volume.share !== null &&
        `, ${volume.share < 1 ? 'less than 1' : Math.round(volume.share)}% of the server`}
    </span>
  )
}
export function VolumeUse({ app }: { app: AppRow }) {
  if (!app.volumes.length) return null
  return (
    <Card>
      <h2>Storage</h2>
      <ul className="m-0 flex list-none flex-col divide-y divide-border p-0">
        {app.volumes.map((volume) => (
          <li
            key={volume.name}
            className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2.5 first:pt-0 last:pb-0"
          >
            <code className="min-w-0 text-[12.5px] break-all">
              {volumeName(volume.name)}
            </code>
            <VolumeSize volume={volume} />
          </li>
        ))}
      </ul>
    </Card>
  )
}

interface ServerVolumes {
  measured: string | null
  total: number | null
  limit: number
  volumes: (Volume & {
    used_by: {
      name: string
      app: {
        type: 'service' | 'database'
        project: string
        slug?: string
        id?: string
      } | null
    }[]
  })[]
}
export function ServerStorage({
  server,
  editable,
}: {
  server: string
  editable: boolean
}) {
  const [turn, setTurn] = useState(0),
    [percent, setPercent] = useState<string>(),
    [all, setAll] = useState(false)
  const path = `/connectors/${server}/volumes`
  const { data, error } = useLive<ServerVolumes>(path, turn)
  const action = useAction(() => {
    setPercent(undefined)
    setTurn((n) => n + 1)
  })
  const shown = all ? data?.volumes : data?.volumes.slice(0, 20)
  return (
    <>
      <ErrorMessage message={error || action.error} />
      {data && (
        <>
          <Card>
            <h2>Warning</h2>
            <Form
              className="flex-row flex-wrap items-end gap-3"
              onSubmit={(event) => {
                event.preventDefault()
                void action.run('save', () =>
                  api(path, 'PUT', { percent: Number(percent) }),
                )
              }}
            >
              <Field className="w-auto">
                <FieldLabel>
                  Warn when one volume uses more than (% of this server)
                </FieldLabel>
                <Input
                  type="number"
                  required
                  min={1}
                  max={100}
                  className="max-w-[120px]"
                  disabled={!editable}
                  value={percent ?? String(data.limit)}
                  onChange={(event) => setPercent(event.target.value)}
                />
                <FieldDescription>
                  The warning shows on Home.
                  {data.total && ` This server has ${bytes(data.total)}.`}
                </FieldDescription>
              </Field>
              {percent !== undefined && percent !== String(data.limit) && (
                <Button disabled={!!action.busy}>Save</Button>
              )}
            </Form>
          </Card>
          <Section
            title="Volumes"
            description={
              data.measured
                ? `Measured ${ago(data.measured)}. This happens about once an hour.`
                : undefined
            }
          >
            {!data.measured ? (
              <Nothing title="Not measured yet">
                <p className="max-w-[56ch] text-[13px] text-muted-foreground">
                  This takes a few minutes after the server connects. If it
                  stays like this, update its connector.
                </p>
              </Nothing>
            ) : data.volumes.length ? (
              <>
                <RowList>
                  {shown!.map((volume) => (
                    <Row
                      key={volume.name}
                      title={
                        <code className="text-[13px] break-all">
                          {volumeName(volume.name)}
                        </code>
                      }
                      detail={
                        volume.used_by.length
                          ? volume.used_by.map((item, index) => (
                              <span key={item.name}>
                                {index ? ', ' : ''}
                                {item.app ? (
                                  <Link
                                    to={appHref({
                                      ...item.app,
                                      slug: item.app.slug ?? '',
                                    })}
                                    className="text-primary hover:underline"
                                  >
                                    {item.name}
                                  </Link>
                                ) : (
                                  item.name
                                )}
                              </span>
                            ))
                          : 'No container uses it'
                      }
                    >
                      <VolumeSize volume={volume} />
                    </Row>
                  ))}
                </RowList>
                {!all && data.volumes.length > 20 && (
                  <Button className="self-start" onClick={() => setAll(true)}>
                    Show all {data.volumes.length}
                  </Button>
                )}
              </>
            ) : (
              <p className="text-[13px] text-dim">
                There are no volumes on this server.
              </p>
            )}
          </Section>
        </>
      )}
    </>
  )
}

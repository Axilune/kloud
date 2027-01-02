import { useState, type ComponentProps } from 'react'
import { api } from '../api'
import { bytes, ErrorMessage, useLive } from '../components'
import { overMemory, Sparkline } from '../components/sparkline'
import { Card } from '../components/ui/card'
import { Button, Input } from '../components/ui/controls'
import { DialogFooter } from '../components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '../components/ui/field'
import { Form } from '../components/ui/form'
import { SearchSelect } from '../components/ui/search-select'
import { useAction } from '../use-action'
import type { AppRow, Volume } from '../workspace'
import { cn } from '@/lib/utils'
import { Modal } from './database-backups'
import { StorageList } from './storage'

/** Memory now and in the last hour, and the limit that makes it red. */
export function MemoryUse({
  app,
  path,
  editable,
  onSaved,
}: {
  app: AppRow
  path: string
  /** Shows the button for the limit here. */
  editable: boolean
  onSaved: () => void
}) {
  const over = app.memory !== null && overMemory(app.memory, app)
  return (
    <div className="flex min-w-0 flex-col items-start gap-1.5">
      <div className="flex w-full flex-wrap items-baseline justify-between gap-x-3">
        <span className="font-medium">Memory</span>
        <span
          className={cn(
            'text-[13px] tabular-nums',
            over ? 'font-semibold text-status-danger' : 'text-muted-foreground',
          )}
        >
          {app.memory === null
            ? 'Not running'
            : app.memory_limit
              ? `${bytes(app.memory)} of ${bytes(app.memory_limit)}`
              : bytes(app.memory)}
        </span>
      </div>
      <Sparkline
        values={app.trend}
        limit={app.memory_warning ?? app.memory_limit}
        over={over}
        className="h-[72px] w-full"
      />
      <span className="text-[13px] text-muted-foreground">
        {app.memory_warning
          ? `Red above ${bytes(app.memory_warning)}`
          : app.memory_limit
            ? `It can use up to ${bytes(app.memory_limit)}`
            : 'No limit set'}
      </span>
      {editable && (
        <MemoryLimitButton
          app={app}
          path={path}
          onSaved={onSaved}
          variant="link"
        />
      )}
    </div>
  )
}
/** Opens the question from how much memory on the line turns red. */
export function MemoryLimitButton({
  app,
  path,
  onSaved,
  ...props
}: {
  app: AppRow
  path: string
  onSaved: () => void
} & Pick<ComponentProps<typeof Button>, 'variant' | 'size'>) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button {...props} onClick={() => setOpen(true)}>
        {app.memory_warning ? 'Change the limit' : 'Set a warning'}
      </Button>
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
    </>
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
export const volumeName = (name: string) =>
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
  total: number | null
  limit: number
}
export function ServerStorage({
  server,
  editable,
}: {
  server: string
  editable: boolean
}) {
  const [turn, setTurn] = useState(0),
    [percent, setPercent] = useState<string>()
  const path = `/connectors/${server}/volumes`
  const { data, error } = useLive<ServerVolumes>(path, turn)
  const action = useAction(() => {
    setPercent(undefined)
    setTurn((n) => n + 1)
  })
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
          <StorageList server={server} />
        </>
      )}
    </>
  )
}

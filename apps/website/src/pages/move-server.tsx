import { ArrowRightLeft } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { bytes, ErrorMessage, usePolling } from '../components'
import { Callout } from '../components/callout'
import { StateMark } from '../components/state-mark'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { Button } from '../components/ui/controls'
import { DialogFooter } from '../components/ui/dialog'
import { Field, FieldLabel } from '../components/ui/field'
import { Form } from '../components/ui/form'
import { SearchSelect } from '../components/ui/search-select'
import { Row, RowList, Section } from '../page'
import { useAction } from '../use-action'
import { ago, useWorkspace } from '../workspace'
import { Modal } from './database-backups'

interface Move {
  id: string
  state: 'running' | 'done' | 'failed'
  step: string
  bytes: number
  error: string | null
  finished: string | null
  from_name: string
  to_name: string
}
interface State {
  current: Move | null
  /** Old copies that are still on their server. */
  copies: Move[]
  /** The newest old copy, if it can be used again. */
  back: string | null
  servers: { id: string; name: string }[]
}
interface Plan {
  problems: string[]
  changes: string[]
  pause: 'none' | 'storage'
  size: number
  from: string
  to: string
}
const steps: Record<string, (move: Move) => string> = {
  check: () => 'Getting ready',
  image: () => 'Copying the app. It keeps running',
  copy: () => 'Copying its storage. It keeps running',
  pause: () => 'Stopped for a moment, to copy the last changes',
  start: (move) => `Starting on ${move.to_name}`,
  switch: (move) => `Leading visitors to ${move.to_name}`,
  settle: (move) => `Leading visitors to ${move.to_name}`,
  undo: (move) => `Did not work. Starting it on ${move.from_name} again`,
}

/** Takes an app or database to another server, and keeps the old copy. */
export function MoveServer({
  base,
  name,
  kind,
  row,
  onMoved,
}: {
  base: string
  name: string
  kind: 'app' | 'database'
  /** Inside a `RowList`, instead of a section of its own. */
  row?: boolean
  onMoved?: () => void
}) {
  const path = `${base}/server-move`
  const [open, setOpen] = useState(false),
    [changed, setChanged] = useState(0)
  const { refresh } = useWorkspace()
  const { data, error: loadError } = usePolling<State>(path, changed)
  const { confirm, confirmationDialog } = useConfirmation()
  const { busy, error, run } = useAction(() => {
    setChanged((value) => value + 1)
    refresh()
    onMoved?.()
  })
  const move = data?.current
  const running = move?.state === 'running'
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setChanged((value) => value + 1), 1500)
    return () => clearInterval(timer)
  }, [running])
  // The rest of the page shows the new server once it is there.
  const before = useRef(running)
  useEffect(() => {
    if (before.current && !running) {
      refresh()
      onMoved?.()
    }
    before.current = running
  })
  const choose = (
    <Button
      type="button"
      disabled={!data?.servers.length || running || !!busy}
      onClick={() => setOpen(true)}
    >
      Choose server
    </Button>
  )
  const nowhere =
    data && !data.servers.length && 'There is no other server it could go to.'
  const progress = move && running && (
    <Row
      title={`From ${move.from_name} to ${move.to_name}`}
      detail={
        <span className="tabular-nums">
          {(steps[move.step] ?? steps.check!)(move)}
          {move.bytes > 0 && `. ${bytes(move.bytes)} copied`}
        </span>
      }
    >
      <StateMark state="deploying" label="Moving" />
    </Row>
  )
  const copies =
    !running &&
    data?.copies.map((copy) => (
      <Row
        key={copy.id}
        title={`Old copy on ${copy.from_name}`}
        detail={`Stopped ${ago(copy.finished)}, with the data of that moment.`}
      >
        {copy.id === data.back && (
          <Button
            type="button"
            disabled={!!busy}
            onClick={async () => {
              if (
                await confirm({
                  title: `Use the old copy on ${copy.from_name}?`,
                  description: `Everything saved in ${name} since the move is not in it. To keep that, move it to ${copy.from_name} with Choose server instead.`,
                  actionLabel: 'Use old copy',
                  variant: 'destructive',
                })
              )
                void run('back', () => api(`${path}/back`, 'POST', {}))
            }}
          >
            {busy === 'back' ? 'Going back…' : 'Use it again'}
          </Button>
        )}
        <Button
          type="button"
          disabled={!!busy}
          onClick={async () => {
            if (
              await confirm({
                title: `Delete the old copy on ${copy.from_name}?`,
                description: `Its containers and storage there are removed. ${name} keeps running on its server.`,
                actionLabel: 'Delete old copy',
                variant: 'destructive',
              })
            )
              void run('delete', () =>
                api(`${path}/copies/${copy.id}`, 'DELETE'),
              )
          }}
        >
          Delete
        </Button>
      </Row>
    ))
  const dialogs = (
    <>
      {confirmationDialog}
      {open && data && (
        <ServerDialog
          path={path}
          name={name}
          kind={kind}
          servers={data.servers}
          onClose={() => setOpen(false)}
          onStarted={() => setChanged((value) => value + 1)}
        />
      )}
    </>
  )
  const failure = move?.state === 'failed' && (
    <Callout
      tone="danger"
      title={`The last move did not work. It still runs on ${move.from_name}`}
    >
      {move.error}
    </Callout>
  )
  if (row)
    return (
      <>
        <Row
          icon={
            <ArrowRightLeft
              className="size-4 shrink-0 self-center text-muted-foreground"
              aria-hidden="true"
            />
          }
          title="Move to another server"
          below={
            (error || loadError || failure) && (
              <>
                <ErrorMessage message={error || loadError} />
                {failure}
              </>
            )
          }
          detail={
            <>
              Kloud copies the {kind} while it runs, and only leads visitors to
              the new server once it works there. {nowhere}
            </>
          }
        >
          {choose}
          {dialogs}
        </Row>
        {progress}
        {copies}
      </>
    )
  return (
    <Section
      title="Move to another server"
      description={`For maintenance, or when a server gets too small. Kloud copies the ${kind} while it runs, and only leads visitors to the new server once it works there.`}
      action={choose}
    >
      {dialogs}
      <ErrorMessage message={error || loadError} />
      {nowhere && (
        <p className="text-[13px] text-muted-foreground">{nowhere}</p>
      )}
      <div role="status">
        {progress && <RowList>{progress}</RowList>}
        {failure}
      </div>
      {copies && !!copies.length && <RowList>{copies}</RowList>}
    </Section>
  )
}
function ServerDialog({
  path,
  name,
  kind,
  servers,
  onClose,
  onStarted,
}: {
  path: string
  name: string
  kind: 'app' | 'database'
  servers: State['servers']
  onClose: () => void
  onStarted: () => void
}) {
  const [to, setTo] = useState(servers.length === 1 ? servers[0]!.id : ''),
    [plan, setPlan] = useState<Plan>(),
    [failure, setFailure] = useState('')
  const { busy, error, run } = useAction(onStarted)
  useEffect(() => {
    if (!to) return
    let current = true
    setPlan(undefined)
    setFailure('')
    api<Plan>(path, 'POST', { to })
      .then((result) => current && setPlan(result))
      .catch((reason) => current && setFailure(reason.message))
    return () => {
      current = false
    }
  }, [path, to])
  return (
    <Modal
      title={`Move ${name} to another server`}
      description="Nothing changes until you confirm."
      onClose={onClose}
    >
      <Form
        onSubmit={(event) => {
          event.preventDefault()
          void run('move', async () => {
            await api(path, 'POST', { to, confirm: true })
            onClose()
          })
        }}
      >
        <Field>
          <FieldLabel>New server</FieldLabel>
          <SearchSelect
            required
            value={to}
            onChange={(event) => setTo(event.target.value)}
          >
            <option value="">Choose a server</option>
            {servers.map((server) => (
              <option key={server.id} value={server.id}>
                {server.name}
              </option>
            ))}
          </SearchSelect>
        </Field>
        {to && !plan && !failure && (
          <p role="status" className="text-[13px] text-muted-foreground">
            Looking at both servers…
          </p>
        )}
        {plan && !!plan.problems.length && (
          <div
            role="alert"
            className="rounded-xl border border-status-danger/40 bg-attention/50 px-4 py-3"
          >
            <p className="font-semibold">Solve this first</p>
            <ul className="mt-1.5 list-disc pl-5 text-[13px]">
              {plan.problems.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        )}
        {plan && !plan.problems.length && (
          <div className="rounded-xl border border-border px-4 py-3">
            <p className="font-semibold">
              {plan.pause === 'none'
                ? 'It stays online'
                : 'It is away for a short time'}
            </p>
            <ul className="mt-1.5 list-disc pl-5 text-[13px] text-muted-foreground">
              <li>
                {plan.pause === 'none'
                  ? 'It has no storage, so the new one starts before the old one stops.'
                  : `Kloud copies its storage${plan.size ? ` (${bytes(plan.size)})` : ''} while it runs. Then it stops, so that the last changes can follow. That usually takes less than a minute, and longer when a lot changes.`}
              </li>
              {plan.changes.map((item) => (
                <li key={item}>{item}</li>
              ))}
              <li>
                The copy on {plan.from} is stopped and kept until you delete it.
              </li>
            </ul>
          </div>
        )}
        <ErrorMessage message={failure || error} />
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!!busy || !plan || !!plan.problems.length}
          >
            {busy ? 'Starting…' : `Move ${kind}`}
          </Button>
        </DialogFooter>
      </Form>
    </Modal>
  )
}

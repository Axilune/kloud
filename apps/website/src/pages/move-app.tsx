import { useNavigate } from '@tanstack/react-router'
import { FolderInput } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '../api'
import { ErrorMessage } from '../components'
import { Button } from '../components/ui/controls'
import { DialogFooter } from '../components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '../components/ui/field'
import { Form } from '../components/ui/form'
import { SearchSelect } from '../components/ui/search-select'
import { Row, Section } from '../page'
import { useAction } from '../use-action'
import { appHref, useWorkspace } from '../workspace'
import { Modal } from './database-backups'

interface Plan {
  moved: false
  problems: string[]
  changes: string[]
  running: boolean
  git: {
    connection: string
    repository: string
    can_grant: boolean
    automatic: boolean
  } | null
}
interface Moved {
  moved: true
  project: string
  slug: string
  finished: boolean
}
const destination = (value: string) =>
  value.startsWith('project:')
    ? { project: value.slice(8) }
    : { space: value === 'space:' ? null : value.slice(6) }

/** Gives an app or database another project or space while it keeps running. */
export function MoveApp({
  base,
  name,
  project,
  kind,
  row,
}: {
  base: string
  name: string
  project: string
  kind: 'app' | 'database'
  /** Inside a `RowList`, instead of a section of its own. */
  row?: boolean
}) {
  const [open, setOpen] = useState(false)
  const dialog = open && (
    <MoveDialog
      base={base}
      name={name}
      project={project}
      kind={kind}
      onClose={() => setOpen(false)}
    />
  )
  if (row)
    return (
      <Row
        icon={
          <FolderInput
            className="size-4 shrink-0 self-center text-muted-foreground"
            aria-hidden="true"
          />
        }
        title="Move to another project or space"
        detail="It stays on the same server and keeps running. Its settings, storage and history come along."
      >
        <Button type="button" onClick={() => setOpen(true)}>
          Move
        </Button>
        {dialog}
      </Row>
    )
  return (
    <Section
      title={`Move this ${kind}`}
      description="Put it in another project or space on the same server. It keeps running, and its settings, storage and history come along."
      action={<Button onClick={() => setOpen(true)}>Move</Button>}
    >
      {dialog}
    </Section>
  )
}
function MoveDialog({
  base,
  name,
  project,
  kind,
  onClose,
}: {
  base: string
  name: string
  project: string
  kind: 'app' | 'database'
  onClose: () => void
}) {
  const { list, refresh: refreshApps } = useWorkspace()
  const navigate = useNavigate()
  const [to, setTo] = useState(''),
    [git, setGit] = useState('keep'),
    [plan, setPlan] = useState<Plan>(),
    [failure, setFailure] = useState('')
  const { busy, error, run } = useAction(refreshApps)
  const home = list?.projects.find((item) => item.slug === project)
  const spaces = [
    ...(list?.can_create_project
      ? [{ id: '', name: list.own_name ?? 'Root Space' }]
      : []),
    ...(list?.spaces ?? []),
  ]
  useEffect(() => {
    if (!to) return
    let current = true
    setPlan(undefined)
    setFailure('')
    api<Plan>(`${base}/move`, 'POST', { to: destination(to) })
      .then((result) => current && setPlan(result))
      .catch((reason) => current && setFailure(reason.message))
    return () => {
      current = false
    }
  }, [base, to])
  return (
    <Modal
      title={`Move ${name}`}
      description="Choose where it goes. Nothing changes until you confirm."
      onClose={onClose}
    >
      <Form
        onSubmit={(event) => {
          event.preventDefault()
          void run('move', async () => {
            const result = await api<Moved>(`${base}/move`, 'POST', {
              to: destination(to),
              git: plan?.git?.can_grant ? git : 'stop',
              confirm: true,
            })
            onClose()
            await navigate({
              to: appHref({
                type: kind === 'app' ? 'service' : 'database',
                project: result.project,
                slug: result.slug,
                id: base.split('/').at(-1),
              }),
            })
          })
        }}
      >
        <Field>
          <FieldLabel>New place</FieldLabel>
          <SearchSelect
            required
            value={to}
            onChange={(event) => setTo(event.target.value)}
          >
            <option value="">Choose a project or space</option>
            {spaces.map((space) => (
              <optgroup key={space.id} label={space.name}>
                {!(home?.standalone && (home.space ?? '') === space.id) && (
                  <option value={`space:${space.id}`}>
                    {space.name}, without a project
                  </option>
                )}
                {list?.projects
                  .filter(
                    (item) =>
                      (item.space ?? '') === space.id &&
                      item.slug !== project &&
                      !item.standalone &&
                      item.can_manage,
                  )
                  .map((item) => (
                    <option key={item.slug} value={`project:${item.slug}`}>
                      {item.name}
                    </option>
                  ))}
              </optgroup>
            ))}
          </SearchSelect>
        </Field>
        {to && !plan && !failure && (
          <p role="status" className="text-[13px] text-muted-foreground">
            Checking what this would change…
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
              {plan.running ? 'It keeps running' : 'Nothing has to start again'}
            </p>
            <ul className="mt-1.5 list-disc pl-5 text-[13px] text-muted-foreground">
              {plan.changes.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        )}
        {plan?.git && !plan.problems.length && (
          <Field>
            <FieldLabel>Git connection {plan.git.connection}</FieldLabel>
            {plan.git.can_grant ? (
              <>
                <SearchSelect
                  value={git}
                  onChange={(event) => setGit(event.target.value)}
                >
                  <option value="keep">
                    {plan.git.automatic
                      ? 'Keep it for this app, with automatic deployments'
                      : 'Keep it for this app'}
                  </option>
                  <option value="once">
                    Allow one more deployment with it
                  </option>
                  <option value="stop">Stop using it</option>
                </SearchSelect>
                <FieldDescription>
                  {git === 'stop'
                    ? 'The app keeps running, and needs another connection before its next deployment.'
                    : `Only this app can use it there, and only for ${plan.git.repository}. You can end this under Integrations.`}
                </FieldDescription>
              </>
            ) : (
              <FieldDescription>
                It is not shared with the new place, and only the person who
                made it can allow that. The app keeps running, and needs another
                connection before its next deployment.
              </FieldDescription>
            )}
          </Field>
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
            {busy ? 'Moving…' : `Move ${kind}`}
          </Button>
        </DialogFooter>
      </Form>
    </Modal>
  )
}

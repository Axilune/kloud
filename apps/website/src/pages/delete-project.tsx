import { Link, useNavigate } from '@tanstack/react-router'
import { Ellipsis } from 'lucide-react'
import { createContext, useContext, useState, type ReactNode } from 'react'
import { api } from '../api'
import { bytes, ErrorMessage, useLive } from '../components'
import { Button, Checkbox, Input } from '../components/ui/controls'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu'
import { Field, FieldLabel } from '../components/ui/field'
import { Form } from '../components/ui/form'
import { Facts } from '../page'
import { useAction } from '../use-action'
import { useWorkspace, type ProjectRow } from '../workspace'
import { volumeName } from './usage'

interface Plan {
  apps: { slug: string; name: string }[]
  databases: { id: string; name: string; kind: string; backups: number }[]
  domains: string[]
  /** Containers of apps that were deleted before. */
  leftovers: string[]
  /** Containers that Kloud did not start. They keep running. */
  assigned: string[]
  folders: boolean
  connections: string[]
  volumes: {
    server: string
    server_name: string
    name: string
    app: string
    size: number | null
    stays: string | null
  }[]
  problems: string[]
}
interface Left {
  name: string
  server: string
  reason: string
}
const volumeKey = (item: { server: string; name: string }) =>
  `${item.server} ${item.name}`

const DeletionContext = createContext<(project: ProjectRow) => void>(() => {})
/** Opens the dialog that deletes a project. */
export const useDeleteProject = () => useContext(DeletionContext)
/** Outside of the pages, because those of a deleted project go away. */
export function DeleteProjectProvider({ children }: { children: ReactNode }) {
  const [project, setProject] = useState<ProjectRow>()
  return (
    <DeletionContext value={setProject}>
      {children}
      {project && (
        <DeleteProject
          key={project.slug}
          project={project}
          onClose={() => setProject(undefined)}
        />
      )}
    </DeletionContext>
  )
}

/** What can be done with a whole project, next to its name. */
export function ProjectMenu({ project }: { project: ProjectRow }) {
  const remove = useDeleteProject()
  if (!project.owned) return null
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Actions for the project ${project.name}`}
          >
            <Ellipsis aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44 border-border">
          <DropdownMenuItem asChild>
            <Link
              to="/projects/$projectSlug"
              params={{ projectSlug: project.slug }}
              search={{ tab: 'settings' }}
            >
              Settings
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => remove(project)}
          >
            Delete project
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}

/** Shows what goes along, and deletes it after the name was typed. */
function DeleteProject({
  project,
  onClose,
}: {
  project: ProjectRow
  onClose: () => void
}) {
  const { refresh } = useWorkspace()
  const navigate = useNavigate()
  const [turn, setTurn] = useState(0)
  const { data: plan, error } = useLive<Plan>(
    `/projects/${project.slug}/deletion`,
    turn,
  )
  const [typed, setTyped] = useState('')
  const [chosen, setChosen] = useState<string[]>([])
  const [left, setLeft] = useState<Left[]>()
  const action = useAction()
  const finish = async () => {
    await navigate({ to: '/apps' })
    onClose()
    refresh()
  }
  const close = () => {
    if (action.busy) return
    if (left) void finish()
    else onClose()
  }
  const free = plan?.volumes.filter((item) => !item.stays) ?? []
  const picked = free.filter((item) => chosen.includes(volumeKey(item)))
  const empty =
    !!plan &&
    !plan.apps.length &&
    !plan.databases.length &&
    !plan.leftovers.length &&
    !plan.volumes.length
  const backups =
    plan?.databases.reduce((sum, item) => sum + item.backups, 0) ?? 0
  const names = (list: string[]) => list.join(', ')
  async function remove() {
    const done = await action.run('delete', async () => {
      const result = await api<{ left: Left[] }>(
        `/projects/${project.slug}/delete`,
        'POST',
        {
          apps: plan!.apps.map((item) => item.slug),
          databases: plan!.databases.map((item) => item.id),
          volumes: picked.map(({ server, name }) => ({ server, name })),
        },
      )
      if (result.left.length) setLeft(result.left)
      else await finish()
    })
    if (!done) setTurn((n) => n + 1)
  }
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent>
        {left ? (
          <>
            <DialogTitle>{project.name} is deleted</DialogTitle>
            <DialogDescription>
              These volumes are still on their server:
            </DialogDescription>
            <ul className="m-0 flex list-none flex-col gap-2 p-0 text-[13px]">
              {left.map((item) => (
                <li key={`${item.server} ${item.name}`} className="break-words">
                  {volumeName(item.name)} on {item.server}: {item.reason}
                </li>
              ))}
            </ul>
            <DialogFooter>
              <Button onClick={() => void finish()}>Close</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogTitle className="pr-8 break-words">
              Delete {project.name}?
            </DialogTitle>
            <DialogDescription>
              {empty
                ? 'This project is empty. This cannot be undone.'
                : 'Everything listed here stops and is deleted. This cannot be undone.'}
            </DialogDescription>
            <ErrorMessage message={error} />
            {!plan && !error && (
              <p role="status" className="text-[13px] text-muted-foreground">
                Looking at what is in it…
              </p>
            )}
            {plan && (
              <Form
                onSubmit={(event) => {
                  event.preventDefault()
                  void remove()
                }}
              >
                {!empty && (
                  <Facts
                    items={[
                      !!plan.apps.length && [
                        'Apps',
                        names(plan.apps.map((item) => item.name)),
                      ],
                      !!plan.databases.length && [
                        'Databases',
                        names(
                          plan.databases.map(
                            (item) => `${item.name} (${item.kind})`,
                          ),
                        ),
                      ],
                      !!plan.domains.length && ['Domains', names(plan.domains)],
                      !!plan.leftovers.length && [
                        'Left from deleted apps',
                        names(plan.leftovers),
                      ],
                      !!plan.connections.length && [
                        'Connections',
                        names(plan.connections),
                      ],
                    ]}
                  />
                )}
                {!!plan.volumes.length && (
                  <div
                    role="group"
                    aria-label="Volumes to delete as well"
                    className="flex flex-col gap-2"
                  >
                    <h3 className="text-sm font-semibold">Volumes</h3>
                    <p className="text-[13px] text-muted-foreground">
                      These hold the data and stay on the server. Tick the ones
                      to delete for good. People who manage the server find the
                      others under Storage.
                      {!!plan.databases.length &&
                        ' Kloud cannot open a kept volume as a database again, so download a backup first if you need the data.'}
                    </p>
                    {free.length > 1 && (
                      <Field orientation="horizontal" className="min-h-7">
                        <Checkbox
                          checked={
                            picked.length === free.length
                              ? true
                              : picked.length
                                ? 'indeterminate'
                                : false
                          }
                          onCheckedChange={(on) =>
                            setChosen(on === true ? free.map(volumeKey) : [])
                          }
                        />
                        <FieldLabel>All volumes</FieldLabel>
                      </Field>
                    )}
                    {plan.volumes.map((item) => (
                      <Field
                        key={volumeKey(item)}
                        orientation="horizontal"
                        className="min-h-7"
                      >
                        <Checkbox
                          disabled={!!item.stays}
                          checked={chosen.includes(volumeKey(item))}
                          onCheckedChange={(on) =>
                            setChosen((old) =>
                              on === true
                                ? [...old, volumeKey(item)]
                                : old.filter((id) => id !== volumeKey(item)),
                            )
                          }
                        />
                        <FieldLabel className="min-w-0 flex-col items-start gap-0.5">
                          <span className="break-all">
                            {volumeName(item.name)}
                          </span>
                          <span className="text-[13px] font-normal text-muted-foreground tabular-nums">
                            {[
                              item.app,
                              item.server_name,
                              item.size !== null && bytes(item.size),
                              item.stays,
                            ]
                              .filter(Boolean)
                              .join(', ')}
                          </span>
                        </FieldLabel>
                      </Field>
                    ))}
                  </div>
                )}
                {(!!backups || !!plan.assigned.length || plan.folders) && (
                  <div className="flex flex-col gap-2 text-[13px] text-muted-foreground">
                    {!!backups && (
                      <p>
                        {backups === 1
                          ? 'The file of 1 backup stays where it is, but Kloud no longer lists it or cleans it up.'
                          : `The files of ${backups} backups stay where they are, but Kloud no longer lists them or cleans them up.`}
                      </p>
                    )}
                    {plan.folders && (
                      <p>Folders on the server that apps use stay.</p>
                    )}
                    {!!plan.assigned.length && (
                      <p>
                        Not started by Kloud, so they keep running:{' '}
                        {names(plan.assigned)}.
                      </p>
                    )}
                  </div>
                )}
                {!!plan.problems.length && (
                  <ErrorMessage message={plan.problems.join(' ')} />
                )}
                {!empty && !plan.problems.length && (
                  <Field>
                    <FieldLabel>Type the name of the project</FieldLabel>
                    <Input
                      autoComplete="off"
                      placeholder={project.name}
                      value={typed}
                      onChange={(event) => setTyped(event.target.value)}
                    />
                  </Field>
                )}
                <ErrorMessage message={action.error} />
                <DialogFooter>
                  <Button
                    type="button"
                    disabled={!!action.busy}
                    onClick={close}
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="destructive"
                    disabled={
                      !!action.busy ||
                      !!plan.problems.length ||
                      (!empty && typed.trim() !== project.name.trim())
                    }
                  >
                    {action.busy
                      ? 'Deleting…'
                      : picked.length
                        ? `Delete project and ${picked.length === 1 ? '1 volume' : `${picked.length} volumes`}`
                        : 'Delete project'}
                  </Button>
                </DialogFooter>
              </Form>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

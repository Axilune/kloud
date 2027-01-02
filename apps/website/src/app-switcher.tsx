import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowLeft, Check, ChevronRight, ChevronsUpDown } from 'lucide-react'
import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { StateIcon, type State } from './components/state-mark'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from './components/ui/command'
import { useConfirmation } from './components/ui/confirmation-dialog'
import { Button } from './components/ui/controls'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from './components/ui/popover'
import { matches } from './components/ui/search-select'
import { appHref, useWorkspace, type AppRow } from './workspace'

interface Entry {
  key: string
  name: string
  hint?: string
  icon?: ReactNode
  to: string
  search?: object
  here: boolean
  /** What is in it, which opens in the same place instead of its page. */
  inside?: { label: string; empty: string; groups: Group[] }
}
interface Group {
  name?: string
  entries: Entry[]
}

/** True once something in a form of this page was typed and not saved. Parts
 * that save each change at once have `data-saves-itself`. */
function useTyped(page: string) {
  const typed = useRef(false)
  useEffect(() => {
    typed.current = false
    const change = (event: Event) => {
      const field = event.target as Element
      if (field.closest?.('main form') && !field.closest('[data-saves-itself]'))
        typed.current = true
    }
    const sent = () => {
      typed.current = false
    }
    document.addEventListener('input', change)
    document.addEventListener('submit', sent, true)
    document.addEventListener('reset', sent, true)
    return () => {
      document.removeEventListener('input', change)
      document.removeEventListener('submit', sent, true)
      document.removeEventListener('reset', sent, true)
    }
  }, [page])
  return typed
}

/** A searchable list of links that opens from `children`, a button. */
function Switcher({
  label,
  name,
  groups,
  page,
  children,
}: {
  label: string
  /** Shown in full above the list, as the page may have cut it off. */
  name?: string
  groups: Group[]
  /** Changes when another page opens, which starts with nothing typed. */
  page: string
  children: ReactNode
}) {
  const navigate = useNavigate()
  const { confirm, confirmationDialog } = useConfirmation()
  const [open, setOpen] = useState(false),
    [into, setInto] = useState<string>()
  const typed = useTyped(page)
  // A click on a link already opens it, in the way that the browser was told.
  const elsewhere = useRef(false)
  const all = groups.flatMap((group) => group.entries)
  const parent = all.find((entry) => entry.key === into && entry.inside)
  const inside = parent?.inside
  const go = async (entry: Entry) => {
    if (entry.inside) return setInto(entry.key)
    setOpen(false)
    if (
      typed.current &&
      !(await confirm({
        title: 'Leave without saving?',
        description: `What you changed on this page is lost when you open ${entry.name}.`,
        actionLabel: 'Leave',
      }))
    )
      return
    void navigate({ to: entry.to, search: (entry.search ?? {}) as never })
  }
  return (
    <>
      {confirmationDialog}
      <Popover
        open={open}
        onOpenChange={(next) => {
          if (next) setInto(undefined)
          setOpen(next)
        }}
      >
        <PopoverTrigger asChild>{children}</PopoverTrigger>
        <PopoverContent className="w-80 max-w-[calc(100vw-2rem)] font-normal">
          {parent && (
            <div className="flex items-center gap-1 border-b border-border p-1.5">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Back to all projects"
                title="Back to all projects"
                className="size-7 pointer-coarse:size-9"
                onClick={() => setInto(undefined)}
              >
                <ArrowLeft className="size-4" aria-hidden="true" />
              </Button>
              <p className="min-w-0 text-[13px] leading-normal font-semibold break-words">
                {parent.name}
              </p>
            </div>
          )}
          {name && !parent && (
            <p className="border-b border-border px-3 py-2.5 text-[13px] leading-normal font-semibold break-words">
              {name}
            </p>
          )}
          <Command
            // Another list starts with nothing typed.
            key={parent?.key ?? ''}
            label={inside?.label ?? label}
            filter={matches}
          >
            <CommandInput
              autoFocus
              placeholder={inside?.label ?? label}
              onKeyDown={(event) => {
                if (
                  parent &&
                  event.key === 'Backspace' &&
                  !event.currentTarget.value
                )
                  setInto(undefined)
              }}
            />
            <CommandList>
              <CommandEmpty>Nothing matches that.</CommandEmpty>
              {inside && !inside.groups.some((item) => item.entries.length) && (
                <p className="px-3 py-3 text-[13px] text-muted-foreground">
                  {inside.empty}
                </p>
              )}
              {(inside?.groups ?? groups).map((group) => (
                <CommandGroup key={group.name ?? ''} heading={group.name}>
                  {group.entries.map((entry) => (
                    <CommandItem
                      key={entry.key}
                      asChild
                      className="pointer-coarse:min-h-11"
                      value={entry.key}
                      keywords={[
                        entry.name,
                        group.name ?? '',
                        entry.hint ?? '',
                      ]}
                      onSelect={() => {
                        if (!elsewhere.current) void go(entry)
                        elsewhere.current = false
                      }}
                    >
                      <Link
                        to={entry.to}
                        search={(entry.search ?? {}) as never}
                        aria-current={entry.here ? 'page' : undefined}
                        onClick={(event: MouseEvent) => {
                          elsewhere.current =
                            event.ctrlKey || event.metaKey || event.shiftKey
                          // The rest goes through the question above.
                          if (!elsewhere.current) event.preventDefault()
                        }}
                      >
                        {entry.icon}
                        <span className="min-w-0 truncate" title={entry.name}>
                          {entry.name}
                        </span>
                        <span className="ml-auto flex shrink-0 items-center gap-2 text-[12.5px] text-dim">
                          {entry.hint}
                          {entry.inside && (
                            <ChevronRight
                              className="size-4"
                              aria-hidden="true"
                            />
                          )}
                          {entry.here && (
                            <Check
                              className="size-4 text-foreground"
                              aria-label="Open now"
                            />
                          )}
                        </span>
                      </Link>
                    </CommandItem>
                  ))}
                </CommandGroup>
              ))}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </>
  )
}
/** The name of this page on one line, with arrows that say there is more. */
function NameButton({
  name,
  ...props
}: ComponentProps<typeof Button> & { name: string }) {
  return (
    <Button
      variant="ghost"
      {...props}
      title={name}
      className="-mx-2 h-8 max-w-[calc(100%+1rem)] min-w-0 shrink justify-start gap-1.5 px-2 text-[length:inherit] font-[inherit] text-foreground"
    >
      <span className="min-w-0 truncate">{name}</span>
      <ChevronsUpDown
        className="size-[17px] shrink-0 text-dim"
        aria-hidden="true"
      />
    </Button>
  )
}

const appEntry = (row: AppRow, tab?: string, here = false): Entry => ({
  key: `${row.project}/${row.id ?? row.slug}`,
  name: row.name,
  // What an app is made from does not help to find it.
  hint: row.type === 'database' ? row.kind : undefined,
  icon: <StateIcon state={row.state} />,
  to: appHref(row),
  search: tab ? { tab } : {},
  here,
})

/** The name of an app, which opens a list of the others in its project. */
export function AppSwitcher({
  app,
  title,
  tab,
}: {
  app?: AppRow
  title: string
  /** As in the address. An app without this tab opens on its first one. */
  tab?: string
}) {
  const { apps, projects } = useWorkspace()
  const alone = new Set(
    projects.filter((item) => item.standalone).map((item) => item.slug),
  )
  // Apps without a project are each other's neighbors.
  const near = apps.filter((item) =>
    app && alone.has(app.project)
      ? alone.has(item.project)
      : item.project === app?.project,
  )
  if (!app || near.length < 2) return title
  return (
    <Switcher
      label="Find an app or database"
      name={title}
      groups={[{ entries: near.map((row) => appEntry(row, tab, row === app)) }]}
      page={`${appHref(app)} ${tab}`}
    >
      <NameButton name={title} />
    </Switcher>
  )
}

/** With `tab`, a project first shows its apps, which open on that tab. */
function useProjects(current: string, hop?: { tab?: string }): Group[] {
  const { apps, projects } = useWorkspace()
  return [
    {
      entries: projects
        .filter((item) => !item.standalone)
        .map((item) => {
          const rows = apps.filter((app) => app.project === item.slug)
          const page = {
            key: item.slug,
            name: item.name,
            hint: `${rows.length} ${rows.length === 1 ? 'app' : 'apps'}`,
            to: `/projects/${item.slug}`,
            here: item.slug === current,
          }
          if (!hop) return page
          return {
            ...page,
            inside: {
              label: 'Find an app or database',
              empty: 'Nothing runs in this project yet.',
              groups: [
                { entries: rows.map((row) => appEntry(row, hop.tab)) },
                {
                  entries: [
                    {
                      ...page,
                      key: 'project page',
                      name: 'Open the project page',
                      hint: undefined,
                      here: false,
                    },
                  ],
                },
              ],
            },
          }
        }),
    },
  ]
}
/** Only the arrows, beside a link to the project itself. */
export function ProjectArrows({
  project,
  tab,
}: {
  project: string
  /** The open tab of this app, which the next one keeps. */
  tab?: string
}) {
  const groups = useProjects(project, { tab })
  if (groups[0]!.entries.length < 2) return null
  return (
    <Switcher label="Find a project" groups={groups} page={`${project} ${tab}`}>
      <Button
        variant="ghost"
        size="icon"
        aria-label="Switch to another project"
        title="Switch to another project"
        className="-mx-1 size-7 text-dim pointer-coarse:size-9"
      >
        <ChevronsUpDown className="size-4" aria-hidden="true" />
      </Button>
    </Switcher>
  )
}
/** The name of a project on its own page. */
export function ProjectSwitcher({
  project,
  title,
}: {
  project: string
  title: string
}) {
  const groups = useProjects(project)
  if (groups[0]!.entries.length < 2) return title
  return (
    <Switcher
      name={title}
      label="Find a project"
      groups={groups}
      page={project}
    >
      <NameButton name={title} />
    </Switcher>
  )
}

/** The name of a server, which opens a list of the others. */
export function ServerSwitcher({
  servers,
  current,
  title,
  tab,
}: {
  servers: { id: string; name: string; state: State; hint?: string }[]
  current: string
  title: string
  tab?: string
}) {
  if (servers.length < 2) return title
  return (
    <Switcher
      label="Find a server"
      name={title}
      groups={[
        {
          entries: servers.map((server) => ({
            key: server.id,
            name: server.name,
            hint: server.hint,
            icon: <StateIcon state={server.state} />,
            to: `/servers/${server.id}`,
            search: tab ? { tab } : {},
            here: server.id === current,
          })),
        },
      ]}
      page={`${current} ${tab}`}
    >
      <NameButton name={title} />
    </Switcher>
  )
}

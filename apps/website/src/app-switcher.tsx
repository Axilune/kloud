import { Link, useNavigate } from '@tanstack/react-router'
import { Check, ChevronsUpDown } from 'lucide-react'
import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { StateIcon } from './components/state-mark'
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
}
interface Group {
  name?: string
  entries: Entry[]
}

/** True once something in a form of this page was typed and not saved. */
function useTyped(page: string) {
  const typed = useRef(false)
  useEffect(() => {
    typed.current = false
    const change = (event: Event) => {
      if ((event.target as Element).closest?.('main form')) typed.current = true
    }
    const sent = () => {
      typed.current = false
    }
    document.addEventListener('input', change)
    document.addEventListener('submit', sent, true)
    return () => {
      document.removeEventListener('input', change)
      document.removeEventListener('submit', sent, true)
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
  const [open, setOpen] = useState(false)
  const typed = useTyped(page)
  // A click on a link already opens it, in the way that the browser was told.
  const elsewhere = useRef(false)
  const go = async (entry: Entry) => {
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
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>{children}</PopoverTrigger>
        <PopoverContent className="w-80 max-w-[calc(100vw-2rem)] font-normal">
          {name && (
            <p className="border-b border-border px-3 py-2.5 text-[13px] leading-normal font-semibold break-words">
              {name}
            </p>
          )}
          <Command label={label} filter={matches}>
            <CommandInput autoFocus placeholder={label} />
            <CommandList>
              <CommandEmpty>Nothing matches that.</CommandEmpty>
              {groups.map((group) => (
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
      <ChevronsUpDown className="size-4 shrink-0 text-dim" aria-hidden="true" />
    </Button>
  )
}

/** The name of an app, which opens a list to hop to another one. */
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
  if (!app || apps.length < 2) return title
  const named = new Map(
    projects
      .filter((item) => !item.standalone)
      .map((item) => [item.slug, item.name]),
  )
  const groups: Group[] = []
  // The project of this page comes first.
  for (const row of [
    ...apps.filter((item) => item.project === app.project),
    ...apps.filter((item) => item.project !== app.project),
  ]) {
    const name = named.get(row.project) ?? 'Standalone'
    let group = groups.find((item) => item.name === name)
    if (!group) groups.push((group = { name, entries: [] }))
    group.entries.push({
      key: `${row.project}/${row.id ?? row.slug}`,
      name: row.name,
      hint: row.kind,
      icon: <StateIcon state={row.state} />,
      to: appHref(row),
      search: tab ? { tab } : {},
      here: row === app,
    })
  }
  return (
    <Switcher
      label="Find an app or database"
      name={title}
      groups={groups}
      page={`${appHref(app)} ${tab}`}
    >
      <NameButton name={title} />
    </Switcher>
  )
}

function useProjects(current: string): Group[] {
  const { apps, projects } = useWorkspace()
  return [
    {
      entries: projects
        .filter((item) => !item.standalone)
        .map((item) => {
          const count = apps.filter((app) => app.project === item.slug).length
          return {
            key: item.slug,
            name: item.name,
            hint: `${count} ${count === 1 ? 'app' : 'apps'}`,
            to: `/projects/${item.slug}`,
            here: item.slug === current,
          }
        }),
    },
  ]
}
/** Only the arrows, beside a link to the project itself. */
export function ProjectArrows({ project }: { project: string }) {
  const groups = useProjects(project)
  if (groups[0]!.entries.length < 2) return null
  return (
    <Switcher label="Find a project" groups={groups} page={project}>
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

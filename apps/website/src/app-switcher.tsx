import { Link, useNavigate } from '@tanstack/react-router'
import { ChevronsUpDown } from 'lucide-react'
import { useEffect, useRef, useState, type MouseEvent } from 'react'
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
  const navigate = useNavigate()
  const { confirm, confirmationDialog } = useConfirmation()
  const [open, setOpen] = useState(false)
  // A click on a link already opens it, in the way that the browser was told.
  const clicked = useRef(false)
  const changed = useRef(false)
  useEffect(() => {
    changed.current = false
    const typed = (event: Event) => {
      if ((event.target as Element).closest?.('main form'))
        changed.current = true
    }
    const sent = () => {
      changed.current = false
    }
    document.addEventListener('input', typed)
    document.addEventListener('submit', sent, true)
    return () => {
      document.removeEventListener('input', typed)
      document.removeEventListener('submit', sent, true)
    }
  }, [app?.id, app?.slug, tab])
  if (!app || apps.length < 2) return title

  const names = new Map(
    projects.map((item) => [item.slug, item.standalone ? null : item.name]),
  )
  const groups = [...new Set([app.project, ...apps.map((row) => row.project)])]
    .map((slug) => ({
      name: names.get(slug) ?? null,
      apps: apps.filter((row) => row.project === slug),
    }))
    // Apps without a project belong together, each has a hidden one.
    .reduce<{ name: string | null; apps: AppRow[] }[]>((all, group) => {
      const same = all.find((item) => item.name === null && !group.name)
      if (same) same.apps.push(...group.apps)
      else all.push(group)
      return all
    }, [])
  const go = async (row: AppRow) => {
    setOpen(false)
    if (
      changed.current &&
      !(await confirm({
        title: 'Leave without saving?',
        description: `What you changed on this page is lost when you open ${row.name}.`,
        actionLabel: 'Leave',
      }))
    )
      return
    void navigate({ to: appHref(row), search: { tab } as never })
  }
  return (
    <>
      {confirmationDialog}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            title="Switch to another app"
            className="-mx-2 h-auto min-h-8 max-w-[calc(100%+1rem)] gap-1.5 px-2 py-0.5 text-left text-[length:inherit] font-[inherit] whitespace-normal text-foreground"
          >
            <span className="min-w-0 break-words">{title}</span>
            <ChevronsUpDown className="text-dim" aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-80 font-normal">
          <Command label="Find an app or database" filter={matches}>
            <CommandInput autoFocus placeholder="Find an app or database" />
            <CommandList>
              <CommandEmpty>Nothing matches that.</CommandEmpty>
              {groups.map((group) => (
                <CommandGroup
                  key={group.apps[0]!.project}
                  heading={group.name ?? 'Standalone'}
                >
                  {group.apps.map((row) => {
                    const here = row === app
                    return (
                      <CommandItem
                        key={appHref(row)}
                        asChild
                        value={`${row.project}/${row.id ?? row.slug}`}
                        keywords={[row.name, group.name ?? '', row.kind]}
                        onSelect={() => {
                          if (!clicked.current) void go(row)
                          clicked.current = false
                        }}
                      >
                        <Link
                          to={appHref(row)}
                          search={{ tab } as never}
                          aria-current={here ? 'page' : undefined}
                          onClick={(event: MouseEvent) => {
                            clicked.current =
                              event.ctrlKey || event.metaKey || event.shiftKey
                            // Everything else goes through the question above.
                            if (!clicked.current) event.preventDefault()
                          }}
                        >
                          <StateIcon state={row.state} />
                          <span className="min-w-0 truncate">{row.name}</span>
                          <span className="ml-auto shrink-0 text-[12.5px] text-dim">
                            {here ? 'Open' : row.kind}
                          </span>
                        </Link>
                      </CommandItem>
                    )
                  })}
                </CommandGroup>
              ))}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </>
  )
}

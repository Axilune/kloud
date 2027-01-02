import { useNavigate } from '@tanstack/react-router'
import {
  Database,
  FileText,
  Folder,
  Globe,
  Layers,
  Lock,
  Play,
  Plus,
  RotateCw,
  Rocket,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Square,
} from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { hasServer } from './api'
import { StateIcon } from './components/state-mark'
import { ErrorMessage } from './components'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from './components/ui/command'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from './components/ui/dialog'
import { canManageKloud, navigation } from './shell'
import {
  appHref,
  deployApp,
  operateApp,
  ownSpace,
  useWorkspace,
} from './workspace'

/** Every word has to be there. A looser match shows half of the list. */
const contains = (value: string, search: string) => {
  const text = value.toLowerCase()
  return search
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word))
    ? 1
    : 0
}

/** Finds apps, addresses and pages, and runs the everyday actions. */
export function CommandMenu({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { user, space, spaces, choose, projects, list, refresh } =
    useWorkspace()
  const navigate = useNavigate()
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [search, setSearch] = useState('')
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (
        event.key.toLowerCase() !== 'k' ||
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        event.shiftKey ||
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat
      )
        return
      event.preventDefault()
      onOpenChange(!open)
    }
    document.addEventListener('keydown', shortcut)
    return () => document.removeEventListener('keydown', shortcut)
  })
  useEffect(() => {
    setError('')
    setSearch('')
  }, [open])
  const go = (to: string, tab?: string) => {
    onOpenChange(false)
    void navigate({ to, search: (tab ? { tab } : {}) as never })
  }
  async function run(action: () => Promise<unknown>, to: string) {
    setBusy(true)
    setError('')
    try {
      await action()
      refresh()
      go(to)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work')
    } finally {
      setBusy(false)
    }
  }
  const item = (
    value: string,
    label: ReactNode,
    hint: string,
    icon: ReactNode,
    onSelect: () => void,
  ) => (
    <CommandItem
      key={value}
      value={value}
      disabled={busy}
      onSelect={onSelect}
      className="[&_.lucide]:size-4 [&_.lucide]:shrink-0 [&_.lucide]:text-muted-foreground"
    >
      {icon}
      <span className="min-w-0 truncate">{label}</span>
      <span className="ml-auto shrink-0 text-[12.5px] text-dim">{hint}</span>
    </CommandItem>
  )
  const projectName = (slug: string) => {
    const project = list?.projects.find((row) => row.slug === slug)
    return project && !project.standalone ? project.name : ''
  }
  const apps = list?.apps ?? []
  // Every app has several actions, which would bury the pages below them.
  const typed = !!search.trim()
  const acting = typed ? apps : []
  const inProject = (slug: string) => {
    const count = apps.filter((app) => app.project === slug).length
    return `${count} ${count === 1 ? 'app' : 'apps'}`
  }
  const inSpace = (id: string) => {
    if (id === ownSpace) return ''
    const slugs = new Set(
      list?.projects
        .filter((project) => project.space === id)
        .map((project) => project.slug),
    )
    const count = apps.filter((app) => slugs.has(app.project)).length
    return count ? `${count} ${count === 1 ? 'app' : 'apps'}` : 'No apps yet'
  }
  const pages = [
    ...navigation(user, space, projects).flatMap((group) => group.items),
    ...(canManageKloud(user)
      ? [{ label: 'Manage Kloud', to: '/manage', icon: ShieldCheck }]
      : []),
    { label: 'Account and security', to: '/account/security', icon: Lock },
  ]
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="top-[min(12vh,110px)] max-w-[560px] translate-y-0 gap-0 overflow-hidden rounded-xl border-input bg-card p-0"
        closeLabel="Close search"
      >
        <DialogTitle className="sr-only">Search or run</DialogTitle>
        <DialogDescription className="sr-only">
          Type the name of an app, address or page, or an action such as
          restart. Use the arrow keys and Enter.
        </DialogDescription>
        <Command label="Search or run" filter={contains}>
          <CommandInput
            className="h-12 pr-10 pointer-coarse:h-12"
            autoFocus
            value={search}
            onValueChange={setSearch}
            placeholder="Search apps and pages, or type deploy"
            aria-label="Search or run"
          />
          <ErrorMessage message={error} />
          <CommandList className="max-h-[min(400px,60dvh)] overflow-y-auto p-[5px]">
            <CommandEmpty>Nothing matches that.</CommandEmpty>
            <CommandGroup heading="Apps">
              {apps.map((app) =>
                item(
                  `app ${app.name} ${app.project} ${app.slug} ${app.type}`,
                  app.name,
                  projectName(app.project),
                  <StateIcon state={app.state} />,
                  () => go(appHref(app)),
                ),
              )}
            </CommandGroup>
            <CommandGroup heading="Actions">
              {(list?.can_create_project ||
                space !== ownSpace ||
                projects.some((project) => project.can_create)) &&
                item(
                  'new app database create add',
                  'Put something online',
                  'New',
                  <Plus aria-hidden="true" />,
                  () => go('/apps/new'),
                )}
              {acting
                .filter((app) => app.can_deploy)
                .map((app) =>
                  item(
                    `deploy ${app.name} ${app.project}/${app.slug}`,
                    `Deploy ${app.name}`,
                    projectName(app.project),
                    <Rocket aria-hidden="true" />,
                    () =>
                      void run(
                        () => deployApp(app.project, app.slug),
                        appHref(app),
                      ),
                  ),
                )}
              {acting
                .filter(
                  (app) => app.state === 'running' && app.type !== 'database',
                )
                .flatMap((app) =>
                  (['restart', 'stop'] as const).map((action) =>
                    item(
                      `${action} ${app.name} ${app.project}/${app.slug}`,
                      `${action === 'stop' ? 'Stop' : 'Restart'} ${app.name}`,
                      projectName(app.project),
                      action === 'stop' ? (
                        <Square aria-hidden="true" />
                      ) : (
                        <RotateCw aria-hidden="true" />
                      ),
                      () =>
                        void run(
                          () => operateApp(app.project, app, action),
                          appHref(app),
                        ),
                    ),
                  ),
                )}
              {acting
                .filter((app) => app.state === 'stopped')
                .map((app) =>
                  item(
                    `start ${app.name} ${app.project}/${app.slug}`,
                    `Start ${app.name}`,
                    projectName(app.project),
                    <Play aria-hidden="true" />,
                    () =>
                      void run(
                        () => operateApp(app.project, app, 'start'),
                        appHref(app),
                      ),
                  ),
                )}
              {acting
                .filter((app) => app.type === 'service' && app.can_deploy)
                .map((app) =>
                  item(
                    `change variables of ${app.name} ${app.project}/${app.slug}`,
                    `Change variables of ${app.name}`,
                    projectName(app.project),
                    <SlidersHorizontal aria-hidden="true" />,
                    () => go(appHref(app), 'variables'),
                  ),
                )}
              {acting.map((app) =>
                item(
                  `read the log of ${app.name} ${app.project}/${app.slug} ${app.type}`,
                  `Read the log of ${app.name}`,
                  projectName(app.project),
                  <FileText aria-hidden="true" />,
                  () => go(appHref(app), 'logs'),
                ),
              )}
              {acting
                .filter((app) => app.type === 'database')
                .map((app) =>
                  item(
                    `back up backups of ${app.name} ${app.project}/${app.slug}`,
                    `Back up ${app.name}`,
                    projectName(app.project),
                    <Database aria-hidden="true" />,
                    () => go(appHref(app), 'backups'),
                  ),
                )}
              {space === ownSpace &&
                hasServer(user, 'connectors.manage') &&
                item(
                  'connect add a server',
                  'Connect a server',
                  '',
                  <Server aria-hidden="true" />,
                  () => go('/servers/add'),
                )}
            </CommandGroup>
            <CommandGroup heading="Addresses">
              {apps.flatMap((app) =>
                app.addresses
                  .filter((address) => address.url)
                  .map((address) =>
                    item(
                      `address ${address.label} ${app.project}/${app.slug}`,
                      address.label,
                      app.name,
                      <Globe aria-hidden="true" />,
                      () => {
                        onOpenChange(false)
                        window.open(address.url!, '_blank', 'noopener')
                      },
                    ),
                  ),
              )}
            </CommandGroup>
            <CommandGroup heading="Pages">
              {pages.map((page) =>
                item(
                  `page ${page.label}`,
                  page.label,
                  '',
                  <page.icon aria-hidden="true" />,
                  () => go(page.to),
                ),
              )}
            </CommandGroup>
            <CommandGroup heading="Projects">
              {projects
                .filter((project) => !project.standalone)
                .map((project) =>
                  item(
                    `project ${project.name} ${project.slug}`,
                    project.name,
                    inProject(project.slug),
                    <Folder aria-hidden="true" />,
                    () => go(`/projects/${project.slug}`),
                  ),
                )}
            </CommandGroup>
            {spaces.length > 1 && (
              <CommandGroup heading="Spaces">
                {spaces.map((row) =>
                  item(
                    `space ${row.name} ${row.id}`,
                    row.name,
                    row.id === space ? 'Open now' : inSpace(row.id),
                    <Layers aria-hidden="true" />,
                    () => {
                      choose(row.id)
                      go('/')
                    },
                  ),
                )}
              </CommandGroup>
            )}
          </CommandList>
          <div
            aria-hidden="true"
            className="flex flex-wrap gap-x-4 gap-y-1.5 border-t border-border px-3.5 py-[9px] text-[12.5px] text-dim pointer-coarse:hidden"
          >
            <span>Arrow keys to choose</span>
            <span>Enter to open</span>
            <span>Esc to close</span>
          </div>
        </Command>
      </DialogContent>
    </Dialog>
  )
}

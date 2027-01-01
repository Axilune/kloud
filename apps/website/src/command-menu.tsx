import { useNavigate } from '@tanstack/react-router'
import { Globe, Play, Plus, RotateCw, Rocket, Square } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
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

/** Finds apps, addresses and pages, and runs the everyday actions. */
export function CommandMenu({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { user, space, projects, list, refresh } = useWorkspace()
  const navigate = useNavigate()
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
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
  useEffect(() => setError(''), [open])
  const go = (to: string) => {
    onOpenChange(false)
    void navigate({ to })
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
    <CommandItem key={value} value={value} disabled={busy} onSelect={onSelect}>
      {icon}
      <span className="min-w-0 truncate">{label}</span>
      <span className="ml-auto shrink-0 text-[12.5px] text-dim">{hint}</span>
    </CommandItem>
  )
  const projectName = (slug: string) => {
    const project = list?.projects.find((row) => row.slug === slug)
    return project && !project.standalone ? project.name : 'Standalone'
  }
  const apps = list?.apps ?? []
  const pages = [
    ...navigation(user, space, projects).flatMap((group) => group.items),
    ...(canManageKloud(user) ? [{ label: 'Manage Kloud', to: '/manage' }] : []),
    { label: 'Account and security', to: '/account/security' },
  ]
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="top-[12vh] translate-y-0 gap-0 overflow-hidden p-0"
        closeLabel="Close search"
      >
        <DialogTitle className="sr-only">Search or run</DialogTitle>
        <DialogDescription className="sr-only">
          Type the name of an app, address or page, or an action such as
          restart. Use the arrow keys and Enter.
        </DialogDescription>
        <Command label="Search or run">
          <CommandInput
            className="pr-10"
            autoFocus
            placeholder="Search apps and pages, or type deploy"
            aria-label="Search or run"
          />
          <ErrorMessage message={error} />
          <CommandList>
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
              {apps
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
              {apps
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
              {apps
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
                item(`page ${page.label}`, page.label, '', null, () =>
                  go(page.to),
                ),
              )}
              {projects
                .filter((project) => !project.standalone)
                .map((project) =>
                  item(
                    `project ${project.name} ${project.slug}`,
                    project.name,
                    'Project',
                    null,
                    () => go(`/projects/${project.slug}`),
                  ),
                )}
            </CommandGroup>
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  )
}

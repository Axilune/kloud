import { Link, useLocation, useNavigate } from '@tanstack/react-router'
import {
  ChartLine,
  ArrowRightToLine,
  ChevronsUpDown,
  Database,
  Ellipsis,
  Globe,
  HardDrive,
  House,
  LayoutGrid,
  Menu,
  Network,
  Plug,
  Plus,
  RefreshCw,
  Rocket,
  Search,
  Server,
  SlidersHorizontal,
  Users,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { api, canBrowseConnectors, hasServer, type User } from './api'
import { CommandMenu } from './command-menu'
import { ErrorMessage, useLive } from './components'
import { StateIcon } from './components/state-mark'
import { Button } from './components/ui/controls'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from './components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './components/ui/dropdown-menu'
import {
  Tooltip,
  TooltipContent,
  TooltipPortal,
  TooltipProvider,
  TooltipTrigger,
} from './components/ui/tooltip'
import {
  DeployIndicator,
  deploySummary,
  useDeploying,
} from './deploy-indicator'
import type { DeploymentNow } from './deployments'
import { attentionOf, ownSpace, useWorkspace } from './workspace'
import { Logo } from './components/logo'
import { useKloudVersion } from './kloud-version'
import { cn } from '@/lib/utils'

export interface NavItem {
  label: string
  to: string
  icon: LucideIcon
  /** Other addresses that belong to this page. */
  also?: RegExp
}
/** Only pages that this person can use, in the space that is open. */
export function navigation(
  user: User,
  space: string,
  projects: { can_manage: boolean }[],
) {
  const own = space === ownSpace
  const manager = projects.some((project) => project.can_manage)
  const servers = own && hasServer(user, 'connectors.manage')
  // Somebody who manages some servers has no space of Kloud itself.
  const some = !!user.servers?.length
  const item = (
    label: string,
    to: string,
    icon: LucideIcon,
    show: unknown = true,
    also?: RegExp,
  ): NavItem[] => (show ? [{ label, to, icon, also }] : [])
  return [
    {
      title: '',
      items: [
        ...item('Home', '/', House),
        ...item('Apps', '/apps', LayoutGrid, true, /^\/projects\//),
        ...item('Deployments', '/deployments', Rocket),
      ],
    },
    {
      title: 'Network',
      items: [
        ...item(
          'Domains',
          '/domains',
          Globe,
          projects.length || (own && hasServer(user, 'dns.manage')),
        ),
        ...item('Public access', '/public-access', ArrowRightToLine, servers),
        ...item('Private network', '/private-network', Network, servers),
      ],
    },
    {
      title: 'Infrastructure',
      items: [
        ...item(
          'Servers',
          '/servers',
          Server,
          some || (own && canBrowseConnectors(user)),
          /^\/connectors\//,
        ),
        ...item(
          'Storage',
          '/storage',
          HardDrive,
          projects.length ||
            some ||
            (own && hasServer(user, 'inventory.manage')),
        ),
        ...item(
          'Metrics',
          '/metrics',
          ChartLine,
          projects.length || some || (own && canBrowseConnectors(user)),
        ),
        ...item(
          'Backups',
          '/backups',
          Database,
          projects.length || (own && user.admin),
        ),
      ],
    },
    {
      title: 'Space',
      items: [
        ...item(
          'People',
          '/people',
          Users,
          !own || manager || hasServer(user, 'projects.manage'),
        ),
        ...item(
          'Integrations',
          '/integrations',
          Plug,
          manager ||
            (own &&
              (hasServer(user, 'git.create') || hasServer(user, 'dns.manage'))),
        ),
        ...item('Settings', '/settings', SlidersHorizontal),
      ],
    },
  ].filter((group) => group.items.length)
}
export const canManageKloud = (user: User) =>
  hasServer(user, 'users.manage') ||
  hasServer(user, 'projects.manage') ||
  hasServer(user, 'connectors.manage')

function initial(name: string) {
  return (name.trim()[0] ?? 'K').toUpperCase()
}

/** Shows the whole name, as a round button only has room for a letter. */
function RailTip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <TooltipProvider delayDuration={100}>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipPortal>
          <TooltipContent side="right" sideOffset={10} className="font-medium">
            {label}
          </TooltipContent>
        </TooltipPortal>
      </Tooltip>
    </TooltipProvider>
  )
}

export function Shell({ children }: { children: ReactNode }) {
  const workspace = useWorkspace()
  const { user, space, spaces, spaceName, choose, projects } = workspace
  const navigate = useNavigate()
  const version = useKloudVersion()
  const pathname = useLocation({ select: (location) => location.pathname })
  const [more, setMore] = useState(false),
    [search, setSearch] = useState(false),
    [error, setError] = useState('')
  const { data: now } = useLive<DeploymentNow[]>(
    user.organization_member !== false ? '/deployments/now' : null,
  )
  const deploying = useDeploying(now)
  const deployState = deploySummary(deploying)?.state
  useEffect(() => {
    setMore(false)
    setSearch(false)
  }, [pathname])
  const groups = navigation(user, space, projects)
  const waiting = attentionOf(workspace, space).length
  const active = (item: NavItem) =>
    item.to === '/'
      ? pathname === '/'
      : pathname === item.to ||
        pathname.startsWith(`${item.to}/`) ||
        !!item.also?.test(pathname)
  const open = (id: string) => {
    choose(id)
    void navigate({ to: '/' })
  }
  const newSpace = hasServer(user, 'projects.manage')

  const links = groups.map((group) => (
    <div key={group.title} className="flex flex-col">
      {group.title && (
        <p className="px-2.5 pt-[15px] pb-[5px] text-[12.5px] text-dim">
          {group.title}
        </p>
      )}
      {group.items.map((item) => (
        <Link
          key={item.to}
          to={item.to}
          aria-current={active(item) ? 'page' : undefined}
          className={cn(
            'flex h-[34px] shrink-0 items-center gap-2.5 rounded-md px-2.5 text-sm pointer-coarse:h-11',
            active(item)
              ? 'bg-accent font-semibold text-foreground'
              : 'text-muted-foreground hover:bg-hover hover:text-foreground',
          )}
        >
          <item.icon className="size-4 shrink-0" aria-hidden="true" />
          {item.label}
          {item.to === '/' && !!waiting && (
            <span
              aria-label={`${waiting} ${waiting === 1 ? 'thing needs' : 'things need'} you`}
              className="ml-auto min-w-5 rounded-full bg-attention px-1.5 text-center text-xs leading-5 font-semibold text-status-danger"
            >
              {waiting}
            </span>
          )}
        </Link>
      ))}
    </div>
  ))
  const switcher = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          aria-label={`Space: ${spaceName}. Switch space`}
          className="h-auto w-full justify-start gap-2.5 px-2.5 py-[5px] text-left leading-snug text-foreground"
        >
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-[15px] font-semibold">
              {spaceName}
            </span>
            <span className="text-[12.5px] font-normal text-dim">Space</span>
          </span>
          <ChevronsUpDown className="ml-auto text-dim" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        {spaces.map((item) => (
          <DropdownMenuItem key={item.id} onSelect={() => open(item.id)}>
            <span className="truncate">{item.name}</span>
            {item.id === space && (
              <span className="ml-auto text-[12.5px] text-dim">Open</span>
            )}
          </DropdownMenuItem>
        ))}
        {newSpace && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
              <Link to="/people/new-space">
                <Plus aria-hidden="true" />
                New space for a friend
              </Link>
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
  const account = (
    <div className="mt-auto flex flex-col gap-2 pt-3.5">
      <DeployIndicator rows={deploying} />
      {version.outdated && (
        <Button variant="outline" onClick={() => location.reload()}>
          <RefreshCw aria-hidden="true" />
          Load the new version
        </Button>
      )}
      <ErrorMessage message={error} />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            className="w-full justify-start gap-2.5 px-2.5"
            aria-label={`Account: ${user.name}`}
          >
            <span className="flex size-[26px] shrink-0 items-center justify-center rounded-full bg-accent text-[12.5px] font-semibold text-foreground">
              {initial(user.name)}
            </span>
            <span className="truncate">{user.name}</span>
            <Ellipsis className="ml-auto" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" className="w-52">
          <DropdownMenuItem asChild>
            <Link to="/account/security">Account and security</Link>
          </DropdownMenuItem>
          {canManageKloud(user) && (
            <DropdownMenuItem asChild>
              <Link to="/manage">Manage Kloud</Link>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem asChild>
            {version.now?.update ? (
              <Link to="/manage" search={{ tab: 'updates' }}>
                Update to {version.now.update}
                <span className="ml-auto text-[12.5px] text-dim tabular-nums">
                  {version.now.version}
                </span>
              </Link>
            ) : (
              <Link to="/about">
                About Kloud
                <span className="ml-auto text-[12.5px] text-dim tabular-nums">
                  {version.now?.version}
                </span>
              </Link>
            )}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => {
              void api('/auth/logout', 'POST')
                .then(() => location.assign('/login'))
                .catch((e) => setError(e.message))
            }}
          >
            Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
  return (
    <div className="flex min-h-dvh bg-background text-sm text-foreground">
      <Button
        asChild
        variant="outline"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[100] focus:bg-card"
      >
        <a href="#workspace-content">Skip to content</a>
      </Button>
      {spaces.length > 1 && (
        <nav
          aria-label="Spaces"
          className="sticky top-0 hidden h-dvh w-[60px] shrink-0 flex-col items-center gap-2.5 overflow-y-auto bg-rail py-3.5 desk:flex"
        >
          {spaces.map((item) => {
            const problems = attentionOf(workspace, item.id).length
            return (
              <RailTip key={item.id} label={item.name}>
                <Button
                  variant="ghost"
                  aria-label={
                    problems
                      ? `${item.name}, ${problems} need attention`
                      : item.name
                  }
                  aria-current={item.id === space ? 'true' : undefined}
                  onClick={() => open(item.id)}
                  className={cn(
                    'relative size-10 overflow-visible p-0 text-[15px] font-semibold transition-[border-radius,background-color] duration-150',
                    item.id === space
                      ? 'rounded-xl bg-primary text-primary-foreground before:absolute before:top-2 before:-left-2.5 before:h-6 before:w-1 before:rounded-r-sm before:bg-foreground hover:bg-primary hover:text-primary-foreground'
                      : 'rounded-[20px] bg-accent text-foreground hover:rounded-xl hover:bg-control',
                  )}
                >
                  {initial(item.name)}
                  {!!problems && (
                    <span className="absolute -top-0.5 -right-0.5 size-3 rounded-full border-2 border-rail bg-status-danger" />
                  )}
                </Button>
              </RailTip>
            )
          })}
          {newSpace && (
            <RailTip label="New space">
              <Button
                asChild
                variant="ghost"
                className="size-10 rounded-full border-dashed p-0 [border-color:var(--color-dashed)]"
              >
                <Link to="/people/new-space" aria-label="New space">
                  <Plus aria-hidden="true" />
                </Link>
              </Button>
            </RailTip>
          )}
        </nav>
      )}
      <nav
        aria-label="Main navigation"
        className="sticky top-0 hidden h-dvh w-[232px] shrink-0 flex-col overflow-y-auto border-r border-border bg-sidebar p-3 desk:flex"
      >
        <Logo variant="compact" className="mb-2 ml-1.5 self-start" />
        {switcher}
        <Button
          variant="outline"
          aria-keyshortcuts="Meta+K Control+K"
          className="mt-[9px] mb-2 min-h-[34px] w-full justify-start gap-2 border-border bg-background px-2.5 text-[13px] font-normal text-dim"
          onClick={() => setSearch(true)}
        >
          <Search aria-hidden="true" />
          Search or run
          <span className="ml-auto text-[12.5px]">Ctrl K</span>
        </Button>
        {links}
        {account}
      </nav>
      <main
        id="workspace-content"
        tabIndex={-1}
        className="flex min-w-0 flex-1 flex-col pb-16 outline-none desk:pb-0"
      >
        {children}
      </main>
      <nav
        aria-label="Main navigation, phone"
        className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-4 border-t border-border bg-sidebar pb-[env(safe-area-inset-bottom)] desk:hidden"
      >
        {groups[0]!.items.map((item) => (
          <Link
            key={item.to}
            to={item.to}
            aria-current={active(item) ? 'page' : undefined}
            className={cn(
              'relative flex h-14 flex-col items-center justify-center gap-1 text-[12.5px]',
              active(item)
                ? 'font-semibold text-foreground'
                : 'text-muted-foreground',
            )}
          >
            {item.to === '/deployments' && deployState ? (
              <span
                role="status"
                className={cn(
                  'flex flex-col items-center gap-1',
                  deployState === 'deploying' && 'text-status-warning',
                  deployState === 'failed' && 'text-status-danger',
                )}
              >
                <span className="flex size-[18px] items-center justify-center">
                  <StateIcon state={deployState} className="size-3.5" />
                </span>
                {deployState === 'deploying'
                  ? 'Deploying'
                  : deployState === 'failed'
                    ? 'Failed'
                    : 'Deployed'}
              </span>
            ) : (
              <>
                <item.icon className="size-[18px]" aria-hidden="true" />
                {item.label}
              </>
            )}
            {item.to === '/' && !!waiting && (
              <span
                aria-hidden="true"
                className="absolute top-2 left-[calc(50%+8px)] size-2 rounded-full bg-status-danger"
              />
            )}
          </Link>
        ))}
        <Button
          variant="ghost"
          className="h-14 flex-col gap-1 rounded-none text-[12.5px] font-normal"
          onClick={() => setMore(true)}
        >
          <Menu className="size-[18px]" aria-hidden="true" />
          More
        </Button>
      </nav>
      <Dialog open={more} onOpenChange={setMore}>
        <DialogContent
          closeLabel="Close menu"
          className="top-auto bottom-0 left-0 flex max-h-[85dvh] w-full max-w-none translate-x-0 translate-y-0 flex-col gap-1 overflow-y-auto rounded-b-none p-4 pt-12"
        >
          <DialogTitle className="sr-only">Menu</DialogTitle>
          <DialogDescription className="sr-only">
            Choose a space, a page or your account.
          </DialogDescription>
          {switcher}
          <Button
            variant="outline"
            className="my-2 justify-start text-dim"
            onClick={() => {
              setMore(false)
              setSearch(true)
            }}
          >
            <Search aria-hidden="true" />
            Search or run
          </Button>
          {links}
          {account}
        </DialogContent>
      </Dialog>
      <CommandMenu open={search} onOpenChange={setSearch} />
    </div>
  )
}

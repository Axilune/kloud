import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { ErrorMessage, useLive } from './components'
import { StateIcon } from './components/state-mark'
import { Button } from './components/ui/controls'
import { appHref, useWorkspace } from './workspace'
import { shownSteps, type RunStep } from './deploy-progress'
import { cn } from '@/lib/utils'

export interface Tab {
  id: string
  label: string
  count?: number
}
/** Chooses a tab from the address, so that it can be linked and reloaded. */
export function activeTab(tabs: Tab[], wanted: string | undefined) {
  return tabs.find((tab) => tab.id === wanted)?.id ?? tabs[0]!.id
}

/** What is being deployed right now, on every page. */
function DeployChip() {
  const { apps } = useWorkspace()
  const busy = apps.filter((app) => app.state === 'deploying')
  const first = busy[0]
  const { data } = useLive<{ runs: { status: string; steps?: RunStep[] }[] }>(
    busy.length === 1 && first!.type === 'service'
      ? `/projects/${first!.project}/services/${first!.slug}/configuration`
      : null,
  )
  if (!first) return null
  const steps = shownSteps(
    data?.runs.find((run) => run.status === 'running')?.steps,
  )
  const at = steps.findIndex((step) => step.state === 'active')
  const detail =
    busy.length > 1 ? '' : at >= 0 ? `${at + 1} of ${steps.length}` : 'Waiting'
  return (
    <Button asChild variant="outline" className="bg-card">
      <Link to={busy.length > 1 ? '/activity' : appHref(first)}>
        <StateIcon state="deploying" />
        <span className="text-status-info">
          {busy.length > 1 ? `${busy.length} deploying` : first.name}
        </span>
        {detail && <span className="text-dim">{detail}</span>}
      </Link>
    </Button>
  )
}

export function Page({
  title,
  crumbs = [],
  status,
  switcher,
  actions,
  tabs,
  tab,
  error = '',
  children,
}: {
  title: string
  /** `beside` is a button next to the link, such as a list of others. */
  crumbs?: { label: string; to: string; beside?: ReactNode }[]
  status?: ReactNode
  /** Opens something else of the same kind. It shows the title itself. */
  switcher?: ReactNode
  actions?: ReactNode
  tabs?: Tab[]
  tab?: string
  error?: string
  children: ReactNode
}) {
  return (
    <>
      <header className="border-b border-border px-4 pt-3 desk:px-8">
        <div className="mx-auto w-full max-w-(--content-width)">
          <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-2">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
              {!!crumbs.length && (
                <nav
                  aria-label="Breadcrumb"
                  className="flex flex-wrap items-center gap-2 text-sm text-dim"
                >
                  {crumbs.map((crumb) => (
                    <span key={crumb.to} className="flex items-center gap-2">
                      <Link
                        to={crumb.to}
                        className="text-muted-foreground hover:text-foreground"
                      >
                        {crumb.label}
                      </Link>
                      {crumb.beside}
                      <span aria-hidden="true">/</span>
                    </span>
                  ))}
                </nav>
              )}
              <h1 className={switcher ? 'max-w-full min-w-0' : 'break-words'}>
                {switcher ?? title}
              </h1>
              {status}
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <DeployChip />
              {actions}
            </div>
          </div>
          {tabs && tabs.length > 1 ? (
            <nav
              aria-label={`${title} sections`}
              className="-mb-px flex [scrollbar-width:none] gap-5 overflow-x-auto pt-1.5"
            >
              {tabs.map((item) => (
                <Link
                  key={item.id}
                  to="."
                  search={
                    ((old: object) => ({
                      ...old,
                      tab: item.id === tabs[0]!.id ? undefined : item.id,
                    })) as never
                  }
                  aria-current={item.id === tab ? 'page' : undefined}
                  className={cn(
                    'flex h-10 shrink-0 items-center gap-1.5 border-b-2 text-sm whitespace-nowrap -outline-offset-2 pointer-coarse:h-11',
                    item.id === tab
                      ? 'border-primary font-semibold text-foreground'
                      : 'border-transparent text-muted-foreground hover:text-foreground',
                  )}
                >
                  {item.label}
                  {!!item.count && (
                    <span className="text-dim">{item.count}</span>
                  )}
                </Link>
              ))}
            </nav>
          ) : (
            <div className="h-3" />
          )}
        </div>
      </header>
      <div className="px-4 pt-6 pb-10 desk:px-8">
        <div className="mx-auto flex w-full max-w-(--content-width) min-w-0 flex-col gap-6">
          <ErrorMessage message={error} />
          {children}
        </div>
      </div>
    </>
  )
}

export function Section({
  title,
  description,
  action,
  beside,
  children,
  className,
}: {
  title?: string
  description?: ReactNode
  action?: ReactNode
  /** A switch for the whole section, right next to its title. */
  beside?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section className={cn('flex min-w-0 flex-col gap-3', className)}>
      {(title || action) && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="min-w-0">
            {title && (
              <div className="flex items-center gap-3">
                <h2>{title}</h2>
                {beside}
              </div>
            )}
            {description && (
              <p className="mt-1 max-w-[72ch] text-[13px] text-muted-foreground">
                {description}
              </p>
            )}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  )
}

/** Rows in one card, each with a title, a detail and its own actions. */
export function RowList({ children }: { children: ReactNode }) {
  return (
    <ul className="m-0 list-none divide-y divide-border overflow-hidden rounded-xl border border-border bg-card p-0">
      {children}
    </ul>
  )
}
export function Row({
  icon,
  title,
  detail,
  children,
}: {
  icon?: ReactNode
  title: ReactNode
  detail?: ReactNode
  children?: ReactNode
}) {
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-3 px-[18px] py-3.5">
      <div className="flex min-w-0 flex-[1_1_300px] items-baseline gap-2.5">
        {icon}
        <div className="min-w-0">
          <div className="font-semibold break-words">{title}</div>
          {detail && (
            <div className="mt-0.5 text-[13px] leading-normal break-words text-muted-foreground">
              {detail}
            </div>
          )}
        </div>
      </div>
      {children && (
        <div className="flex flex-wrap items-center gap-2">{children}</div>
      )}
    </li>
  )
}
export function Facts({
  items,
}: {
  items: (readonly [string, ReactNode] | false | null | undefined)[]
}) {
  return (
    <dl className="m-0 flex flex-col divide-y divide-border">
      {items.map(
        (item) =>
          item && (
            <div
              key={item[0]}
              className="flex justify-between gap-4 py-2.5 first:pt-0 last:pb-0"
            >
              <dt className="shrink-0 text-[13px] text-dim">{item[0]}</dt>
              <dd className="m-0 min-w-0 text-right text-[13px] break-words">
                {item[1]}
              </dd>
            </div>
          ),
      )}
    </dl>
  )
}
export function Nothing({
  title,
  children,
}: {
  title: string
  children?: ReactNode
}) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-dashed px-6 py-10 text-center">
      <p className="font-semibold">{title}</p>
      {children}
    </div>
  )
}

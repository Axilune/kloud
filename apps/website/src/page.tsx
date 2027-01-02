import { Link } from '@tanstack/react-router'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ErrorMessage } from './components'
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

export function Page({
  title,
  crumbs = [],
  lead,
  status,
  switcher,
  actions,
  tabs,
  tab,
  error = '',
  bar,
  children,
}: {
  title: string
  /** `beside` is a button next to the link, such as a list of others. */
  crumbs?: { label: string; to: string; beside?: ReactNode }[]
  /** A line or two below the title: what this is, or how it is doing. */
  lead?: ReactNode
  status?: ReactNode
  /** Opens something else of the same kind. It shows the title itself. */
  switcher?: ReactNode
  actions?: ReactNode
  tabs?: Tab[]
  tab?: string
  error?: string
  /** Stays at the bottom of the screen, such as an `UnsavedBar`. */
  bar?: ReactNode
  children: ReactNode
}) {
  const row = useRef<HTMLElement>(null)
  const ids = tabs?.map((item) => item.id).join()
  useEffect(() => showOpenTab(row.current), [tab, ids])
  return (
    <>
      <header className="border-b border-border px-4 pt-[18px] desk:px-9">
        <div className="mx-auto w-full max-w-(--content-width)">
          <div className="flex flex-wrap items-end justify-between gap-x-5 gap-y-3.5">
            <div className="max-w-full min-w-0">
              {!!crumbs.length && (
                <nav
                  aria-label="Breadcrumb"
                  className="mb-[3px] flex min-h-[22px] flex-wrap items-center gap-[7px] text-[13px]"
                >
                  {crumbs.map((crumb) => (
                    <span
                      key={crumb.to}
                      className="group/crumb flex items-center gap-[7px]"
                    >
                      <Link
                        to={crumb.to}
                        className="text-muted-foreground hover:text-foreground"
                      >
                        {crumb.label}
                      </Link>
                      {crumb.beside}
                      <span
                        aria-hidden="true"
                        className="text-dim group-last/crumb:hidden"
                      >
                        /
                      </span>
                    </span>
                  ))}
                </nav>
              )}
              <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5">
                <h1 className={switcher ? 'max-w-full min-w-0' : 'break-words'}>
                  {switcher ?? title}
                </h1>
                {status}
              </div>
              {lead && (
                <p className="mt-1 max-w-[75ch] text-[13.5px] break-words text-muted-foreground [&_a]:text-primary [&_a:hover]:text-link-hover">
                  {lead}
                </p>
              )}
            </div>
            {actions && (
              <div className="flex flex-wrap items-center gap-2">{actions}</div>
            )}
          </div>
          {tabs && tabs.length > 1 ? (
            <nav
              aria-label={`${title} sections`}
              className="-mb-px flex [scrollbar-width:none] gap-[22px] overflow-x-auto pt-3 max-desk:[mask-image:linear-gradient(to_right,black_calc(100%-2rem),transparent)] max-desk:pr-8"
              ref={row}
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
                  data-open={item.id === tab ? '' : undefined}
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
            <div className="h-4" />
          )}
        </div>
      </header>
      <div className="flex-1 px-4 pt-[26px] pb-12 desk:px-9">
        <div className="mx-auto flex w-full max-w-(--content-width) min-w-0 flex-col gap-[30px]">
          <ErrorMessage message={error} />
          {children}
        </div>
      </div>
      {bar}
    </>
  )
}

/** On a phone, the open tab can lie past the edge of the row. */
function showOpenTab(row: HTMLElement | null) {
  const open = row?.querySelector<HTMLElement>('[data-open]')
  if (!row || !open) return
  const { left, right } = open.getBoundingClientRect()
  const box = row.getBoundingClientRect()
  if (left < box.left || right > box.right - 32)
    row.scrollLeft += left - box.left - 24
}

export function Section({
  title,
  description,
  action,
  beside,
  children,
  className,
}: {
  title?: ReactNode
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
          {/* A long description wraps, rather than pushing the action down. */}
          <div className={cn('min-w-0', description && 'flex-[1_1_240px]')}>
            {title && (
              <div className="flex items-center gap-3">
                <h2>{title}</h2>
                {beside}
              </div>
            )}
            {description && (
              <p className="mt-1 max-w-[68ch] text-[13px] leading-normal text-pretty text-muted-foreground">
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

/** What matters most on the left, and what belongs to it on the right. */
export function Columns({
  children,
  side,
}: {
  children: ReactNode
  side: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-start gap-x-9 gap-y-7">
      <div className="flex min-w-0 flex-[999_1_min(500px,100%)] flex-col gap-7">
        {children}
      </div>
      <div className="flex min-w-0 flex-[1_1_min(280px,100%)] flex-col gap-7">
        {side}
      </div>
    </div>
  )
}

/** A long page of settings, with a list on the left that leads to each part. */
export function Parts({
  label,
  parts,
}: {
  label: string
  parts: { id: string; title: string; content: ReactNode }[]
}) {
  const [open, setOpen] = useState(parts[0]?.id)
  return (
    <div className="flex flex-wrap items-start gap-x-9 gap-y-5">
      <nav
        aria-label={label}
        className="flex max-w-full min-w-0 flex-[1_1_170px] gap-0.5 overflow-x-auto desk:sticky desk:top-6 desk:max-w-[210px] desk:flex-col"
      >
        {parts.map((part) => (
          <a
            key={part.id}
            href={`#${part.id}`}
            aria-current={open === part.id ? 'true' : undefined}
            onClick={() => setOpen(part.id)}
            className={cn(
              'shrink-0 rounded-md px-[11px] py-[7px] text-[13.5px] pointer-coarse:py-3',
              open === part.id
                ? 'bg-secondary font-semibold text-foreground'
                : 'text-muted-foreground hover:bg-hover hover:text-foreground',
            )}
          >
            {part.title}
          </a>
        ))}
      </nav>
      <div className="flex min-w-0 flex-[999_1_min(480px,100%)] flex-col gap-[30px]">
        {parts.map((part) => (
          <div
            key={part.id}
            id={part.id}
            tabIndex={-1}
            className="min-w-0 scroll-mt-6 outline-none"
          >
            {part.content}
          </div>
        ))}
      </div>
    </div>
  )
}

/** Goes in the `bar` of a page as long as something is not saved. */
export function UnsavedBar({
  label = 'Changes that are not saved',
  title,
  detail,
  changes,
  children,
}: {
  /** For what it still says once everything is saved. */
  label?: string
  title: string
  /** What saving does, such as starting a deployment. */
  detail?: ReactNode
  /** Each change, for who wants to read them first. */
  changes?: ReactNode
  /** The buttons. */
  children: ReactNode
}) {
  return (
    <div
      role="region"
      aria-label={label}
      className="sticky bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-20 border-t border-selected-border bg-selected px-4 py-3.5 desk:bottom-0 desk:px-9"
    >
      <div className="mx-auto w-full max-w-(--content-width)">
        {changes && (
          <div className="mb-3.5 border-b border-selected-border pb-3">
            {changes}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="min-w-0 flex-[1_1_260px]" role="status">
            <div className="font-semibold">{title}</div>
            {detail && (
              <div className="text-[13px] text-muted-foreground">{detail}</div>
            )}
          </div>
          {children}
        </div>
      </div>
    </div>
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
  below,
  children,
}: {
  icon?: ReactNode
  title: ReactNode
  detail?: ReactNode
  /** Over the whole width, below the rest. */
  below?: ReactNode
  children?: ReactNode
}) {
  return (
    <li className="flex flex-wrap items-center gap-x-3.5 gap-y-2.5 px-[18px] py-[13px]">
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
      {below && <div className="min-w-0 basis-full">{below}</div>}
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
              className="flex justify-between gap-3.5 py-[9px] first:pt-0 last:pb-0"
            >
              <dt className="shrink-0 text-[13px] text-muted-foreground">
                {item[0]}
              </dt>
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

/** What narrows down the list below it. */
export function Filters({ children }: { children: ReactNode }) {
  return (
    <div
      role="group"
      aria-label="Filters"
      className="flex flex-wrap items-center gap-2.5 [&_.ui-input]:h-9 [&_.ui-search-select]:h-9 max-sm:grid max-sm:grid-cols-2 sm:[&>*:has([data-slot=search-select])]:w-44"
    >
      {children}
    </div>
  )
}

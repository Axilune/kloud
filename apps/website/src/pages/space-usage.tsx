import type { SpaceLimits } from '@kloud/protocol/spaces'
import { cn } from '@/lib/utils'

export interface SpaceRow {
  id: string
  name: string
  limits: SpaceLimits
  servers: { id: string; name: string }[]
  used: { memory_mb: number; cpus: number }
  members: {
    id: string
    name: string
    /** Only for people who manage accounts or spaces. */
    login: string | null
    pending: boolean
    disabled: boolean
  }[]
  projects: { slug: string; name: string }[]
}
export const memory = (mb: number) =>
  mb >= 1024 ? `${Number((mb / 1024).toFixed(1))} GB` : `${mb} MB`

export function UsageBar({
  label,
  value,
  limit,
  text,
}: {
  label: string
  value: number
  limit: number
  text: string
}) {
  const part = Math.min(100, (value / limit) * 100)
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex justify-between gap-3 text-[13px]">
        <span>{label}</span>
        <span className="text-muted-foreground">{text}</span>
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuenow={Math.round(part)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext={text}
        className="h-1.5 overflow-hidden rounded-full bg-control"
      >
        <div
          className={cn(
            'h-full rounded-full',
            part > 85 ? 'bg-status-warning' : 'bg-muted-foreground',
          )}
          style={{ width: `${part}%` }}
        />
      </div>
    </div>
  )
}
export function SpaceUsage({ space }: { space: SpaceRow }) {
  const { used, limits } = space
  if (limits.trusted)
    return (
      <p className="rounded-xl border border-border bg-card px-4 py-4 text-[13px] text-muted-foreground">
        Trusted, without limits. {limits.admin ? 'Manages' : 'Runs on'}{' '}
        {space.servers.map((item) => item.name).join(' and ') || 'no server'}
        {limits.all_servers && ', and every server you connect later'}.
      </p>
    )
  return (
    <div className="grid gap-x-8 gap-y-4 rounded-xl border border-border bg-card px-4 py-4 sm:grid-cols-2">
      <UsageBar
        label="Memory"
        value={used.memory_mb}
        limit={limits.memory_mb}
        text={`${memory(used.memory_mb)} of ${memory(limits.memory_mb)}`}
      />
      <UsageBar
        label="Processor"
        value={used.cpus}
        limit={limits.cpus}
        text={`${Number(used.cpus.toFixed(2))} of ${limits.cpus} cores`}
      />
      <p className="text-[13px] text-muted-foreground sm:col-span-2">
        {space.servers.length
          ? `Runs on ${space.servers.map((item) => item.name).join(' and ')}.`
          : 'No server is available in this space yet.'}{' '}
        {limits.domains.length
          ? `Addresses can end in ${limits.domains.join(' or ')}.`
          : ''}{' '}
        {limits.own_domains ? 'Your own domains work too.' : ''}
      </p>
    </div>
  )
}

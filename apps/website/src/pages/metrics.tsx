import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { bytes, useLive } from '../components'
import { StateMark } from '../components/state-mark'
import { TimeChart } from '../components/time-chart'
import { Card } from '../components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table'
import { ToggleGroup, ToggleGroupItem } from '../components/ui/toggle-group'
import { Nothing, Page, Section } from '../page'
import { appHref, ownSpace, useWorkspace } from '../workspace'
import { NewButton } from './home'
import { UsageBar } from './space-usage'

interface Moment {
  cpu: number | null
  memory: number | null
  disk: number | null
  rx: number
  tx: number
}
interface Metrics {
  step: number
  /** Null for people who do not manage the servers. */
  servers:
    | {
        id: string
        name: string
        away: boolean
        now:
          | (Moment & {
              cores: number
              memory_total: number
              disk_total: number
            })
          | null
      }[]
    | null
  history: (Moment & { server: string | null; at: string })[]
  apps: (Moment & {
    id: string
    name: string
    kind: string
    server: string
    app: {
      type: 'service' | 'database'
      id?: string
      project: string
      slug: string
    } | null
  })[]
}
const spans = { hour: 3600, day: 86400, month: 30 * 86400 }
const rangeNames = { hour: 'Hour', day: 'Day', month: 'Month' }
const speed = (value: number) =>
  value < 1000
    ? '0 KB/s'
    : value < 1e6
      ? `${Math.round(value / 1000)} KB/s`
      : `${(value / 1e6).toFixed(1)} MB/s`
const percent = (value: number) => `${value.toFixed(value < 10 ? 1 : 0)}%`
const cores = (value: number) => `${(value / 100).toFixed(2)} cores`
const columns = {
  memory: 'Memory',
  cpu: 'Processor',
  network: 'Network',
  disk: 'Disk',
} as const
type Column = keyof typeof columns
const amount = (item: Moment, column: Column) =>
  column === 'network' ? item.rx + item.tx : (item[column] ?? -1)

export function MetricsPage() {
  const { space } = useWorkspace()
  const [range, setRange] = useState<keyof typeof spans>('hour')
  const { data, error } = useLive<Metrics>(
    `/metrics?range=${range}${space === ownSpace ? '' : `&space=${space}`}`,
  )
  const [sort, setSort] = useState<Column>('memory')
  const servers = data?.servers
  const measured = servers?.filter((item) => item.now) ?? []
  const here = measured.filter((item) => !item.away)
  const sum = (
    pick: (now: NonNullable<(typeof here)[number]['now']>) => number,
  ) => here.reduce((total, item) => total + pick(item.now!), 0)
  const size = new Map(measured.map((item) => [item.id, item.now!.cores]))
  const apps = [...(data?.apps ?? [])].sort(
    (a, b) => amount(b, sort) - amount(a, sort),
  )
  const most = apps.length ? amount(apps[0]!, sort) : 0
  const all = !!here.length && {
    cpu: sum((now) => (now.cpu ?? 0) * now.cores) / sum((now) => now.cores),
    cores: sum((now) => now.cores),
    memory: sum((now) => now.memory ?? 0),
    memory_total: sum((now) => now.memory_total),
    disk: sum((now) => now.disk ?? 0),
    disk_total: sum((now) => now.disk_total),
    rx: sum((now) => now.rx),
    tx: sum((now) => now.tx),
  }
  /** Adds the servers up. A larger server counts for more of the processor. */
  const together = (rows: Metrics['history']) => {
    const moments = new Map<string, Metrics['history']>()
    for (const row of rows)
      moments.set(row.at, [...(moments.get(row.at) ?? []), row])
    return [...moments].map(([at, list]) => {
      const total = (field: 'memory' | 'disk' | 'rx' | 'tx') =>
        list.some((row) => row[field] !== null)
          ? list.reduce((value, row) => value + (row[field] ?? 0), 0)
          : null
      const weight = (row: Metrics['history'][number]) =>
        size.get(row.server ?? '') ?? 1
      const known = list.filter((row) => row.cpu !== null)
      return {
        server: null,
        at,
        cpu: known.length
          ? known.reduce((value, row) => value + row.cpu! * weight(row), 0) /
            known.reduce((value, row) => value + weight(row), 0)
          : null,
        memory: total('memory'),
        disk: total('disk'),
        rx: total('rx') ?? 0,
        tx: total('tx') ?? 0,
      }
    })
  }
  return (
    <Page
      title="Metrics"
      error={error}
      actions={
        <ToggleGroup
          type="single"
          variant="outline"
          aria-label="How far back"
          value={range}
          onValueChange={(value) =>
            value && setRange(value as keyof typeof spans)
          }
        >
          {Object.entries(rangeNames).map(([id, label]) => (
            <ToggleGroupItem key={id} value={id}>
              {label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      }
    >
      {data && !servers && !data.apps.length && (
        <Nothing title="Nothing is running yet">
          <NewButton />
        </Nothing>
      )}
      {all && (
        <Section
          title={measured.length > 1 ? 'All servers together' : here[0]!.name}
        >
          <Charts
            now={all}
            rows={together(data!.history)}
            step={data!.step}
            span={spans[range]}
          />
        </Section>
      )}
      {data && !servers && !!data.apps.length && (
        <Section title="This space">
          <Charts
            now={{
              cpu: data.apps.reduce((total, app) => total + (app.cpu ?? 0), 0),
              memory: data.apps.reduce(
                (total, app) => total + (app.memory ?? 0),
                0,
              ),
              rx: data.apps.reduce((total, app) => total + app.rx, 0),
              tx: data.apps.reduce((total, app) => total + app.tx, 0),
            }}
            rows={data.history}
            step={data.step}
            span={spans[range]}
          />
        </Section>
      )}
      {(servers?.length ?? 0) > 1 &&
        servers!.map((server) => (
          <Section
            key={server.id}
            title={server.name}
            beside={server.away && <StateMark state="unreachable" />}
          >
            {server.now ? (
              <Charts
                now={server.away ? null : server.now}
                rows={data!.history.filter((row) => row.server === server.id)}
                step={data!.step}
                span={spans[range]}
              />
            ) : (
              <p className="text-[13px] text-dim">
                {server.away
                  ? 'Not connected.'
                  : 'Update the connector on this server to measure it.'}
              </p>
            )}
          </Section>
        ))}
      {!!apps.length && (
        <Section
          title="What uses the most"
          description="Right now. Disk is measured a few times a day and counts the volumes of an app."
          action={
            <ToggleGroup
              type="single"
              variant="outline"
              aria-label="Sort by"
              value={sort}
              onValueChange={(value) => value && setSort(value as Column)}
            >
              {Object.entries(columns).map(([id, label]) => (
                <ToggleGroupItem key={id} value={id}>
                  {label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          }
        >
          <div className="overflow-x-auto rounded-xl border border-border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-full">App</TableHead>
                  {Object.entries(columns).map(([id, label]) => (
                    <TableHead
                      key={id}
                      aria-sort={id === sort ? 'descending' : undefined}
                      className="min-w-[104px] text-right"
                    >
                      {label}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {apps.slice(0, 50).map((item) => (
                  <TableRow key={item.id}>
                    <TableCell className="min-w-[200px]">
                      <div className="font-semibold">
                        {item.app ? (
                          <Link
                            to={appHref({ ...item.app, id: item.app.id })}
                            className="hover:underline"
                          >
                            {item.name}
                          </Link>
                        ) : (
                          item.name
                        )}
                      </div>
                      <div className="text-[13px] text-muted-foreground">
                        {item.kind}, {item.server}
                      </div>
                      <div
                        aria-hidden="true"
                        className="mt-2 h-1 rounded-full bg-primary"
                        style={{
                          width: `${most > 0 ? Math.max(0, (amount(item, sort) / most) * 100) : 0}%`,
                        }}
                      />
                    </TableCell>
                    <TableCell className="text-right">
                      {bytes(item.memory)}
                    </TableCell>
                    <TableCell className="text-right">
                      {cores(item.cpu ?? 0)}
                    </TableCell>
                    <TableCell className="text-right">
                      {speed(item.rx + item.tx)}
                    </TableCell>
                    <TableCell className="text-right">
                      {item.disk === null ? '—' : bytes(item.disk)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </Section>
      )}
    </Page>
  )
}

function Charts({
  now,
  rows,
  step,
  span,
}: {
  now:
    | (Partial<Moment> & {
        cores?: number
        memory_total?: number
        disk_total?: number
      })
    | null
  rows: Metrics['history']
  step: number
  span: number
}) {
  const to = Date.now()
  const shared = { from: to - span * 1000, to, step }
  // Without the size of the server, the processor is counted in cores.
  const used = now?.cores ? percent : cores
  return (
    <div className="grid gap-4 desk:grid-cols-2">
      <Chart
        title="Memory"
        value={
          now &&
          `${bytes(now.memory ?? 0)}${now.memory_total ? ` of ${bytes(now.memory_total)}` : ''}`
        }
      >
        <TimeChart
          {...shared}
          label="Memory"
          limit={now?.memory_total}
          format={bytes}
          points={rows.map((row) => ({ at: row.at, value: row.memory }))}
        />
      </Chart>
      <Chart
        title="Processor"
        value={
          now &&
          `${used(now.cpu ?? 0)}${now.cores ? ` of ${now.cores} cores` : ''}`
        }
      >
        <TimeChart
          {...shared}
          label="Processor"
          limit={now?.cores ? 100 : null}
          format={used}
          points={rows.map((row) => ({ at: row.at, value: row.cpu }))}
        />
      </Chart>
      <Chart
        title="Network of your apps"
        value={now && `${speed(now.rx ?? 0)} in, ${speed(now.tx ?? 0)} out`}
      >
        <TimeChart
          {...shared}
          label="Network"
          format={speed}
          detail={(index) =>
            `${speed(rows[index]!.rx)} in and ${speed(rows[index]!.tx)} out`
          }
          points={rows.map((row) => ({ at: row.at, value: row.rx + row.tx }))}
        />
      </Chart>
      {!!now?.disk_total && (
        <Card className="justify-center">
          <UsageBar
            label="Disk"
            value={now.disk ?? 0}
            limit={now.disk_total}
            text={`${bytes(now.disk ?? 0)} of ${bytes(now.disk_total)}, ${bytes(now.disk_total - (now.disk ?? 0))} free`}
          />
        </Card>
      )}
    </div>
  )
}
function Chart({
  title,
  value,
  children,
}: {
  title: string
  value: string | null
  children: React.ReactNode
}) {
  return (
    <Card className="gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[13px] text-muted-foreground">{title}</h3>
        <span className="text-[15px] font-semibold">
          {value ?? 'Not connected'}
        </span>
      </div>
      {children}
    </Card>
  )
}

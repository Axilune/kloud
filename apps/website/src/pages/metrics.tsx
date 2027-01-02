import { Link } from '@tanstack/react-router'
import { useState, type ReactNode } from 'react'
import { bytes, useLive } from '../components'
import { Meter } from '../components/meter'
import { StateMark } from '../components/state-mark'
import { TimeChart, type Line } from '../components/time-chart'
import { Card, TableCard } from '../components/ui/card'
import { SearchSelect } from '../components/ui/search-select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table'
import { ToggleGroup, ToggleGroupItem } from '../components/ui/toggle-group'
import { Filters, Nothing, Page, Section } from '../page'
import {
  cores,
  metricsPath,
  part,
  percent,
  rangeNames,
  spans,
  speed,
  type Metrics,
  type Moment,
  type Range,
} from '../server-usage'
import { appHref, useWorkspace } from '../workspace'
import { NewButton } from './home'

const columns = {
  memory: 'Memory',
  cpu: 'Processor',
  network: 'Network',
  disk: 'Storage',
} as const
type Column = keyof typeof columns
const amount = (item: Moment, column: Column) =>
  column === 'network' ? item.rx + item.tx : (item[column] ?? -1)
const written = (item: Moment, column: Column) =>
  column === 'network'
    ? speed(item.rx + item.tx)
    : column === 'cpu'
      ? cores(item.cpu ?? 0)
      : bytes(item[column])

export function RangeToggle({
  value,
  onChange,
}: {
  value: Range
  onChange: (range: Range) => void
}) {
  return (
    <ToggleGroup
      type="single"
      aria-label="How far back"
      value={value}
      onValueChange={(next) => next && onChange(next as Range)}
    >
      {Object.entries(rangeNames).map(([id, label]) => (
        <ToggleGroupItem key={id} value={id}>
          {label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

export function MetricsPage() {
  const { space } = useWorkspace()
  const [range, setRange] = useState<Range>('hour')
  const { data, error } = useLive<Metrics>(metricsPath(range, space))
  const [sort, setSort] = useState<Column>('memory'),
    [chosen, setChosen] = useState('')
  const all = data?.servers
  const only = all?.find((item) => item.id === chosen)
  const servers = only ? [only] : all
  const apps = (data?.apps ?? [])
    .filter((item) => !only || item.server === only.name)
    .sort((a, b) => amount(b, sort) - amount(a, sort))
  const most = apps.length ? amount(apps[0]!, sort) : 0
  const silent = servers?.filter((item) => item.away || !item.now) ?? []
  return (
    <Page
      title="Metrics"
      lead={
        all
          ? 'What your servers and apps use. Kept for 30 days.'
          : 'What your apps use. Kept for 30 days.'
      }
      error={error}
      actions={<RangeToggle value={range} onChange={setRange} />}
    >
      {data && !all && !data.apps.length && (
        <Nothing title="Nothing is running yet">
          <NewButton />
        </Nothing>
      )}
      {(all?.length ?? 0) > 1 && (
        <Filters>
          <div>
            <SearchSelect
              aria-label="Server"
              value={only ? chosen : ''}
              onChange={(event) => setChosen(event.target.value)}
            >
              <option value="">All servers</option>
              {all!.map((server) => (
                <option key={server.id} value={server.id}>
                  {server.name}
                </option>
              ))}
            </SearchSelect>
          </div>
        </Filters>
      )}
      {!!silent.length && (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-[13px] text-muted-foreground">
          {silent.map((server) => (
            <li key={server.id} className="flex flex-wrap items-center gap-2">
              <StateMark
                state={server.away ? 'unreachable' : 'new'}
                label={server.name}
              />
              {server.away
                ? 'Not connected.'
                : 'Update the connector on this server to measure it.'}
            </li>
          ))}
        </ul>
      )}
      {data &&
        (servers ? servers.some((item) => item.now) : !!data.apps.length) && (
          <Charts data={data} servers={servers ?? null} range={range} />
        )}
      {!!apps.length && (
        <Section
          title="What uses the most"
          description="Right now. Storage is measured once an hour and counts the volumes of an app."
          action={
            <ToggleGroup
              type="single"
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
          <TableCard>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>App</TableHead>
                  <TableHead>Server</TableHead>
                  {Object.entries(columns).map(([id, label]) => (
                    <TableHead
                      key={id}
                      aria-sort={id === sort ? 'descending' : undefined}
                      className={id === sort ? 'text-foreground' : undefined}
                    >
                      {label}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {apps.slice(0, 50).map((item) => (
                  <TableRow key={item.id}>
                    <TableCell className="min-w-[200px] whitespace-normal">
                      <div className="font-semibold break-words">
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
                        {item.kind}
                      </div>
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {item.server}
                    </TableCell>
                    {(Object.keys(columns) as Column[]).map((column) => (
                      <TableCell key={column} className="min-w-[110px]">
                        {written(item, column)}
                        {column === sort && (
                          // The share of the largest, not of a limit.
                          <div
                            aria-hidden="true"
                            className="mt-1.5 h-[5px] overflow-hidden rounded-full bg-border"
                          >
                            <div
                              className="h-full rounded-full bg-primary"
                              style={{
                                width: `${most > 0 ? Math.max(0, (amount(item, sort) / most) * 100) : 0}%`,
                              }}
                            />
                          </div>
                        )}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableCard>
        </Section>
      )}
    </Page>
  )
}

/** Each chart has a line for every server, or one for the whole space. */
function Charts({
  data,
  servers,
  range,
}: {
  data: Metrics
  servers: Metrics['servers']
  range: Range
}) {
  const to = Date.now()
  const shared = {
    from: to - spans[range] * 1000,
    to,
    step: data.step,
    className: 'h-[150px]',
  }
  const shown = servers?.filter((item) => item.now) ?? []
  const here = shown.filter((item) => !item.away).map((item) => item.now!)
  const sum = <T,>(list: T[], pick: (item: T) => number) =>
    list.reduce((total, item) => total + pick(item), 0)
  const now: Moment[] = servers ? here : data.apps
  const size = sum(here, (item) => item.cores)
  const memory = sum(now, (item) => item.memory ?? 0)
  const disk = sum(now, (item) => item.disk ?? 0)
  const diskTotal = sum(here, (item) => item.disk_total)
  const offline = !!servers && !here.length
  const lines = (pick: (row: Moment) => number | null): Line[] =>
    (servers ? shown : [{ id: null, name: 'This space' }]).map((item) => ({
      name: item.name,
      points: data.history
        .filter((row) => row.server === item.id)
        .map((row) => ({ at: row.at, value: pick(row) })),
    }))
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(420px,100%),1fr))] gap-5">
      <Chart
        title="Processor"
        value={
          offline
            ? null
            : servers
              ? // A larger server counts for more.
                `${percent(size ? sum(here, (item) => (item.cpu ?? 0) * item.cores) / size : 0)} of ${size} cores`
              : cores(sum(now, (item) => item.cpu ?? 0))
        }
      >
        <TimeChart
          {...shared}
          label="Processor"
          limit={servers ? 100 : null}
          format={servers ? percent : cores}
          lines={lines((row) => row.cpu)}
        />
      </Chart>
      <Chart
        title="Memory"
        value={
          offline
            ? null
            : servers
              ? part(
                  memory,
                  sum(here, (item) => item.memory_total),
                )
              : bytes(memory)
        }
      >
        <TimeChart
          {...shared}
          label="Memory"
          limit={
            shown.length === 1 && servers ? shown[0]!.now!.memory_total : null
          }
          format={bytes}
          lines={lines((row) => row.memory)}
        />
      </Chart>
      <Chart
        title="Network of your apps"
        value={
          offline
            ? null
            : `${speed(sum(now, (item) => item.rx))} in, ${speed(sum(now, (item) => item.tx))} out`
        }
      >
        <TimeChart
          {...shared}
          label="Network"
          format={speed}
          detail={(index) => {
            const id = servers ? shown[0]?.id : null
            const row = data.history.filter((item) => item.server === id)[index]
            return row ? `${speed(row.rx)} in and ${speed(row.tx)} out` : ''
          }}
          lines={lines((row) => row.rx + row.tx)}
        />
      </Chart>
      <Chart
        title="Storage"
        value={offline ? null : servers ? part(disk, diskTotal) : bytes(disk)}
      >
        {!!servers && !offline && (
          <Meter
            label="Storage"
            text={part(disk, diskTotal)}
            value={disk}
            limit={diskTotal}
          />
        )}
        <TimeChart
          {...shared}
          label="Storage"
          limit={
            shown.length === 1 && servers ? shown[0]!.now!.disk_total : null
          }
          format={bytes}
          lines={lines((row) => row.disk)}
        />
      </Chart>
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
  children: ReactNode
}) {
  return (
    <Card className="gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2>{title}</h2>
        <span className="text-[13px] text-muted-foreground">
          {value ?? 'Not connected'}
        </span>
      </div>
      {children}
    </Card>
  )
}

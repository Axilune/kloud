import { Check, Download, Play } from 'lucide-react'
import {
  memo,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { ErrorMessage } from '../components'
import { cn } from '@/lib/utils'
import type { LogLevel, LogLine } from '../log-lines'
import { useLog } from '../use-log'
import { CopyButton } from './copy-button'
import { SearchField } from './search-field'
import { Button } from './ui/controls'
import { ToggleGroup, ToggleGroupItem } from './ui/toggle-group'

/** Something that happened while the log was written, such as a deployment. */
export interface LogMark {
  at: string
  text: string
}

/** A log that grows while it is open. Children sit in front of the search. */
export function LogStream({
  path,
  label,
  marks = [],
  children,
}: {
  path: string
  label: string
  marks?: LogMark[]
  children?: ReactNode
}) {
  const [find, setFind] = useState(''),
    [level, setLevel] = useState<LogLevel | 'all'>('all'),
    [paused, setPaused] = useState(false)
  const { lines, error, setError, reconnect } = useLog(path, paused)
  const live = !paused && !error
  const view = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  /** The line at the top, and how far it is from there. */
  const top = useRef<{ id: string; at: number }>(undefined)
  const text = find.trim().toLowerCase()
  const shown = useMemo(
    () =>
      lines.filter(
        (line) =>
          (level === 'all' || line.level === level) &&
          (!text || line.raw.toLowerCase().includes(text)),
      ),
    [lines, level, text],
  )
  const raw = useMemo(() => shown.map((line) => line.raw).join('\n'), [shown])
  const leveled = lines.some((line) => line.level)
  // Only between two lines that are there, and not among search results.
  const markOf = (index: number) => {
    const from = shown[index - 1]?.at,
      to = shown[index]?.at
    return text || level !== 'all' || !from || !to
      ? undefined
      : marks.find(
          ({ at }) =>
            Date.parse(at) > Date.parse(from) &&
            Date.parse(at) <= Date.parse(to),
        )
  }
  function rememberTop() {
    const rows = view.current!.children as HTMLCollectionOf<HTMLElement>
    const { scrollTop } = view.current!
    let first = 0,
      last = rows.length - 1
    while (first < last) {
      const middle = (first + last) >> 1
      const row = rows[middle]!
      if (row.offsetTop + row.offsetHeight > scrollTop) last = middle
      else first = middle + 1
    }
    const row = rows[first]
    top.current = row?.dataset.line
      ? { id: row.dataset.line, at: row.offsetTop - scrollTop }
      : undefined
  }
  // What someone reads stays where it is, also when lines above it go away.
  useLayoutEffect(() => {
    const box = view.current!
    if (follow.current) box.scrollTop = box.scrollHeight
    else if (top.current) {
      const row = box.querySelector<HTMLElement>(
        `[data-line="${top.current.id}"]`,
      )
      if (row) box.scrollTop = row.offsetTop - top.current.at
    }
    rememberTop()
  }, [shown])
  function download() {
    const url = URL.createObjectURL(new Blob([raw], { type: 'text/plain' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `${label.replace(/[^\w.-]+/g, '-').toLowerCase()}.txt`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex flex-wrap items-center gap-2.5">
        {children}
        <SearchField
          label="Find in the log"
          value={find}
          onChange={(event) => setFind(event.target.value)}
        />
        <ToggleGroup
          type="single"
          value={level}
          aria-label="Which lines to show"
          onValueChange={(next) => next && setLevel(next as LogLevel | 'all')}
        >
          <ToggleGroupItem value="all">Everything</ToggleGroupItem>
          <ToggleGroupItem value="warn">Warnings</ToggleGroupItem>
          <ToggleGroupItem value="error">Errors</ToggleGroupItem>
        </ToggleGroup>
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          <CopyButton
            variant="secondary"
            size="icon"
            text={raw}
            label="Copy the log"
            disabled={!raw}
            onError={setError}
          />
          <Button
            type="button"
            size="icon"
            aria-label="Download the log"
            title="Download the log"
            disabled={!raw}
            onClick={download}
          >
            <Download aria-hidden="true" />
          </Button>
          <Button
            type="button"
            aria-pressed={live}
            onClick={() =>
              error && !paused ? reconnect() : setPaused(!paused)
            }
          >
            {live ? <Check aria-hidden="true" /> : <Play aria-hidden="true" />}
            {live ? 'Following' : 'Follow'}
          </Button>
        </div>
      </div>
      <ErrorMessage message={error} />
      {error && !paused && (
        <Button className="self-start" onClick={reconnect}>
          Connect again
        </Button>
      )}
      <div
        ref={view}
        role="log"
        aria-live="off"
        tabIndex={0}
        aria-label={label}
        onScroll={(event) => {
          const { scrollTop, scrollHeight, clientHeight } = event.currentTarget
          follow.current = scrollHeight - scrollTop - clientHeight < 40
          rememberTop()
        }}
        className="relative h-[min(60dvh,640px)] overflow-auto [overflow-anchor:none] rounded-xl border border-border bg-muted py-2.5 font-mono text-[12.5px] leading-[1.65]"
      >
        {shown.map((line, index) => (
          <Line
            key={line.id}
            line={line}
            leveled={leveled}
            mark={markOf(index)?.text}
          />
        ))}
        {!shown.length && (
          <p className="px-4 font-sans text-[13px] text-muted-foreground">
            {lines.length ? 'No line matches that.' : 'No output yet.'}
          </p>
        )}
      </div>
    </div>
  )
}

/** Only drawn again when it changes itself, however much comes after it. */
const Line = memo(function Line({
  line,
  leveled,
  mark,
}: {
  line: LogLine
  leveled: boolean
  mark?: string
}) {
  return (
    <div data-line={line.id}>
      {mark && (
        <div className="flex items-center gap-3 px-4 py-2 font-sans text-primary before:h-px before:flex-1 before:bg-selected-border after:h-px after:flex-1 after:bg-selected-border">
          {mark}
        </div>
      )}
      <div
        className={cn(
          'flex gap-x-3 px-4 py-[3px] max-sm:flex-wrap',
          line.level === 'error' && 'bg-danger-surface',
        )}
      >
        <time
          dateTime={line.at}
          title={new Date(line.at).toLocaleString()}
          className="w-[66px] shrink-0 text-dim"
        >
          {!line.continued && clock(line.at)}
        </time>
        {leveled && (
          <span
            className={cn(
              'w-10 shrink-0',
              line.level === 'error'
                ? 'text-status-danger'
                : 'text-status-warning',
            )}
          >
            {!line.continued && line.level}
          </span>
        )}
        <span
          className={cn(
            'min-w-0 flex-1 break-words whitespace-pre-wrap max-sm:basis-full',
            line.continued && 'text-muted-foreground',
          )}
        >
          {line.text}
        </span>
      </div>
    </div>
  )
})

const clock = (at: string) =>
  new Date(at).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })

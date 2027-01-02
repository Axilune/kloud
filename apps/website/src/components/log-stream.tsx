import { Check, Download, Play } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { organizationApiPath } from '../api'
import { ErrorMessage } from '../components'
import { cn } from '@/lib/utils'
import { readLog, type LogLevel } from '../log-lines'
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
    [paused, setPaused] = useState(false),
    [output, setOutput] = useState(''),
    [error, setError] = useState(''),
    [turn, setTurn] = useState(0)
  useEffect(() => {
    setOutput('')
    setError('')
  }, [path])
  useEffect(() => {
    if (paused) return
    setError('')
    const stream = new EventSource(organizationApiPath(path))
    stream.onmessage = (event) => {
      try {
        setOutput(JSON.parse(event.data).output ?? '')
      } catch {
        setError('The server sent a log that cannot be read.')
      }
    }
    const ended = () => {
      stream.close()
      setError(
        'The log stopped. The server may be offline, or you may not have access to it.',
      )
    }
    stream.addEventListener('unavailable', ended)
    stream.onerror = ended
    return () => stream.close()
  }, [path, paused, turn])
  const live = !paused && !error
  const view = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const lines = useMemo(() => readLog(output), [output])
  const text = find.trim().toLowerCase()
  const shown = lines.filter(
    (line) =>
      (level === 'all' || line.level === level) &&
      (!text || line.raw.toLowerCase().includes(text)),
  )
  const raw = shown.map((line) => line.raw).join('\n')
  const timed = lines.some((line) => line.at)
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
  useEffect(() => {
    if (follow.current && view.current)
      view.current.scrollTop = view.current.scrollHeight
  }, [raw])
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
              error && !paused ? setTurn((n) => n + 1) : setPaused(!paused)
            }
          >
            {live ? <Check aria-hidden="true" /> : <Play aria-hidden="true" />}
            {live ? 'Following' : 'Follow'}
          </Button>
        </div>
      </div>
      <ErrorMessage message={error} />
      {error && !paused && (
        <Button className="self-start" onClick={() => setTurn((n) => n + 1)}>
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
        }}
        className="h-[min(60dvh,640px)] overflow-auto rounded-xl border border-border bg-muted py-2.5 font-mono text-[12.5px] leading-[1.65]"
      >
        {shown.map((line, index) => {
          const mark = markOf(index)
          return (
            <div key={index}>
              {mark && (
                <div className="flex items-center gap-3 px-4 py-2 font-sans text-primary before:h-px before:flex-1 before:bg-selected-border after:h-px after:flex-1 after:bg-selected-border">
                  {mark.text}
                </div>
              )}
              <div
                className={cn(
                  'flex gap-x-3 px-4 py-[3px] max-sm:flex-wrap',
                  line.level === 'error' && 'bg-danger-surface',
                )}
              >
                {timed && (
                  <time
                    dateTime={line.at}
                    title={line.at && new Date(line.at).toLocaleString()}
                    className="w-[66px] shrink-0 text-dim"
                  >
                    {line.at && !line.continued && clock(line.at)}
                  </time>
                )}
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
        })}
        {!shown.length && (
          <p className="px-4 font-sans text-[13px] text-muted-foreground">
            {lines.length ? 'No line matches that.' : 'No output yet.'}
          </p>
        )}
      </div>
    </div>
  )
}

const clock = (at: string) =>
  new Date(at).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })

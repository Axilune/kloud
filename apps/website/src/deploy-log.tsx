import { Download } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { CopyButton } from './components/copy-button'
import { SearchField } from './components/search-field'
import { Button } from './components/ui/controls'
import { ToggleGroup, ToggleGroupItem } from './components/ui/toggle-group'
import { Section } from './page'

interface Line {
  number: number
  text: string
  tone?: 'danger' | 'warning'
}
/** Terminal colors of build tools say nothing here. */
const plain = (text: string) => text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')

const toneOf = (text: string): Line['tone'] =>
  /\b(error|err!|fatal|failed|exception)\b/i.test(text)
    ? 'danger'
    : /\bwarn(ing)?\b/i.test(text)
      ? 'warning'
      : undefined

export function logLines(text: string): Line[] {
  const lines = plain(text).split(/\r?\n/)
  if (!lines.at(-1)) lines.pop()
  return lines.map((line, index) => ({
    number: index + 1,
    text: line,
    tone: toneOf(line),
  }))
}
/** Whatever went wrong is at the end, as nothing runs after it. */
const ending = 25

/** The log of one deployment, which starts with its end when that failed. */
export function DeployLog({
  text,
  failed,
  name,
}: {
  text: string
  failed: boolean
  /** Of the file that someone downloads. */
  name: string
}) {
  const lines = useMemo(() => logLines(text), [text])
  const [chosen, setChosen] = useState<string>()
  const [query, setQuery] = useState('')
  // A short log is shown as a whole either way.
  const split = failed && lines.length > ending
  const part = split ? (chosen ?? 'failed') : 'whole'
  const wanted = query.trim().toLowerCase()
  const shown = wanted
    ? lines.filter((line) => line.text.toLowerCase().includes(wanted))
    : part === 'failed'
      ? lines.slice(-ending)
      : lines

  // Follows the end of the log until someone scrolls up.
  const box = useRef<HTMLDivElement>(null),
    follow = useRef(true)
  useEffect(() => {
    const element = box.current
    if (element && follow.current && !wanted)
      element.scrollTop = element.scrollHeight
  }, [text, part, wanted])
  return (
    <Section
      title="Log"
      action={
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {split && (
            <ToggleGroup
              type="single"
              aria-label="Part of the log"
              value={part}
              onValueChange={(value) => value && setChosen(value)}
            >
              <ToggleGroupItem value="failed">What failed</ToggleGroupItem>
              <ToggleGroupItem value="whole">Whole log</ToggleGroupItem>
            </ToggleGroup>
          )}
          <SearchField
            label="Find in the log"
            className="flex-none basis-[180px]"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <CopyButton text={plain(text)} label="Copy the log" />
          <Button asChild variant="ghost" size="icon">
            <a
              href={`data:text/plain;charset=utf-8,${encodeURIComponent(plain(text))}`}
              download={`${name}.log`}
              aria-label="Download the log"
              title="Download the log"
            >
              <Download aria-hidden="true" />
            </a>
          </Button>
        </div>
      }
    >
      <div
        ref={box}
        role="region"
        tabIndex={0}
        aria-label="Deployment log"
        onScroll={(event) => {
          const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
          follow.current = scrollHeight - scrollTop - clientHeight < 40
        }}
        className="max-h-[70dvh] min-h-32 overflow-auto rounded-xl border border-border bg-muted py-3 font-mono text-[12.5px] leading-relaxed"
      >
        {shown.map((line) => (
          <div
            key={line.number}
            className={cn(
              'grid grid-cols-[36px_minmax(0,1fr)] gap-3 px-3.5 py-px',
              line.tone === 'danger' && 'bg-danger-surface text-status-danger',
              line.tone === 'warning' && 'text-status-warning',
            )}
          >
            <span className="text-right text-dim select-none">
              {line.number}
            </span>
            <span className="break-words whitespace-pre-wrap">{line.text}</span>
          </div>
        ))}
        {!shown.length && (
          <p className="px-3.5 font-sans text-[13px] text-muted-foreground">
            {wanted
              ? 'Nothing in the log matches that.'
              : 'Waiting for the server…'}
          </p>
        )}
      </div>
      {!!shown.length && shown.length < lines.length && (
        <p className="text-[13px] text-muted-foreground">
          {wanted
            ? `${shown.length} of ${lines.length} lines.`
            : `Lines ${shown[0]!.number} to ${lines.length} of ${lines.length}.`}
        </p>
      )}
    </Section>
  )
}

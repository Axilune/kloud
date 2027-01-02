import { useEffect, useRef, useState, type ReactNode } from 'react'
import { organizationApiPath } from '../api'
import { ErrorMessage } from '../components'
import { CopyButton } from './copy-button'
import { Button, Input } from './ui/controls'

/** A log that grows while it is open. Children sit in front of the search. */
export function LogStream({
  path,
  label,
  children,
}: {
  path: string
  label: string
  children?: ReactNode
}) {
  const [find, setFind] = useState(''),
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
  const view = useRef<HTMLPreElement>(null)
  const follow = useRef(true)
  const text = find.trim().toLowerCase()
  const shown = text
    ? output
        .split('\n')
        .filter((line) => line.toLowerCase().includes(text))
        .join('\n')
    : output
  useEffect(() => {
    if (follow.current && view.current)
      view.current.scrollTop = view.current.scrollHeight
  }, [shown])
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3">
        {children}
        <Input
          type="search"
          aria-label="Find in the log"
          placeholder="Find in the log"
          className="max-w-[300px]"
          value={find}
          onChange={(event) => setFind(event.target.value)}
        />
        <div className="ml-auto flex gap-2">
          <Button aria-pressed={paused} onClick={() => setPaused(!paused)}>
            {paused ? 'Continue' : 'Pause'}
          </Button>
          <CopyButton
            variant="secondary"
            text={shown}
            label="Copy the log"
            onError={setError}
          >
            Copy all
          </CopyButton>
        </div>
      </div>
      <ErrorMessage message={error} />
      {error && !paused && (
        <Button className="self-start" onClick={() => setTurn((n) => n + 1)}>
          Connect again
        </Button>
      )}
      <pre
        ref={view}
        tabIndex={0}
        aria-label={label}
        onScroll={(event) => {
          const { scrollTop, scrollHeight, clientHeight } = event.currentTarget
          follow.current = scrollHeight - scrollTop - clientHeight < 40
        }}
        className="h-[min(60dvh,640px)] overflow-auto rounded-xl border border-border bg-rail p-4 font-mono text-[12.5px] leading-relaxed break-all whitespace-pre-wrap"
      >
        {shown || (text ? 'No line matches that.' : 'No output yet.')}
      </pre>
    </div>
  )
}

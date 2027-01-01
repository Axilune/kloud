import { SearchSelect } from '../components/ui/search-select'
import { useEffect, useRef, useState } from 'react'
import { organizationApiPath, type ContainerRow } from '../api'
import { ErrorMessage } from '../components'
import { CopyButton } from '../components/copy-button'
import { Button, Input } from '../components/ui/controls'
import { Field, FieldLabel } from '../components/ui/field'
import { Nothing } from '../page'

/** What the app prints, as it happens. */
export function AppLogs({
  project,
  containers,
  name,
}: {
  project: string
  containers: ContainerRow[]
  name: string
}) {
  const [chosen, setChosen] = useState(''),
    [find, setFind] = useState(''),
    [paused, setPaused] = useState(false),
    [output, setOutput] = useState(''),
    [error, setError] = useState(''),
    [turn, setTurn] = useState(0)
  const key = (item: ContainerRow) =>
    `${item.connector_id}/${item.container_id}`
  const current =
    containers.find((item) => key(item) === chosen) ?? containers[0]
  const path = current && `/projects/${project}/containers/${key(current)}/logs`
  useEffect(() => {
    setOutput('')
    setError('')
  }, [path])
  useEffect(() => {
    if (!path || paused) return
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
  if (!current)
    return (
      <Nothing title={`${name} is not running yet`}>
        <p className="text-[13px] text-muted-foreground">
          Its output shows up here after the first deployment.
        </p>
      </Nothing>
    )
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3">
        {containers.length > 1 && (
          <Field className="w-auto max-w-full">
            <FieldLabel>Showing</FieldLabel>
            <SearchSelect
              value={key(current)}
              onChange={(event) => setChosen(event.target.value)}
            >
              {containers.map((item) => (
                <option key={key(item)} value={key(item)}>
                  {item.data.name}
                </option>
              ))}
            </SearchSelect>
          </Field>
        )}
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
        aria-label={`Log of ${current.data.name}`}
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

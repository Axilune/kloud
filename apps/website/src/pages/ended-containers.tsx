import { useState } from 'react'
import { ErrorMessage, useLive } from '../components'
import { CopyButton } from '../components/copy-button'
import { StateMark } from '../components/state-mark'
import { Button } from '../components/ui/controls'
import { Row, RowList, Section } from '../page'
import { ago } from '../workspace'
import { Modal } from './database-backups'

interface End {
  id: string
  name: string
  server: string
  started: string | null
  finished: string
  exit_code: number | null
  out_of_memory: boolean
  asked: boolean | null
  error: string | null
  times: number
  removed: boolean
}
interface Ends {
  kept: { count: number; days: number }
  watching: boolean
  ends: End[]
}
const crashed = (end: End) =>
  end.out_of_memory ||
  (!end.asked && end.exit_code !== 0) ||
  (!!end.asked && ![0, 130, 137, 143].includes(end.exit_code ?? 0))
function reason(end: End) {
  if (end.out_of_memory) return 'Ran out of memory'
  if (end.asked)
    return crashed(end)
      ? `Ended with exit code ${end.exit_code} while it was stopped`
      : 'Was stopped or replaced'
  if (end.exit_code === 0) return 'Ended by itself, without an error'
  if (end.exit_code === null) return 'Stopped'
  // Nobody saw who stopped it, which also happens when a server restarts.
  if (end.exit_code === 137 || end.exit_code === 143)
    return `Was killed (exit code ${end.exit_code})`
  if (end.asked === null) return `Ended with exit code ${end.exit_code}`
  return `Crashed with exit code ${end.exit_code}`
}
/** "4 minutes", for how long it ran. */
function lasted(end: End) {
  if (!end.started) return ''
  const seconds = Math.max(
    0,
    (Date.parse(end.finished) - Date.parse(end.started)) / 1000,
  )
  const [amount, unit] =
    seconds < 90
      ? [Math.round(seconds), 'second']
      : seconds < 5400
        ? [Math.round(seconds / 60), 'minute']
        : seconds < 129600
          ? [Math.round(seconds / 3600), 'hour']
          : [Math.round(seconds / 86400), 'day']
  return `, ran for ${amount} ${unit}${amount === 1 ? '' : 's'}`
}

/** What containers wrote before they stopped, also when they are gone. */
export function EndedContainers({
  path,
  query,
}: {
  path: string
  query: string
}) {
  const { data, error } = useLive<Ends>(`${path}?${query}`)
  const [shown, setShown] = useState<End>()
  return (
    <Section
      title="Containers that stopped"
      description={
        data &&
        `Their last lines stay here after Docker removes them. Kloud keeps the last ${data.kept.count}, for ${data.kept.days} days.`
      }
    >
      <ErrorMessage message={error} />
      {data && !data.watching && (
        <p className="text-[13px] text-status-warning">
          Update the connector on this server to keep these logs.
        </p>
      )}
      {!!data?.ends.length && (
        <RowList>
          {data.ends.map((end) => (
            <Row
              key={end.id}
              title={
                <StateMark
                  state={crashed(end) ? 'failed' : 'stopped'}
                  label={`${reason(end)}${end.times > 1 ? `, ${end.times} times in a row` : ''}`}
                />
              }
              detail={`${ago(end.finished)}${lasted(end)}. ${end.name} on ${end.server}${end.removed ? ', removed since' : ''}`}
            >
              <Button onClick={() => setShown(end)}>Last log</Button>
            </Row>
          ))}
        </RowList>
      )}
      {data?.watching && !data.ends.length && (
        <p className="text-[13px] text-dim">None so far.</p>
      )}
      {shown && (
        <LastLog path={path} end={shown} onClose={() => setShown(undefined)} />
      )}
    </Section>
  )
}
function LastLog({
  path,
  end,
  onClose,
}: {
  path: string
  end: End
  onClose: () => void
}) {
  const { data, error } = useLive<{ output: string | null }>(
    `${path}/${end.id}`,
  )
  const [failed, setFailed] = useState('')
  return (
    <Modal
      wide
      title={reason(end)}
      description={`The last lines of ${end.name} before ${new Date(end.finished).toLocaleString()}.`}
      onClose={onClose}
    >
      <ErrorMessage message={error || failed || (end.error ?? '')} />
      {data && (
        <>
          <pre
            tabIndex={0}
            aria-label={`Last log of ${end.name}`}
            ref={(view) => {
              if (view) view.scrollTop = view.scrollHeight
            }}
            className="max-h-[60dvh] overflow-auto rounded-lg border border-border bg-rail p-4 font-mono text-[12.5px] leading-relaxed break-all whitespace-pre-wrap"
          >
            {data.output ?? 'It was removed before its log could be read.'}
            {data.output === '' && 'It wrote nothing.'}
          </pre>
          {data.output && (
            <CopyButton
              variant="secondary"
              className="self-start"
              text={data.output}
              label="Copy the log"
              onError={setFailed}
            >
              Copy all
            </CopyButton>
          )}
        </>
      )}
    </Modal>
  )
}

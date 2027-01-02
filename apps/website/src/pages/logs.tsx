import { useState } from 'react'
import type { ContainerRow } from '../api'
import { LogStream, type LogMark } from '../components/log-stream'
import { SearchSelect } from '../components/ui/search-select'
import { Nothing } from '../page'

/** What the app prints, as it happens. */
export function AppLogs({
  project,
  containers,
  name,
  marks,
}: {
  project: string
  containers: ContainerRow[]
  name: string
  /** When a version went live. */
  marks?: LogMark[]
}) {
  const [chosen, setChosen] = useState('')
  const key = (item: ContainerRow) =>
    `${item.connector_id}/${item.container_id}`
  const current =
    containers.find((item) => key(item) === chosen) ?? containers[0]
  if (!current)
    return (
      <Nothing title={`${name} is not running yet`}>
        <p className="text-[13px] text-muted-foreground">
          Its output shows up here after the first deployment.
        </p>
      </Nothing>
    )
  return (
    <LogStream
      marks={marks}
      path={`/projects/${project}/containers/${key(current)}/logs`}
      label={`Log of ${current.data.name}`}
    >
      {containers.length > 1 && (
        <SearchSelect
          aria-label="Showing the log of"
          className="h-9 w-auto max-w-60"
          value={key(current)}
          onChange={(event) => setChosen(event.target.value)}
        >
          {containers.map((item) => (
            <option key={key(item)} value={key(item)}>
              {item.data.name}
            </option>
          ))}
        </SearchSelect>
      )}
    </LogStream>
  )
}

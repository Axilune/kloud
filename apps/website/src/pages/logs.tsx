import { useState } from 'react'
import type { ContainerRow } from '../api'
import { LogStream } from '../components/log-stream'
import { SearchSelect } from '../components/ui/search-select'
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
      path={`/projects/${project}/containers/${key(current)}/logs`}
      label={`Log of ${current.data.name}`}
    >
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
    </LogStream>
  )
}

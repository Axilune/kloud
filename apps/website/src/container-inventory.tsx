import { SearchSelect } from './components/ui/search-select'
import { Container } from 'lucide-react'
import { useState } from 'react'
import type { ContainerRow, Project } from './api'
import { ErrorMessage, Notice, usePolling } from './components'
import { InventoryCard } from './components/inventory-card'
import { Button, Input } from './components/ui/controls'
import { Field, FieldLabel } from './components/ui/field'
import { StatusBadge } from './components/ui/status-badge'

type Action = (path: string, method: string, body: unknown) => Promise<boolean>
export function Inventory({
  revision,
  action,
  projects,
}: {
  revision: number
  action: Action
  projects: Project[]
}) {
  const assignmentProjects = usePolling<Project[]>('/admin/containers/projects')
  const { data, error } = usePolling<ContainerRow[]>(
    `/admin/containers?revision=${revision}`,
  )
  return (
    <section className="flex flex-col gap-4" aria-label="Container inventory">
      <h2>Container inventory</h2>
      <p className="text-sm text-muted-foreground">
        Enable discovery on a connector to assign unlabeled containers. Docker
        label assignments take precedence.
      </p>
      <ErrorMessage message={error} />
      {data?.map((c) => (
        <Assignment
          key={`${c.connector_id}:${c.container_id}:${revision}`}
          row={c}
          projects={assignmentProjects.data ?? projects}
          action={action}
        />
      ))}
      {data?.length === 0 && (
        <Notice title="No containers discovered">
          Connect a host and enable discovery, or add project and application
          labels to containers.
        </Notice>
      )}
    </section>
  )
}
function Assignment({
  row,
  projects,
  action,
}: {
  row: ContainerRow
  projects: Project[]
  action: Action
}) {
  const [project, setProject] = useState(row.project ?? ''),
    [application, setApplication] = useState(row.application ?? '')
  const path = `/admin/containers/${row.connector_id}/${row.container_id}`
  return (
    <InventoryCard
      name={row.data.name}
      icon={Container}
      metadata={row.host ?? row.connector_name}
      status={<StatusBadge>{row.stale ? 'Stale' : row.data.state}</StatusBadge>}
      onSubmit={(e) => {
        e.preventDefault()
        void action(path, 'PUT', { project, application })
      }}
    >
      {row.assignment === 'label' ? (
        <div className="min-w-0 text-sm">
          <p className="font-medium">
            {row.project} / {row.application}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Assigned by Docker labels
          </p>
        </div>
      ) : (
        <>
          <Field>
            <FieldLabel>
              <span>
                Project<span className="sr-only"> for {row.data.name}</span>
              </span>
            </FieldLabel>
            <SearchSelect
              required
              value={project}
              onChange={(e) => setProject(e.target.value)}
            >
              <option value="">Select project</option>
              {projects.map((p) => (
                <option key={p.slug} value={p.slug}>
                  {p.name}
                </option>
              ))}
            </SearchSelect>
          </Field>
          <Field>
            <FieldLabel>
              <span>
                Application slug
                <span className="sr-only"> for {row.data.name}</span>
              </span>
            </FieldLabel>
            <Input
              value={application}
              required
              pattern="[a-z0-9]+(-[a-z0-9]+)*"
              maxLength={100}
              onChange={(e) => setApplication(e.target.value)}
              placeholder="Application slug"
            />
          </Field>
          <div className="inventory-card-actions">
            <Button type="submit" disabled={row.stale}>
              Assign
            </Button>
            {row.assignment === 'manual' && (
              <Button
                type="button"
                onClick={() => {
                  void action(path, 'PUT', null)
                }}
              >
                Unassign
              </Button>
            )}
          </div>
        </>
      )}
    </InventoryCard>
  )
}

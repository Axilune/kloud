import { useEffect, useState } from 'react'
import { api, type Project } from './api'
import { ErrorMessage } from './components'
import { Button, Checkbox } from './components/ui/controls'
import {
  Field,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from './components/ui/field'

/** Lets the creator of a personal connection pick which projects may use it. */
export function ConnectionSharingFields({
  path,
  shared,
  onSaved,
}: {
  path: string
  shared: string[]
  onSaved: () => Promise<void>
}) {
  const [projects, setProjects] = useState<Project[]>([]),
    [selected, setSelected] = useState(shared),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false)
  useEffect(() => {
    void api<Project[]>('/projects')
      .then(setProjects)
      .catch((e) => setError(e.message))
  }, [])
  async function save() {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await api(path, 'PUT', { projects: selected })
      await onSaved()
      setMessage('Sharing saved.')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to save sharing')
    } finally {
      setBusy(false)
    }
  }
  return (
    <FieldSet className="gap-3" disabled={busy}>
      <FieldLegend variant="label">Share with projects</FieldLegend>
      <div className="grid gap-2 rounded-md border border-border p-3 sm:grid-cols-2">
        {projects.map((project) => (
          <Field key={project.slug} orientation="horizontal">
            <Checkbox
              aria-label={`Share with ${project.name}`}
              checked={selected.includes(project.slug)}
              onCheckedChange={(checked) =>
                setSelected(
                  checked === true
                    ? [...selected, project.slug]
                    : selected.filter((slug) => slug !== project.slug),
                )
              }
            />
            <FieldLabel>{project.name}</FieldLabel>
          </Field>
        ))}
      </div>
      <FieldDescription>
        You created this connection, so you decide who uses it. Anyone who can
        deploy in a selected project can deploy any repository this connection
        reaches. They never see its credentials. Apps that already use it keep
        working after you stop sharing; revoke the connection to stop them.
      </FieldDescription>
      <ErrorMessage message={error} />
      {message && (
        <p role="status" className="text-sm text-muted-foreground">
          {message}
        </p>
      )}
      <Button type="button" onClick={() => void save()}>
        Save sharing
      </Button>
    </FieldSet>
  )
}

import { SearchSelect } from './components/ui/search-select'
import { useConfirmation } from './components/ui/confirmation-dialog'
import { CardFieldset } from './components/ui/card'
import { Separator } from '@/components/ui/separator'
import {
  FieldGroup,
  Field,
  FieldLabel,
  FieldLegend,
} from '@/components/ui/field'
import { useEffect, useState } from 'react'
import { api } from './api'
import { useWorkspace } from './workspace'
import { ErrorMessage } from './components'
import { Button, Input, Checkbox } from './components/ui/controls'

interface Registry {
  id: string
  name: string
  server: string
  owner: string | null
}
export function RegistryConnectionsFields({
  project,
  service,
  value,
  onChange,
}: {
  project: string
  service: string
  value: string[]
  onChange: (ids: string[]) => void
}) {
  const { user } = useWorkspace()
  const { confirm, confirmationDialog } = useConfirmation()
  const base = `/projects/${project}/registry-connections`
  const [registries, setRegistries] = useState<Registry[]>([]),
    [adding, setAdding] = useState(false),
    [editing, setEditing] = useState<{
      id: string
      name: string
      username: string
      password: string
    }>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  async function refresh() {
    setRegistries(
      await api<Registry[]>(`${base}?service=${encodeURIComponent(service)}`),
    )
  }
  useEffect(() => {
    void refresh().catch((e) => setError(e.message))
  }, [project, service])
  async function run(fn: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Registry operation failed')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex min-w-0 flex-col gap-4 pt-4">
      {confirmationDialog}
      <Separator className="basis-full" />
      <h4 className="text-sm font-medium">Reusable registry connections</h4>
      <ErrorMessage message={error} />
      {registries.map((registry) => (
        <Field
          key={registry.id}
          orientation="horizontal"
          className="flex min-w-0 flex-wrap items-center gap-3"
        >
          <Checkbox
            aria-label={`Use registry ${registry.name}`}
            checked={value.includes(registry.id)}
            onCheckedChange={(checked) =>
              onChange(
                checked === true
                  ? [...value, registry.id]
                  : value.filter((id) => id !== registry.id),
              )
            }
          />
          <FieldLabel className="min-w-0 flex-1 break-words">
            {registry.name} · {registry.server} ·{' '}
            {registry.owner
              ? 'personal, reusable'
              : 'shared across authorized teams'}
          </FieldLabel>
          {(registry.owner ? registry.owner === user.id : user.admin) && (
            <Button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () =>
                  setEditing({
                    id: registry.id,
                    name: registry.name,
                    ...(await api<{ username: string; password: string }>(
                      `${base}/${registry.id}/secret`,
                    )),
                  }),
                )
              }
            >
              Change
            </Button>
          )}
          <Button
            type="button"
            disabled={busy}
            onClick={async () => {
              if (
                await confirm({
                  title: 'Revoke registry connection?',
                  description:
                    'Future deployments will stop using this connection. Serving apps keep running.',
                  actionLabel: 'Revoke connection',
                  variant: 'destructive',
                })
              )
                void run(async () => {
                  await api(`${base}/${registry.id}`, 'DELETE')
                  onChange(value.filter((id) => id !== registry.id))
                  await refresh()
                })
            }}
          >
            Revoke
          </Button>
        </Field>
      ))}
      {value
        .filter((id) => !registries.some((registry) => registry.id === id))
        .map((id) => (
          <p key={id} className="text-xs text-muted-foreground">
            Unavailable connection {id}. Remove it or select another authorized
            credential.{' '}
            <Button
              type="button"
              onClick={() => onChange(value.filter((item) => item !== id))}
            >
              Remove
            </Button>
          </p>
        ))}
      {editing && (
        <CardFieldset className="grid gap-4 md:grid-cols-2">
          <FieldLegend>Change {editing.name}</FieldLegend>
          <Field>
            <FieldLabel>Username</FieldLabel>
            <Input
              value={editing.username}
              onChange={(event) =>
                setEditing({ ...editing, username: event.target.value })
              }
            />
          </Field>
          <Field>
            <FieldLabel>Password / token</FieldLabel>
            <Input
              type="password"
              autoComplete="new-password"
              value={editing.password}
              onChange={(event) =>
                setEditing({ ...editing, password: event.target.value })
              }
            />
          </Field>
          <div className="flex gap-2">
            <Button
              type="button"
              disabled={busy || !editing.username || !editing.password}
              onClick={() =>
                void run(async () => {
                  const { id, username, password } = editing
                  await api(`${base}/${id}/secret`, 'PUT', {
                    username,
                    password,
                  })
                  setEditing(undefined)
                })
              }
            >
              Save
            </Button>
            <Button type="button" onClick={() => setEditing(undefined)}>
              Cancel
            </Button>
          </div>
        </CardFieldset>
      )}
      <Button type="button" onClick={() => setAdding(!adding)}>
        {adding ? 'Cancel' : 'Add reusable registry'}
      </Button>
      {adding && (
        <CardFieldset className="grid gap-4 md:grid-cols-2">
          <FieldLegend>New registry connection</FieldLegend>
          <Field>
            <FieldLabel>Name</FieldLabel>
            <Input data-registry-name />
          </Field>
          <Field>
            <FieldLabel>Server</FieldLabel>
            <Input data-registry-server placeholder="ghcr.io" />
          </Field>
          <Field>
            <FieldLabel>Username</FieldLabel>
            <Input data-registry-username />
          </Field>
          <Field>
            <FieldLabel>Password / token</FieldLabel>
            <Input
              data-registry-password
              type="password"
              autoComplete="new-password"
            />
          </Field>
          <Field>
            <FieldLabel>Ownership</FieldLabel>
            <SearchSelect data-registry-scope>
              <option value="personal">Personal</option>
              <option value="shared">
                Shared (organization administrators)
              </option>
            </SearchSelect>
          </Field>
          <Button
            type="button"
            disabled={busy}
            onClick={(event) => {
              const box = event.currentTarget.parentElement!
              const read = (key: string) =>
                (
                  box.querySelector(`[data-registry-${key}]`) as
                    HTMLInputElement | HTMLSelectElement
                ).value
              void run(async () => {
                const result = await api<{ id: string }>(base, 'POST', {
                  service,
                  name: read('name'),
                  server: read('server'),
                  username: read('username'),
                  password: read('password'),
                  scope: read('scope'),
                })
                ;(
                  box.querySelector(
                    '[data-registry-password]',
                  ) as HTMLInputElement
                ).value = ''
                await refresh()
                onChange([...value, result.id])
                setAdding(false)
              })
            }}
          >
            Save encrypted registry
          </Button>
        </CardFieldset>
      )}
      <p className="text-xs text-muted-foreground">
        Saved credentials can be reused across project teams through authorized
        app bindings. A personal owner must keep access to each consuming
        project. Removing that access, disabling the owner, or revoking the
        connection blocks future pulls without stopping the serving app.
      </p>
    </div>
  )
}

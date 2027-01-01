import { SearchSelect } from './components/ui/search-select'
import { useConfirmation } from './components/ui/confirmation-dialog'
import { CardHeader, CardTitle, CardContent } from '@/components/ui/card'
import { FieldGroup, FieldSet, Field, FieldLabel } from '@/components/ui/field'
import { Form } from '@/components/ui/form'
import { useState, type FormEvent } from 'react'
import { Download, RotateCcw } from 'lucide-react'
import { api, organizationApiPath } from './api'
import { ErrorMessage } from './components'
import { Card } from './components/ui/card'
import { Button, Input, Checkbox } from './components/ui/controls'

export interface Resource {
  id: string
  name: string
  slug: string
  connector_id: string
  state: string
  version: string
  permissions: Record<string, boolean>
}
export interface List {
  resources: Resource[]
  can_create: boolean
  can_restore: boolean
  can_destinations: boolean
  can_manage_access: boolean
}
export interface Destination {
  id: string
  name: string
  kind: 'disk' | 's3'
  connector_id: string
}
export interface Policy {
  id: string
  name: string
  enabled: boolean
  next_run: string
  config: any
}
export interface Detail {
  public?: { hostname: string; port: number } | null
  runtime?: {
    state: string
    health: string | null
    seen: string
    stale: boolean
  } | null
  jobs: {
    id: string
    kind: string
    state: string
    created: string
    log: string
    result: any
    has_import?: boolean
  }[]
  archives: {
    id: string
    state: string
    destination_name: string
    metadata: any
    created: string
  }[]
  policies: Policy[]
}
export interface Host {
  id: string
  name: string
  seen: string | null
}
/** Uploads a dump into a new database. */
export function ImportDatabase({
  project,
  hosts,
  onImported,
}: {
  project: string
  hosts: Host[]
  onImported: (id: string) => void
}) {
  const base = `/projects/${project}/databases`
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  async function importArchive(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget),
      file = form.get('archive') as File
    if (!file?.size) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch(organizationApiPath(`${base}/imports`), {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'content-type': 'application/octet-stream',
          'x-target-slug': String(form.get('slug')),
          'x-target-name': String(form.get('name')),
          'x-connector-id': String(form.get('connector')),
          'x-request-key': crypto.randomUUID(),
        },
        body: file,
      })
      const value = await response.json()
      if (!response.ok) throw new Error(value.error ?? 'Import failed')
      onImported(value.resource)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to import')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Form onSubmit={importArchive}>
        <FieldSet disabled={busy} className="grid gap-3 md:grid-cols-2">
          <Field>
            <FieldLabel>New database name</FieldLabel>
            <Input name="name" required />
          </Field>
          <Field>
            <FieldLabel>New resource slug</FieldLabel>
            <Input name="slug" required pattern="[a-z0-9]+(-[a-z0-9]+)*" />
          </Field>
          <DatabaseHost hosts={hosts ?? []} />
          <Field>
            <FieldLabel>Custom archive</FieldLabel>
            <Input type="file" name="archive" required accept=".dmp,.dump" />
          </Field>
          <Button>
            <Download data-icon="inline-start" />
            Import into new database
          </Button>
        </FieldSet>
      </Form>
      <ErrorMessage message={error} />
    </>
  )
}
export function DatabaseHost({
  hosts,
  defaultValue,
}: {
  hosts: Host[]
  defaultValue?: string
}) {
  return (
    <Field>
      <FieldLabel>Database host</FieldLabel>
      <SearchSelect name="connector" required defaultValue={defaultValue ?? ''}>
        <option value="">Select PostgreSQL-enabled host</option>
        {hosts.map((h) => (
          <option key={h.id} value={h.id}>
            {h.name}
          </option>
        ))}
      </SearchSelect>
    </Field>
  )
}
export function BackupDestination({
  base,
  hosts,
  onSaved,
}: {
  base: string
  hosts: Host[]
  onSaved: () => void
}) {
  const [kind, setKind] = useState('disk'),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    const f = new FormData(e.currentTarget)
    try {
      await api(`${base}/destinations`, 'POST', {
        name: f.get('name'),
        connector_id: f.get('connector'),
        config:
          kind === 'disk'
            ? { kind, root: f.get('root') }
            : {
                kind,
                endpoint: f.get('endpoint'),
                region: f.get('region'),
                bucket: f.get('bucket'),
                prefix: f.get('prefix'),
                accessKey: f.get('accessKey'),
                secretKey: f.get('secretKey'),
              },
      })
      onSaved()
      e.currentTarget?.reset()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to save destination')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card className="flex flex-col gap-3">
      <CardHeader>
        <CardTitle asChild>
          <h2 className="font-semibold">Add backup destination</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ErrorMessage message={error} />
        <Form onSubmit={save}>
          <FieldSet disabled={busy} className="grid gap-3 md:grid-cols-2">
            <Field>
              <FieldLabel>Name</FieldLabel>
              <Input name="name" required />
            </Field>
            <DatabaseHost hosts={hosts} />
            <Field>
              <FieldLabel>Storage</FieldLabel>
              <SearchSelect
                value={kind}
                onChange={(e) => setKind(e.target.value)}
              >
                <option value="disk">Host disk</option>
                <option value="s3">S3-compatible storage</option>
              </SearchSelect>
            </Field>
            {kind === 'disk' ? (
              <Field>
                <FieldLabel>
                  Existing directory under BACKUP_DISK_ROOT
                </FieldLabel>
                <Input
                  name="root"
                  required
                  placeholder="/var/lib/kloud/backups"
                />
              </Field>
            ) : (
              <>
                {[
                  'endpoint',
                  'region',
                  'bucket',
                  'prefix',
                  'accessKey',
                  'secretKey',
                ].map((k) => (
                  <Field key={k}>
                    <FieldLabel>{k}</FieldLabel>
                    <Input
                      name={k}
                      required
                      type={k === 'secretKey' ? 'password' : 'text'}
                      defaultValue={k === 'prefix' ? 'kloud' : undefined}
                    />
                  </Field>
                ))}
              </>
            )}
            <Button>Save encrypted destination</Button>
          </FieldSet>
        </Form>
      </CardContent>
    </Card>
  )
}
export function BackupPolicy({
  resource,
  base,
  destinations,
  onSaved,
}: {
  resource: Resource
  base: string
  destinations: Destination[]
  onSaved: () => void
}) {
  const [selected, setSelected] = useState<string[]>([]),
    [cron, setCron] = useState('0 2 * * *'),
    [enabled, setEnabled] = useState(false),
    [error, setError] = useState(''),
    [preview, setPreview] = useState<any>(null),
    [body, setBody] = useState<any>(null),
    [busy, setBusy] = useState(false)
  async function review(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    const f = new FormData(e.currentTarget)
    const value = {
      name: f.get('name'),
      cron,
      timezone: f.get('timezone'),
      enabled,
      destinations: selected.map((id) => ({
        destination: id,
        maxBytes: Number(f.get(`max-${id}`)),
        minimumPoints: Number(f.get(`minimum-${id}`)),
        reserveBytes: Number(f.get(`reserve-${id}`)),
      })),
    }
    try {
      const p = await api(
        `${base}/${resource.id}/policies/preview`,
        'POST',
        value,
      )
      setBody(value)
      setPreview(p)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to preview schedule')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card className="flex flex-col gap-3">
      <CardHeader>
        <CardTitle asChild>
          <h2 className="font-semibold">Configure backup policy</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ErrorMessage message={error} />
        <Form onSubmit={review} onChange={() => setPreview(null)}>
          <FieldSet disabled={busy} className="flex flex-col gap-3">
            <Field>
              <FieldLabel>Policy name</FieldLabel>
              <Input name="name" required />
            </Field>
            <Field>
              <FieldLabel>Schedule preset</FieldLabel>
              <SearchSelect onChange={(e) => setCron(e.target.value)}>
                <option value="0 2 * * *">Daily at 02:00</option>
                <option value="0 2 * * 0">Weekly Sunday at 02:00</option>
                <option value="0 2 1 * *">Monthly on day 1 at 02:00</option>
                <option value={cron}>Custom cron below</option>
              </SearchSelect>
            </Field>
            <Field>
              <FieldLabel>Cron</FieldLabel>
              <Input
                required
                value={cron}
                onChange={(e) => setCron(e.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel>Timezone</FieldLabel>
              <Input
                name="timezone"
                required
                defaultValue={Intl.DateTimeFormat().resolvedOptions().timeZone}
              />
            </Field>
            <Field orientation="horizontal" className="flex items-center gap-2">
              <Checkbox
                checked={enabled}
                onCheckedChange={(v) => {
                  setEnabled(v === true)
                  setPreview(null)
                }}
              />
              <FieldLabel>Enable scheduled backups</FieldLabel>
            </Field>
            {destinations.map((d) => (
              <FieldGroup
                key={d.id}
                className="rounded border border-border p-3 flex flex-col gap-2"
              >
                <Field
                  orientation="horizontal"
                  className="flex items-center gap-2"
                >
                  <Checkbox
                    checked={selected.includes(d.id)}
                    onCheckedChange={(v) => {
                      setSelected(
                        v
                          ? [...selected, d.id]
                          : selected.filter((x) => x !== d.id),
                      )
                      setPreview(null)
                    }}
                  />
                  <FieldLabel>
                    {d.name} ({d.kind})
                  </FieldLabel>
                </Field>
                {selected.includes(d.id) && (
                  <FieldGroup className="grid gap-3 md:grid-cols-3">
                    <Field>
                      <FieldLabel>Storage limit (bytes)</FieldLabel>
                      <Input
                        type="number"
                        name={`max-${d.id}`}
                        required
                        min={1}
                      />
                    </Field>
                    <Field>
                      <FieldLabel>Minimum restore points</FieldLabel>
                      <Input
                        type="number"
                        name={`minimum-${d.id}`}
                        required
                        min={1}
                      />
                    </Field>
                    <Field>
                      <FieldLabel>Free-space reserve (bytes)</FieldLabel>
                      <Input
                        type="number"
                        name={`reserve-${d.id}`}
                        required
                        min={0}
                      />
                    </Field>
                  </FieldGroup>
                )}
              </FieldGroup>
            ))}
            <p className="text-xs text-muted-foreground">
              Set explicit limits and minimum points for each destination.
              Minimum points are protected even when that prevents a backup
              under the storage cap. Use one disk destination, one S3
              destination, or both.
            </p>
            <Button disabled={!selected.length}>Review effective policy</Button>
          </FieldSet>
        </Form>
        {preview && (
          <div className="flex flex-col gap-2">
            <pre
              tabIndex={0}
              aria-label="Backup policy review"
              className="max-h-80 overflow-auto rounded-md border border-border bg-muted p-3 text-xs whitespace-pre-wrap break-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {JSON.stringify({ ...preview, enabled }, null, 2)}
            </pre>
            <Button
              disabled={busy}
              variant="primary"
              onClick={async () => {
                setBusy(true)
                void api(`${base}/${resource.id}/policies`, 'POST', body)
                  .then(() => {
                    onSaved()
                    setPreview(null)
                  })
                  .catch((e) => setError(e.message))
                  .finally(() => setBusy(false))
              }}
            >
              Confirm backup policy
            </Button>
            <Button onClick={() => setPreview(null)}>Cancel</Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
export function RestoreForm({
  base,
  source,
  archive,
  hosts,
  defaultHost,
  onSaved,
}: {
  base: string
  source: string
  archive: string
  hosts: Host[]
  defaultHost: string
  onSaved: (id: string) => void
}) {
  const { confirm: confirmAction, confirmationDialog } = useConfirmation()
  const [open, setOpen] = useState(false),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  async function restore(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    if (
      !(await confirmAction({
        title: 'Restore into a new database?',
        description:
          'The source and existing databases are unchanged. Application connection strings must be changed separately.',
        actionLabel: 'Queue restore',
      }))
    )
      return
    setBusy(true)
    try {
      const result = await api<{ resource: string }>(
        `${base}/${source}/restores`,
        'POST',
        {
          slug: f.get('slug'),
          name: f.get('name'),
          connector_id: f.get('connector'),
          version: '17.6',
          request_key: crypto.randomUUID(),
          archive,
        },
      )
      onSaved(result.resource)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Restore failed')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div>
      {confirmationDialog}
      <Button onClick={() => setOpen(!open)}>
        <RotateCcw data-icon="inline-start" />
        Restore into new database
      </Button>
      {open && (
        <Form onSubmit={restore}>
          <FieldSet disabled={busy} className="flex flex-col gap-2 mt-3">
            <Field>
              <FieldLabel>New name</FieldLabel>
              <Input name="name" required />
            </Field>
            <Field>
              <FieldLabel>New resource slug</FieldLabel>
              <Input name="slug" pattern="[a-z0-9]+(-[a-z0-9]+)*" required />
            </Field>
            <DatabaseHost hosts={hosts} defaultValue={defaultHost} />
            <ErrorMessage message={error} />
            <Button>Queue restore</Button>
          </FieldSet>
        </Form>
      )}
    </div>
  )
}

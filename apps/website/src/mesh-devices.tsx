import { SearchSelect } from './components/ui/search-select'
import { useState, type FormEvent } from 'react'
import { Download, Laptop, Plus, Trash2 } from 'lucide-react'
import QRCode from 'qrcode'
import { api } from './api'
import { ErrorMessage } from './components'
import { Badge } from './components/ui/badge'
import { Button, Input } from './components/ui/controls'
import { Card, CardContent, CardHeader, CardTitle } from './components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from './components/ui/dialog'
import { Field, FieldLabel } from './components/ui/field'
import { Form } from './components/ui/form'

export interface MeshDevice {
  id: string
  name: string
  address: string
  entry_connector: string
  seen: string | null
  post_quantum: boolean
}
interface Server {
  id: string
  name: string
  endpoint: string | null
}
type Act = (path: string, method: string, body?: unknown) => Promise<boolean>

export function DevicesCard({
  members,
  devices,
  dashboard,
  busy,
  act,
  onAdded,
}: {
  members: Server[]
  devices: MeshDevice[]
  // Where the dashboard answers inside the network, when it is shared.
  dashboard?: { id: string; address: string; error: string | null }
  busy: boolean
  act: Act
  onAdded: () => void
}) {
  const [created, setCreated] = useState<{
      name: string
      config: string
      qr: string
    }>(),
    [adding, setAdding] = useState(false),
    [error, setError] = useState('')
  const open = members.filter((member) => member.endpoint)
  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const element = e.currentTarget
    const form = new FormData(element),
      name = String(form.get('name')).trim()
    setAdding(true)
    setError('')
    try {
      const { config } = await api<{ config: string }>(
        '/mesh/devices',
        'POST',
        { name, entry_connector: form.get('entry') },
      )
      setCreated({
        name,
        config,
        qr: await QRCode.toDataURL(config, { width: 280, margin: 2 }),
      })
      element.reset()
      onAdded()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to add the device')
    } finally {
      setAdding(false)
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2>Your devices</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">
          Connect a laptop or phone with the WireGuard app. It can then use the
          shared services and the dashboard without either being open to the
          internet. Other traffic of the device does not go through Kloud.
        </p>
        <ErrorMessage message={error} />
        {devices.map((device) => (
          <div
            key={device.id}
            className="flex items-center justify-between gap-3 rounded-md border border-border p-3"
          >
            <div className="flex min-w-0 items-center gap-3">
              <Laptop className="size-4 shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <p className="font-medium">
                  {device.name}
                  <Badge variant="outline" className="ml-2">
                    {!device.seen
                      ? 'Never connected'
                      : Date.now() - Date.parse(device.seen) < 200000
                        ? 'Connected'
                        : `Last seen ${new Date(device.seen).toLocaleString()}`}
                  </Badge>
                </p>
                <p className="text-sm text-muted-foreground">
                  {device.address} through{' '}
                  {members.find((m) => m.id === device.entry_connector)?.name}
                  {!device.post_quantum &&
                    '. Add it again to protect it against future quantum computers as well.'}
                </p>
              </div>
            </div>
            <Button
              variant="ghost"
              size="icon"
              disabled={busy}
              aria-label={`Disconnect ${device.name}`}
              onClick={() => void act(`/mesh/devices/${device.id}`, 'DELETE')}
            >
              <Trash2 />
            </Button>
          </div>
        ))}
        {open.length ? (
          <Form
            onSubmit={add}
            className="grid gap-4 md:grid-cols-[1fr_1fr_auto] md:items-end"
          >
            <Field>
              <FieldLabel htmlFor="device-name">Device name</FieldLabel>
              <Input
                id="device-name"
                name="name"
                required
                maxLength={100}
                placeholder="My laptop"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="device-entry">Connects through</FieldLabel>
              <SearchSelect id="device-entry" name="entry" required>
                {open.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.name}
                  </option>
                ))}
              </SearchSelect>
            </Field>
            <Button disabled={busy || adding}>
              <Plus data-icon="inline-start" />
              Add device
            </Button>
          </Form>
        ) : (
          <p className="text-sm text-muted-foreground">
            Add a server with a public address to the network first. Its
            WireGuard port is the only one that has to be open.
          </p>
        )}
        <div className="flex flex-col gap-2 border-t border-border pt-4">
          <p className="font-medium">Dashboard</p>
          {dashboard ? (
            <>
              <p className="text-sm">
                Connected devices can open{' '}
                <a
                  className="underline"
                  href={`http://${dashboard.address}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  http://{dashboard.address}
                </a>
              </p>
              {dashboard.error && (
                <p className="text-sm text-destructive">{dashboard.error}</p>
              )}
              <Button
                variant="outline"
                className="self-start"
                disabled={busy}
                onClick={() =>
                  void act(`/mesh/services/${dashboard.id}`, 'DELETE')
                }
              >
                Stop sharing the dashboard
              </Button>
            </>
          ) : (
            members.length > 0 && (
              <Form
                className="grid gap-4 md:grid-cols-[1fr_auto] md:items-end"
                onSubmit={(e) => {
                  e.preventDefault()
                  void act('/mesh/services', 'POST', {
                    name: 'Kloud dashboard',
                    connector_id: new FormData(e.currentTarget).get('server'),
                    port: 8080,
                    target: { kind: 'dashboard', port: 8080 },
                  })
                }}
              >
                <Field>
                  <FieldLabel htmlFor="dashboard-server">
                    Kloud itself runs on
                  </FieldLabel>
                  <SearchSelect id="dashboard-server" name="server" required>
                    {members.map((member) => (
                      <option key={member.id} value={member.id}>
                        {member.name}
                      </option>
                    ))}
                  </SearchSelect>
                </Field>
                <Button variant="outline" disabled={busy}>
                  Share the dashboard
                </Button>
                <p className="text-[13px] text-muted-foreground md:col-span-2">
                  Gives the dashboard an address that only your servers and
                  devices can open.
                </p>
              </Form>
            )
          )}
        </div>
      </CardContent>
      <Dialog
        open={!!created}
        onOpenChange={(value) => {
          if (!value) setCreated(undefined)
        }}
      >
        <DialogContent>
          <DialogTitle>Connect {created?.name}</DialogTitle>
          <DialogDescription>
            In the WireGuard app, scan this code or import the file. It is shown
            only once and gives access to your network, so do not share it.
          </DialogDescription>
          {created && (
            <div className="flex flex-col items-center gap-4">
              <img src={created.qr} alt="WireGuard configuration code" />
              <Button asChild>
                <a
                  href={`data:text/plain;charset=utf-8,${encodeURIComponent(created.config)}`}
                  download="kloud.conf"
                >
                  <Download data-icon="inline-start" />
                  Download configuration
                </a>
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  )
}

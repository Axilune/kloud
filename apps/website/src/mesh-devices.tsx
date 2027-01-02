import { Download, Laptop } from 'lucide-react'
import QRCode from 'qrcode'
import { useState, type FormEvent } from 'react'
import { api } from './api'
import { ErrorMessage } from './components'
import { StateMark } from './components/state-mark'
import { Button, Input } from './components/ui/controls'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from './components/ui/dialog'
import { Field, FieldLabel } from './components/ui/field'
import { Form } from './components/ui/form'
import { SearchSelect } from './components/ui/search-select'
import { Nothing, Row, RowList, Section } from './page'
import { useAction } from './use-action'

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
/** WireGuard renews a connection that is used every two minutes. */
export const deviceConnected = (device: MeshDevice) =>
  !!device.seen && Date.now() - Date.parse(device.seen) < 200000

export const lastSeen = (device: MeshDevice) =>
  device.seen
    ? `last seen ${new Date(device.seen).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`
    : 'never connected'

export function DeviceList({
  members,
  devices,
  busy,
  onRemove,
}: {
  members: Server[]
  devices: MeshDevice[]
  busy: boolean
  onRemove: (device: MeshDevice) => void
}) {
  return (
    <Section
      title="Devices"
      description="Laptops and phones with the WireGuard app. They can use the shared services without these being open to the internet. Their other traffic does not go through Kloud."
    >
      {devices.length ? (
        <RowList>
          {devices.map((device) => {
            const connected = deviceConnected(device)
            return (
              <Row
                key={device.id}
                icon={
                  <Laptop
                    className="size-4 shrink-0 self-center text-dim"
                    aria-hidden="true"
                  />
                }
                title={device.name}
                detail={
                  <>
                    {device.address} through{' '}
                    {members.find((m) => m.id === device.entry_connector)?.name}
                    {!connected && `, ${lastSeen(device)}`}
                    {!device.post_quantum && (
                      <span className="block">
                        Add it again to protect it against future quantum
                        computers as well.
                      </span>
                    )}
                  </>
                }
              >
                <StateMark
                  state={connected ? 'done' : 'stopped'}
                  label={connected ? 'Connected' : 'Offline'}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  aria-label={`Remove ${device.name}`}
                  onClick={() => onRemove(device)}
                >
                  Remove
                </Button>
              </Row>
            )
          })}
        </RowList>
      ) : (
        <Nothing title="No device yet" />
      )}
    </Section>
  )
}

/** Asks for a name, and then shows the configuration a single time. */
export function AddDevice({
  members,
  onClose,
  onAdded,
}: {
  members: Server[]
  onClose: () => void
  onAdded: () => void
}) {
  const [created, setCreated] = useState<{
    name: string
    config: string
    qr: string
  }>()
  const { busy, error, run } = useAction(onAdded)
  const open = members.filter((member) => member.endpoint)
  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget),
      name = String(form.get('name')).trim()
    void run('add', async () => {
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
    })
  }
  return (
    <Dialog open onOpenChange={(value) => !value && !busy && onClose()}>
      <DialogContent>
        <DialogTitle>
          {created ? `Connect ${created.name}` : 'Add a device'}
        </DialogTitle>
        <DialogDescription>
          {created
            ? 'In the WireGuard app, scan this code or import the file. It is shown only once and gives access to your network, so do not share it.'
            : 'You get a code to scan or a file for the WireGuard app. It is shown only once.'}
        </DialogDescription>
        <ErrorMessage message={error} />
        {created ? (
          <div className="flex flex-col items-center gap-4">
            <img src={created.qr} alt="WireGuard configuration code" />
            <Button asChild variant="primary">
              <a
                href={`data:text/plain;charset=utf-8,${encodeURIComponent(created.config)}`}
                download="kloud.conf"
              >
                <Download aria-hidden="true" />
                Download configuration
              </a>
            </Button>
          </div>
        ) : open.length ? (
          <Form onSubmit={add}>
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
            <DialogFooter>
              <Button type="button" onClick={onClose}>
                Cancel
              </Button>
              <Button variant="primary" disabled={!!busy}>
                {busy ? 'Adding…' : 'Add device'}
              </Button>
            </DialogFooter>
          </Form>
        ) : (
          <p className="text-[13px] text-muted-foreground">
            Add a server with a public address to the network first. Its
            WireGuard port is the only one that has to be open.
          </p>
        )}
      </DialogContent>
    </Dialog>
  )
}

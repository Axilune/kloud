import { Globe, Lock } from 'lucide-react'
import { useState } from 'react'
import type { PublicAddresses } from '@kloud/protocol/addresses'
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
import { Field, FieldDescription, FieldLabel } from './components/ui/field'
import { Form } from './components/ui/form'
import { Row, RowList, Section } from './page'
import { useAction } from './use-action'
import { ago } from './workspace'

export interface ServerAddresses {
  public_addresses?: PublicAddresses | null
  dns_targets?: { ipv4?: string | null; ipv6?: string | null }
  private_addresses?: string[]
}
export function effectiveAddresses(server?: ServerAddresses) {
  return {
    ipv4:
      server?.dns_targets?.ipv4 || server?.public_addresses?.ipv4.address || '',
    ipv6:
      server?.dns_targets?.ipv6 || server?.public_addresses?.ipv6.address || '',
  }
}
const families = { ipv4: 'IPv4', ipv6: 'IPv6' } as const

export function ServerAddressDetails({
  server,
  editable = false,
  onSaved,
}: {
  server: ServerAddresses & { id: string }
  editable?: boolean
  onSaved?: () => void
}) {
  const [open, setOpen] = useState(false)
  const { busy, error, setError, run } = useAction(() => {
    setOpen(false)
    onSaved?.()
  })
  return (
    <Section
      title="Addresses"
      description="New DNS records point to these. Kloud cannot tell whether visitors get through from outside, and never changes existing records by itself."
      action={
        editable && (
          <Button
            size="sm"
            onClick={() => {
              setError('')
              setOpen(true)
            }}
          >
            Set another
          </Button>
        )
      }
    >
      <RowList>
        {(['ipv4', 'ipv6'] as const).map((family) => {
          const set = server.dns_targets?.[family]
          const found = server.public_addresses?.[family]
          const address = set || found?.address
          return (
            <Row
              key={family}
              icon={<Globe className="size-4 self-center text-dim" />}
              title={address || `No ${families[family]} address known`}
              detail={
                <>
                  {families[family]}
                  {set
                    ? `, set by hand${found?.address ? `. Kloud found ${found.address}` : ''}`
                    : found?.last_success &&
                      `, found ${ago(found.last_success)}`}
                  {found?.error && (
                    <span className="block text-dim">{found.error}</span>
                  )}
                </>
              }
            >
              {set ? (
                <StateMark state="done" label="Set by hand" />
              ) : found?.address ? (
                <StateMark
                  state={found.status === 'error' ? 'warning' : 'done'}
                  label={found.status === 'error' ? 'Not found again' : 'Found'}
                />
              ) : null}
            </Row>
          )
        })}
        {server.private_addresses?.map((address) => (
          <Row
            key={address}
            icon={<Lock className="size-4 self-center text-dim" />}
            title={address}
            detail="Private or VPN, entered by hand"
          />
        ))}
      </RowList>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>Addresses of this server</DialogTitle>
          <DialogDescription>
            Leave a field empty to use what Kloud finds.
          </DialogDescription>
          <Form
            onSubmit={(event) => {
              event.preventDefault()
              const form = new FormData(event.currentTarget)
              const text = (name: string) => String(form.get(name) || '').trim()
              void run('save', () =>
                api(`/connectors/${server.id}/addresses`, 'PUT', {
                  dns_targets: {
                    ipv4: text('ipv4') || null,
                    ipv6: text('ipv6') || null,
                  },
                  private_addresses: text('private')
                    .split(/[\s,]+/)
                    .filter(Boolean),
                }),
              )
            }}
          >
            {(['ipv4', 'ipv6'] as const).map((family) => (
              <Field key={family}>
                <FieldLabel>Public {families[family]}</FieldLabel>
                <Input
                  name={family}
                  spellCheck={false}
                  defaultValue={server.dns_targets?.[family] ?? ''}
                  placeholder={
                    server.public_addresses?.[family].address ??
                    'Nothing found yet'
                  }
                />
              </Field>
            ))}
            <Field>
              <FieldLabel>Private or VPN addresses</FieldLabel>
              <Input
                name="private"
                spellCheck={false}
                defaultValue={server.private_addresses?.join(', ') ?? ''}
              />
              <FieldDescription>Separated by commas.</FieldDescription>
            </Field>
            <ErrorMessage message={error} />
            <DialogFooter>
              <Button type="button" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button variant="primary" disabled={!!busy}>
                Save
              </Button>
            </DialogFooter>
          </Form>
        </DialogContent>
      </Dialog>
    </Section>
  )
}

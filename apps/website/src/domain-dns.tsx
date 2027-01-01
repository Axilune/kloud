import { useState } from 'react'
import { api } from './api'
import { matchingZone } from './cloudflare-links'
import { ErrorMessage, usePolling } from './components'
import { CopyButton } from './components/copy-button'
import { Button, Checkbox, Input } from './components/ui/controls'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from './components/ui/dialog'
import { Field, FieldLabel } from './components/ui/field'
import { Form } from './components/ui/form'
import { effectiveAddresses, type ServerAddresses } from './server-addresses'
import { useAction } from './use-action'

export type DnsStatus = Record<string, { status: string; address: string }>

/** The server moved, and the record Kloud made still leads to the old place. */
export function dnsMoved(server?: ServerAddresses, status?: DnsStatus) {
  const { ipv4, ipv6 } = effectiveAddresses(server)
  return (
    (!!status?.A?.address && !!ipv4 && status.A.address !== ipv4) ||
    (!!status?.AAAA?.address && !!ipv6 && status.AAAA.address !== ipv6)
  )
}

/** Shows the record a domain needs, and creates it where Kloud may. */
export function DnsDialog({
  project,
  path,
  hostname,
  server,
  onClose,
  onSaved,
}: {
  project: string
  path: string
  hostname: string
  server?: ServerAddresses & { name?: string }
  onClose: () => void
  onSaved: () => void
}) {
  const known = effectiveAddresses(server)
  const [ipv4, setIpv4] = useState(known.ipv4),
    [ipv6, setIpv6] = useState(known.ipv6),
    [both, setBoth] = useState(false)
  const { data } = usePolling<{ zones: { id: string; name: string }[] }>(
    `/projects/${project}/dns`,
  )
  const zone = matchingZone(data?.zones ?? [], hostname)
  const { busy, error, run } = useAction(onSaved)
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogTitle>DNS record of {hostname}</DialogTitle>
        <DialogDescription>
          {zone
            ? `Kloud can create this record in Cloudflare, in ${zone.name}. Records that already exist stay as they are.`
            : 'Create this record where you manage the domain. It can take a few minutes until everyone sees it.'}
        </DialogDescription>
        <Form
          onSubmit={(event) => {
            event.preventDefault()
            void run('create', async () => {
              for (const [type, address] of [
                ['A', ipv4],
                ['AAAA', both ? ipv6 : ''],
              ] as const)
                if (address)
                  await api(`${path}/dns`, 'POST', {
                    zone: zone!.id,
                    type,
                    address,
                  })
              onClose()
            })
          }}
        >
          <Field>
            <FieldLabel htmlFor="dns-name">Name</FieldLabel>
            <div className="flex gap-2">
              <Input id="dns-name" readOnly value={hostname} />
              <CopyButton text={hostname} label="Copy the name" />
            </div>
          </Field>
          <Field>
            <FieldLabel htmlFor="dns-v4">Type A, leads to</FieldLabel>
            <div className="flex gap-2">
              <Input
                id="dns-v4"
                value={ipv4}
                placeholder="The public IPv4 address of the server"
                onChange={(event) => setIpv4(event.target.value.trim())}
              />
              <CopyButton text={ipv4} label="Copy the address" />
            </div>
          </Field>
          {known.ipv6 && (
            <>
              <Field orientation="horizontal">
                <Checkbox
                  id="dns-both"
                  checked={both}
                  onCheckedChange={(value) => setBoth(value === true)}
                />
                <FieldLabel htmlFor="dns-both">
                  Also add IPv6 (only if visitors can reach it)
                </FieldLabel>
              </Field>
              {both && (
                <Field>
                  <FieldLabel htmlFor="dns-v6">Type AAAA, leads to</FieldLabel>
                  <div className="flex gap-2">
                    <Input
                      id="dns-v6"
                      value={ipv6}
                      onChange={(event) => setIpv6(event.target.value.trim())}
                    />
                    <CopyButton text={ipv6} label="Copy the IPv6 address" />
                  </div>
                </Field>
              )}
            </>
          )}
          <ErrorMessage message={error} />
          <DialogFooter>
            <Button type="button" onClick={onClose}>
              Close
            </Button>
            {zone && (
              <Button
                variant="primary"
                disabled={!!busy || (!ipv4 && !(both && ipv6))}
              >
                {busy ? 'Creating…' : 'Create in Cloudflare'}
              </Button>
            )}
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  )
}

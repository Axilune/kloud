import { Link } from '@tanstack/react-router'
import { Layers, Plus, Users } from 'lucide-react'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { api } from '../api'
import { CertificateDialog, day } from '../certificate-dialog'
import { matchingZone } from '../cloudflare-links'
import { ErrorMessage, useLive } from '../components'
import { CopyButton } from '../components/copy-button'
import { StateMark } from '../components/state-mark'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert'
import { Card } from '../components/ui/card'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { Button, Checkbox, Input } from '../components/ui/controls'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '../components/ui/field'
import { Form } from '../components/ui/form'
import { SearchSelect } from '../components/ui/search-select'
import { Columns, Facts, Nothing, Row, RowList, Section } from '../page'
import { useAction } from '../use-action'
import { randomLabel } from '../wildcard-names'

interface Wildcard {
  id: string
  name: string
  connector_id: string
  server: string
  zone_id: string | null
  uploaded: boolean
  issuer: string | null
  expires: string | null
  error: string | null
  ready: boolean
  used: number
  spaces: string[]
}
interface Answer {
  wildcards: Wildcard[]
  servers: { id: string; name: string; able: boolean; address: string | null }[]
  zones: { id: string; name: string }[]
  spaces: { id: string; name: string }[]
}

export function Wildcards({ header }: { header: HTMLElement | null }) {
  const [turn, setTurn] = useState(0)
  const changed = () => setTurn((n) => n + 1)
  const { data, error } = useLive<Answer>('/wildcards', turn)
  const { busy, error: failed, run } = useAction(changed)
  const { confirm, confirmationDialog } = useConfirmation()
  const [open, setOpen] = useState<{
    kind: 'add' | 'share' | 'certificate'
    id?: string
  }>()
  const shown = data?.wildcards.find((item) => item.id === open?.id)
  const close = () => setOpen(undefined)

  async function remove(item: Wildcard) {
    if (
      await confirm({
        title: `Remove *.${item.name}?`,
        description:
          'Kloud forgets it and its certificate. The DNS record stays, so remove it where your domain is managed.',
        actionLabel: 'Remove',
        variant: 'destructive',
      })
    )
      void run('remove', () => api(`/wildcards/${item.id}`, 'DELETE'))
  }
  async function unshare(item: Wildcard, space: Answer['spaces'][number]) {
    if (
      await confirm({
        title: `Stop sharing with ${space.name}?`,
        description: `Its apps can no longer get names below ${item.name}.`,
        actionLabel: 'Stop sharing',
        variant: 'destructive',
      })
    )
      void run('share', () =>
        api(`/wildcards/${item.id}/spaces`, 'PUT', {
          spaces: item.spaces.filter((id) => id !== space.id),
        }),
      )
  }
  return (
    <>
      {confirmationDialog}
      {header &&
        createPortal(
          <Button
            variant="primary"
            disabled={!data}
            onClick={() => setOpen({ kind: 'add' })}
          >
            <Plus aria-hidden="true" />
            Add wildcard domain
          </Button>,
          header,
        )}
      <ErrorMessage message={failed || error} />
      {data && !data.wildcards.length && (
        <Nothing title="No wildcard domain yet">
          <p className="max-w-[60ch] text-[13px] text-muted-foreground">
            Point every name below a domain at one server once. Apps then get a
            random name such as hq7mbk4t.apps.example.com with one click. All
            names share one certificate, so none of them shows up in the public
            lists of certificates that bots read.
          </p>
        </Nothing>
      )}
      {!!data?.wildcards.length && (
        <Columns
          side={
            !!data.spaces.length && (
              <Card className="gap-1">
                <p className="font-semibold">
                  For people you do not know well, use another domain
                </p>
                <p className="text-[13px] text-muted-foreground">
                  Sites below one domain can set cookies for each other.
                </p>
              </Card>
            )
          }
        >
          {data.wildcards.map((item) => (
            <WildcardCard
              key={item.id}
              item={item}
              answer={data}
              busy={!!busy}
              onShare={() => setOpen({ kind: 'share', id: item.id })}
              onUnshare={(space) => void unshare(item, space)}
              onCertificate={() =>
                setOpen({ kind: 'certificate', id: item.id })
              }
              onRenew={() =>
                void run('renew', () =>
                  api(`/wildcards/${item.id}/renew`, 'POST'),
                )
              }
              onRemove={() => void remove(item)}
            />
          ))}
        </Columns>
      )}
      {data && open?.kind === 'add' && (
        <AddWildcard answer={data} onClose={close} onSaved={changed} />
      )}
      {data && shown && open?.kind === 'share' && (
        <ShareWildcard
          wildcard={shown}
          spaces={data.spaces}
          onClose={close}
          onSaved={changed}
        />
      )}
      {shown && open?.kind === 'certificate' && (
        <CertificateDialog
          path={`/wildcards/${shown.id}`}
          hostname={`*.${shown.name}`}
          uploaded={
            shown.uploaded && shown.expires
              ? { issuer: shown.issuer ?? '', expires: shown.expires }
              : null
          }
          // Without a connected domain there is no free one to go back to.
          freeAgain={
            shown.zone_id
              ? () => api(`/wildcards/${shown.id}/renew`, 'POST')
              : null
          }
          onClose={close}
          onSaved={changed}
        />
      )}
    </>
  )
}

/** One wildcard domain: where it leads, and who may use names below it. */
function WildcardCard({
  item,
  answer,
  busy,
  onShare,
  onUnshare,
  onCertificate,
  onRenew,
  onRemove,
}: {
  item: Wildcard
  answer: Answer
  busy: boolean
  onShare: () => void
  onUnshare: (space: Answer['spaces'][number]) => void
  onCertificate: () => void
  onRenew: () => void
  onRemove: () => void
}) {
  const [example] = useState(randomLabel)
  const server = answer.servers.find((row) => row.id === item.connector_id)
  const sharing = answer.spaces.filter((space) =>
    item.spaces.includes(space.id),
  )
  const broken = !!item.error || !item.zone_id
  return (
    <section aria-label={`*.${item.name}`} className="flex flex-col gap-7">
      <Section
        title={`*.${item.name}`}
        description="Any app can get a name below it at once, without waiting for DNS or a certificate."
        action={
          <StateMark
            state={item.ready ? 'done' : broken ? 'failed' : 'deploying'}
            label={
              item.ready ? 'Works' : broken ? 'No certificate' : 'Being set up'
            }
          />
        }
      >
        <Card>
          {item.error && (
            <p className="text-[13px] break-words text-status-danger">
              {item.error}
            </p>
          )}
          <Facts
            items={[
              [
                'Visitors arrive at',
                <>
                  <Link
                    to="/servers/$serverId"
                    params={{ serverId: item.connector_id }}
                    className="text-primary hover:underline"
                  >
                    {item.server}
                  </Link>
                  {server?.address && `, ${server.address}`}
                </>,
              ],
              [
                'DNS',
                item.zone_id
                  ? 'In Cloudflare, connected'
                  : 'Managed somewhere else',
              ],
              [
                'Certificate',
                item.expires
                  ? item.uploaded
                    ? `Yours from ${item.issuer}, until ${day(item.expires)}. Upload the next one before then`
                    : `One for all names, until ${day(item.expires)}. It renews itself`
                  : item.zone_id
                    ? 'Kloud is getting it. This takes a few minutes'
                    : 'Upload one, because the domain is not connected',
              ],
              ['Addresses that use it', item.used],
              [
                'Names look like',
                <span className="font-mono text-[12.5px] [overflow-wrap:anywhere]">
                  {example}.{item.name}
                </span>,
              ],
            ]}
          />
          <div className="flex flex-wrap gap-2">
            {!!answer.spaces.length && (
              <Button onClick={onShare}>Share with a space</Button>
            )}
            <Button onClick={onCertificate}>Certificate</Button>
            {item.error && item.zone_id && (
              <Button disabled={busy} onClick={onRenew}>
                Try again
              </Button>
            )}
            <Button
              variant="destructive"
              disabled={busy}
              aria-label={`Remove *.${item.name}`}
              onClick={onRemove}
            >
              Remove
            </Button>
          </div>
        </Card>
      </Section>
      <Section title="Who can use it">
        <RowList>
          <Row
            icon={
              <Layers
                className="size-4 shrink-0 self-center text-dim"
                aria-hidden="true"
              />
            }
            title="Your own projects"
            detail="Always"
          />
          {sharing.map((space) => (
            <Row
              key={space.id}
              icon={
                <Users
                  className="size-4 shrink-0 self-center text-dim"
                  aria-hidden="true"
                />
              }
              title={space.name}
              detail="Can give their apps names below it"
            >
              <Button
                size="sm"
                disabled={busy}
                aria-label={`Stop sharing with ${space.name}`}
                onClick={() => onUnshare(space)}
              >
                Stop sharing
              </Button>
            </Row>
          ))}
        </RowList>
      </Section>
    </section>
  )
}

function AddWildcard({
  answer,
  onClose,
  onSaved,
}: {
  answer: Answer
  onClose: () => void
  onSaved: () => void
}) {
  const { busy, error, setError, run } = useAction(onSaved)
  const able = answer.servers.filter((item) => item.able)
  const [name, setName] = useState('')
  const [server, setServer] = useState(able[0]?.id ?? '')
  const [record, setRecord] = useState(true)
  const base = name.trim().toLowerCase().replace(/^\*\./, '')
  const zone = matchingZone(answer.zones, base)
  const address = answer.servers.find((item) => item.id === server)?.address
  const complete = /^[^.]+(\.[^.]+)+$/.test(base)
  return (
    <Dialog open onOpenChange={(value) => !value && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogTitle>Add wildcard domain</DialogTitle>
        <DialogDescription>
          Use a part of its own, such as apps.example.com. Names that you typed
          yourself elsewhere on the domain then stay as they are.
        </DialogDescription>
        <Form
          onChange={() => error && setError('')}
          onSubmit={(event) => {
            event.preventDefault()
            void run('add', async () => {
              await api('/wildcards', 'POST', {
                name: base,
                connector_id: server,
                zone: zone?.id ?? null,
                record: !!zone && record,
              })
              onClose()
            })
          }}
        >
          <Field>
            <FieldLabel>Domain</FieldLabel>
            <Input
              required
              autoFocus
              autoComplete="off"
              spellCheck={false}
              placeholder="apps.example.com"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            <FieldDescription>
              {zone
                ? `Kloud gets a certificate for *.${base} through your Cloudflare connection, and renews it.`
                : complete
                  ? 'This domain is not connected with Cloudflare, so you upload a wildcard certificate for it after this.'
                  : 'Without the star.'}
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel>Server where visitors arrive</FieldLabel>
            <SearchSelect
              required
              value={server}
              onChange={(event) => setServer(event.target.value)}
            >
              {!able.length && <option value="">No server available</option>}
              {able.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </SearchSelect>
            <FieldDescription>
              It needs ports 80 and 443 open. Apps on other servers work too, if
              both are in the private network.
              {able.length < answer.servers.length &&
                ' Servers with an older connector are not in this list.'}
            </FieldDescription>
          </Field>
          {zone ? (
            <Field orientation="horizontal">
              <Checkbox
                id="wildcard-record"
                checked={record}
                onCheckedChange={(value) => setRecord(value === true)}
              />
              <FieldLabel htmlFor="wildcard-record">
                Create the DNS record in Cloudflare
              </FieldLabel>
            </Field>
          ) : null}
          {complete && (!zone || !record) && (
            <Alert>
              <AlertTitle>Add this DNS record where you manage it</AlertTitle>
              <AlertDescription>
                <p>
                  Type A, name <code>*.{base}</code>, leading to{' '}
                  {address ? (
                    <span className="inline-flex items-center gap-1">
                      <code>{address}</code>
                      <CopyButton text={address} label="Copy the address" />
                    </span>
                  ) : (
                    'the public address of the server'
                  )}
                </p>
              </AlertDescription>
            </Alert>
          )}
          <ErrorMessage message={error} />
          <DialogFooter>
            <Button type="button" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!!busy || !server}>
              {busy ? 'Adding…' : 'Add wildcard domain'}
            </Button>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  )
}

function ShareWildcard({
  wildcard,
  spaces,
  onClose,
  onSaved,
}: {
  wildcard: Wildcard
  spaces: Answer['spaces']
  onClose: () => void
  onSaved: () => void
}) {
  const { busy, error, run } = useAction(onSaved)
  const [chosen, setChosen] = useState(wildcard.spaces)
  return (
    <Dialog open onOpenChange={(value) => !value && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogTitle>Share *.{wildcard.name}</DialogTitle>
        <DialogDescription>
          Your own projects can always use it. People in the spaces you choose
          can give their apps names below it too, if they may use{' '}
          {wildcard.server}.
        </DialogDescription>
        <Form
          onSubmit={(event) => {
            event.preventDefault()
            void run('share', async () => {
              await api(`/wildcards/${wildcard.id}/spaces`, 'PUT', {
                spaces: chosen,
              })
              onClose()
            })
          }}
        >
          <div className="flex flex-col gap-3">
            {spaces.map((space) => (
              <Field key={space.id} orientation="horizontal">
                <Checkbox
                  id={`share-${space.id}`}
                  checked={chosen.includes(space.id)}
                  onCheckedChange={(value) =>
                    setChosen(
                      value === true
                        ? [...chosen, space.id]
                        : chosen.filter((id) => id !== space.id),
                    )
                  }
                />
                <FieldLabel htmlFor={`share-${space.id}`}>
                  {space.name}
                </FieldLabel>
              </Field>
            ))}
          </div>
          <p className="text-[13px] text-muted-foreground">
            Sites below one domain can set cookies for each other. For people
            you do not know well, use a wildcard domain of their own.
          </p>
          <ErrorMessage message={error} />
          <DialogFooter>
            <Button type="button" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!!busy}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  )
}

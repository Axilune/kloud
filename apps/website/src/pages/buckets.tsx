/** Buckets and access keys of S3 storage, and how programs connect to it. */
import { Link } from '@tanstack/react-router'
import { ExternalLink, Eye, KeyRound, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { parseEnvironment } from '@kloud/protocol/environment'
import type { Domain, PlatformConfig } from '@kloud/protocol/platform'
import {
  s3Networks,
  s3Ports,
  s3Region,
  s3Update,
  type S3Overview,
} from '@kloud/protocol/buckets'
import { api } from '../api'
import { bytes, ErrorMessage, useLive } from '../components'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { Button, Checkbox, Input } from '../components/ui/controls'
import { CopyButton } from '../components/copy-button'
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table'
import { Callout } from '../components/callout'
import { StateMark } from '../components/state-mark'
import { Card, TableCard } from '../components/ui/card'
import { Columns, Facts, Nothing, Section } from '../page'
import { useAction } from '../use-action'
import { Secret } from './database'

type Bucket = S3Overview['buckets'][number]
type Key = S3Overview['keys'][number]
const files = (count: number) =>
  `${count.toLocaleString()} ${count === 1 ? 'file' : 'files'}`
const ability = ({ access, custom }: Key) =>
  custom
    ? 'Rules that were set outside Kloud'
    : !access
      ? 'Everything, like the main login'
      : access.write
        ? 'Read, add and delete files'
        : 'Only read files'

export function Buckets({
  base,
  source,
  reveal,
}: {
  base: string
  source?: PlatformConfig['source']
  reveal: boolean
}) {
  const path = `${base}/s3`
  const [turn, setTurn] = useState(0)
  const { data, error } = useLive<S3Overview>(path, turn)
  const refresh = () => setTurn((n) => n + 1)
  const action = useAction(refresh)
  const { confirm, confirmationDialog } = useConfirmation()
  const [dialog, setDialog] = useState<'bucket' | 'key' | Bucket>()
  const close = () => {
    setDialog(undefined)
    refresh()
  }
  const newer = s3Update(source)
  async function setPublic(bucket: Bucket) {
    const open = bucket.access !== 'private'
    if (
      await confirm(
        open
          ? {
              title: `Make ${bucket.name} private?`,
              description:
                'Links to its files stop working for everyone without a key.',
              actionLabel: 'Make it private',
            }
          : {
              title: `Make ${bucket.name} public?`,
              description:
                'Anyone who knows the address of a file can open it, without a key. They cannot see a list of the files, add any or delete them.',
              actionLabel: 'Make it public',
            },
      )
    )
      await action.run('access', () =>
        api(`${path}/buckets/${bucket.name}`, 'PUT', { public: !open }),
      )
  }
  async function removeKey(key: Key) {
    if (
      await confirm({
        title: `Delete the key ${key.name || key.id}?`,
        description:
          'Programs that use it lose access right away. The files stay.',
        actionLabel: 'Delete key',
        variant: 'destructive',
      })
    )
      await action.run('key', () => api(`${path}/keys/${key.id}`, 'DELETE'))
  }
  return (
    <>
      {confirmationDialog}
      <ErrorMessage message={action.error || error} />
      {newer && (
        <p role="status" className="max-w-[72ch] text-[13px] text-dim">
          A newer version is available. To update, enter{' '}
          <code className="break-all">{newer}</code> as the image under
          Settings, then deploy.
        </p>
      )}
      <Section
        title="Buckets"
        description={
          <>
            Sizes are counted every few minutes.
            {data?.disk &&
              ` The disk has ${bytes(data.disk.free)} of ${bytes(data.disk.total)} free.`}
          </>
        }
        action={
          data && (
            <Button variant="primary" onClick={() => setDialog('bucket')}>
              <Plus aria-hidden="true" />
              New bucket
            </Button>
          )
        }
      >
        {data && !data.buckets.length && <Nothing title="No buckets yet" />}
        {!!data?.buckets.length && (
          <TableCard>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Bucket</TableHead>
                  <TableHead>Who can read it</TableHead>
                  <TableHead className="text-right">Files</TableHead>
                  <TableHead className="text-right">Size</TableHead>
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.buckets.map((bucket) => (
                  <TableRow key={bucket.name}>
                    <TableCell className="min-w-36 font-semibold break-all whitespace-normal">
                      {bucket.name}
                    </TableCell>
                    <TableCell>
                      {bucket.deleting ? (
                        <StateMark
                          state="deploying"
                          label="Being deleted, with its files"
                        />
                      ) : bucket.access === 'public' ? (
                        <StateMark
                          state="warning"
                          label="Anyone with the address"
                        />
                      ) : bucket.access === 'custom' ? (
                        <StateMark state="warning" label="Has its own rules" />
                      ) : (
                        <StateMark
                          state="done"
                          label="Only with a key"
                          className="text-foreground"
                        />
                      )}
                    </TableCell>
                    <TableCell className="text-right text-muted-foreground">
                      {bucket.files.toLocaleString()}
                    </TableCell>
                    <TableCell className="text-right text-muted-foreground">
                      {bytes(bucket.bytes)}
                    </TableCell>
                    <TableCell>
                      {!bucket.deleting && (
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            size="sm"
                            disabled={!!action.busy}
                            aria-label={`Make ${bucket.name} ${bucket.access === 'private' ? 'public' : 'private'}`}
                            onClick={() => void setPublic(bucket)}
                          >
                            {bucket.access === 'private'
                              ? 'Make public'
                              : 'Make private'}
                          </Button>
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            title="Delete"
                            aria-label={`Delete ${bucket.name}`}
                            disabled={!!action.busy}
                            onClick={() => setDialog(bucket)}
                          >
                            <Trash2 aria-hidden="true" />
                          </Button>
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableCard>
        )}
      </Section>
      <Section
        title="Access keys"
        description="Give each program its own key, for only the buckets it needs."
        action={
          data &&
          reveal && (
            <Button onClick={() => setDialog('key')}>
              <KeyRound aria-hidden="true" />
              New key
            </Button>
          )
        }
      >
        {data && !data.keys.length && <Nothing title="No access keys yet" />}
        {!!data?.keys.length && (
          <TableCard>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>For</TableHead>
                  <TableHead>Can</TableHead>
                  <TableHead>Buckets</TableHead>
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.keys.map((key) => (
                  <TableRow key={key.id}>
                    <TableCell className="min-w-36 whitespace-normal">
                      <div className="font-semibold break-words">
                        {key.name || key.id}
                      </div>
                      <code className="text-[12.5px] break-all text-muted-foreground">
                        {key.id}
                      </code>
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {ability(key)}
                    </TableCell>
                    <TableCell className="min-w-32 break-words whitespace-normal text-muted-foreground">
                      {!key.custom &&
                        (key.access?.buckets?.join(', ') ?? 'All')}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        size="sm"
                        variant="destructive"
                        aria-label={`Delete the key ${key.name || key.id}`}
                        disabled={!!action.busy}
                        onClick={() => void removeKey(key)}
                      >
                        Delete
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableCard>
        )}
      </Section>
      {data && (
        <Callout tone="warning" title="Kloud does not back up these files">
          Keep a copy of what you cannot lose somewhere else.
        </Callout>
      )}
      {dialog === 'bucket' && <NewBucket path={path} onClose={close} />}
      {dialog === 'key' && data && (
        <NewKey path={path} buckets={data.buckets} onClose={close} />
      )}
      {typeof dialog === 'object' && (
        <DeleteBucket path={path} bucket={dialog} onClose={close} />
      )}
    </>
  )
}

function NewBucket({ path, onClose }: { path: string; onClose: () => void }) {
  const [name, setName] = useState('')
  const { busy, error, run } = useAction(onClose)
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>New bucket</DialogTitle>
        <DialogDescription>
          Only programs with a key can open it, until you make it public.
        </DialogDescription>
        <Form
          onSubmit={(event) => {
            event.preventDefault()
            void run('save', () => api(`${path}/buckets`, 'POST', { name }))
          }}
        >
          <Field>
            <FieldLabel>Name</FieldLabel>
            <Input
              required
              autoFocus
              autoComplete="off"
              spellCheck={false}
              minLength={3}
              maxLength={63}
              placeholder="photos"
              value={name}
              onChange={(event) =>
                setName(event.target.value.toLowerCase().replace(/[ _]/g, '-'))
              }
            />
            <FieldDescription>
              3 to 63 lowercase letters, numbers and dashes. It cannot be
              changed later.
            </FieldDescription>
          </Field>
          <ErrorMessage message={error} />
          <DialogFooter>
            <Button type="button" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!!busy}>
              Create
            </Button>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  )
}

function DeleteBucket({
  path,
  bucket,
  onClose,
}: {
  path: string
  bucket: Bucket
  onClose: () => void
}) {
  const [typed, setTyped] = useState('')
  const { busy, error, run } = useAction(onClose)
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>Delete {bucket.name}?</DialogTitle>
        <DialogDescription>
          {bucket.files
            ? `It has ${files(bucket.files)} (${bytes(bucket.bytes)}).`
            : 'It looked empty when Kloud last counted.'}{' '}
          Every file in it is deleted too. This cannot be undone.
        </DialogDescription>
        <Form
          onSubmit={(event) => {
            event.preventDefault()
            void run('delete', () =>
              api(`${path}/buckets/${bucket.name}?files=true`, 'DELETE'),
            )
          }}
        >
          <Field>
            <FieldLabel>Type {bucket.name} to delete it</FieldLabel>
            <Input
              required
              autoFocus
              autoComplete="off"
              spellCheck={false}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
          </Field>
          <ErrorMessage message={error} />
          <DialogFooter>
            <Button type="button" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={!!busy || typed !== bucket.name}
            >
              {busy ? 'Deleting…' : 'Delete bucket and files'}
            </Button>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  )
}

function NewKey({
  path,
  buckets,
  onClose,
}: {
  path: string
  buckets: Bucket[]
  onClose: () => void
}) {
  const [name, setName] = useState(''),
    [write, setWrite] = useState(true),
    [all, setAll] = useState(!buckets.length),
    [chosen, setChosen] = useState<string[]>(
      buckets.length === 1 ? [buckets[0]!.name] : [],
    ),
    [made, setMade] = useState<{ id: string; secret: string }>()
  const { busy, error, run } = useAction(() => {})
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>{made ? `Key for ${name}` : 'New access key'}</DialogTitle>
        <DialogDescription>
          {made
            ? 'Copy both now. Kloud does not keep the secret key, so it cannot be shown again.'
            : 'For one program. It can never create or delete buckets, or make them public.'}
        </DialogDescription>
        {made ? (
          <div className="flex flex-col gap-4">
            <Field>
              <span className="text-sm font-medium">Access key</span>
              <Plain value={made.id} what="access key" />
            </Field>
            <Field>
              <span className="text-sm font-medium">Secret key</span>
              <Secret value={made.secret} what="secret key" />
            </Field>
            <DialogFooter>
              <Button variant="primary" onClick={onClose}>
                Done
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <Form
            onSubmit={(event) => {
              event.preventDefault()
              void run('save', async () =>
                setMade(
                  await api<{ id: string; secret: string }>(
                    `${path}/keys`,
                    'POST',
                    {
                      name: name.trim(),
                      buckets: all ? null : chosen,
                      write,
                    },
                  ),
                ),
              )
            }}
          >
            <Field>
              <FieldLabel>What is it for?</FieldLabel>
              <Input
                required
                autoFocus
                autoComplete="off"
                maxLength={60}
                placeholder="My website"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel>It can</FieldLabel>
              <SearchSelect
                value={write ? 'write' : 'read'}
                onChange={(event) => setWrite(event.target.value === 'write')}
              >
                <option value="write">Read, add and delete files</option>
                <option value="read">Only read files</option>
              </SearchSelect>
            </Field>
            <Field>
              <FieldLabel>In</FieldLabel>
              <SearchSelect
                value={all ? 'all' : 'some'}
                onChange={(event) => setAll(event.target.value === 'all')}
              >
                {!!buckets.length && (
                  <option value="some">Only these buckets</option>
                )}
                <option value="all">All buckets, also later ones</option>
              </SearchSelect>
            </Field>
            {!all && (
              <div className="flex max-h-56 flex-col gap-1 overflow-y-auto">
                {buckets.map((bucket) => (
                  <Field
                    key={bucket.name}
                    orientation="horizontal"
                    className="min-h-7"
                  >
                    <Checkbox
                      checked={chosen.includes(bucket.name)}
                      onCheckedChange={(on) =>
                        setChosen((old) =>
                          on
                            ? [...old, bucket.name]
                            : old.filter((item) => item !== bucket.name),
                        )
                      }
                    />
                    <FieldLabel className="min-w-0 break-all">
                      {bucket.name}
                    </FieldLabel>
                  </Field>
                ))}
              </div>
            )}
            <ErrorMessage message={error} />
            <DialogFooter>
              <Button type="button" onClick={onClose}>
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={!!busy || (!all && !chosen.length)}
              >
                Create key
              </Button>
            </DialogFooter>
          </Form>
        )}
      </DialogContent>
    </Dialog>
  )
}

/** Something to copy that is no secret. */
function Plain({ value, what }: { value: string; what: string }) {
  const [error, setError] = useState('')
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-4 py-2.5">
        <code className="min-w-0 flex-1 text-[13px] break-all">{value}</code>
        <CopyButton
          variant="secondary"
          text={value}
          label={`Copy ${what}`}
          onError={setError}
        >
          Copy
        </CopyButton>
      </div>
      <ErrorMessage message={error} />
    </>
  )
}

export function S3Connect({
  base,
  container,
  networks,
  revision,
  reveal,
}: {
  base: string
  container: string
  networks: string[]
  revision: string
  reveal: boolean
}) {
  const { data: domains, error } = useLive<{ id: string; config: Domain }[]>(
    `${base}/domains`,
  )
  const [login, setLogin] = useState<{ user: string; password: string }>()
  const action = useAction(() => {})
  const at = (port: number) =>
    (domains ?? [])
      .filter((item) => item.config.port === port)
      .map(
        ({ config }) =>
          `${config.https ? 'https' : 'http'}://${config.hostname}`,
      )
  const outside = at(s3Ports.files),
    consoles = at(s3Ports.console)
  const shared = s3Networks(networks)
  const link = (to: string, text: string) => (
    <Link
      to="."
      search={{ tab: to } as never}
      className="text-primary hover:underline"
    >
      {text}
    </Link>
  )
  const inside = `http://${container}:${s3Ports.files}`
  const endpoint = outside[0] ?? inside
  const side = (
    <Section title="Web console">
      <Card>
        <p className="text-[13px] text-muted-foreground">
          A page of the storage itself, to browse files and change everything
          else.
        </p>
        {consoles.map((address) => (
          <Button key={address} asChild className="self-start">
            <a href={address} target="_blank" rel="noreferrer">
              <ExternalLink aria-hidden="true" />
              Open {new URL(address).hostname}
            </a>
          </Button>
        ))}
        {domains && !consoles.length && (
          <p className="text-[13px] text-muted-foreground">
            Not reachable. Add a domain under {link('domains', 'Domains')} and
            choose Web console to open it.
          </p>
        )}
        {reveal && (
          <>
            <div className="border-t border-border pt-4">
              <h3 className="font-semibold">The main login</h3>
              <p className="mt-1 text-[13px] text-muted-foreground">
                It can do everything, so use a key from Buckets in your
                programs. You need it only for the web console.
              </p>
            </div>
            {login ? (
              <>
                <Field>
                  <span className="text-sm font-medium">Username</span>
                  <Plain value={login.user} what="username" />
                </Field>
                <Field>
                  <span className="text-sm font-medium">Password</span>
                  <Secret value={login.password} what="password" />
                </Field>
              </>
            ) : (
              <Button
                className="self-start"
                disabled={!!action.busy}
                onClick={() =>
                  void action.run('login', async () => {
                    const { text } = await api<{ text: string }>(
                      `${base}/variables/${revision}`,
                    )
                    const values = parseEnvironment(text)
                    setLogin({
                      user: values.MINIO_ROOT_USER ?? '',
                      password: values.MINIO_ROOT_PASSWORD ?? '',
                    })
                  })
                }
              >
                <Eye aria-hidden="true" />
                Get the main login
              </Button>
            )}
          </>
        )}
      </Card>
    </Section>
  )
  return (
    <>
      <ErrorMessage message={error || action.error} />
      <Columns side={side}>
        <Section
          title="What programs ask for"
          description="The names differ a little between programs."
          action={
            domains && (
              <CopyButton
                variant="secondary"
                size="sm"
                label="Copy as .env"
                onError={action.setError}
                text={[
                  `S3_ENDPOINT=${endpoint}`,
                  `S3_REGION=${s3Region}`,
                  'S3_BUCKET=',
                  'S3_ACCESS_KEY_ID=',
                  'S3_SECRET_ACCESS_KEY=',
                  'S3_FORCE_PATH_STYLE=true',
                ].join('\n')}
              >
                Copy as .env
              </CopyButton>
            )
          }
        >
          <Card>
            <Facts
              items={[
                !!domains && [
                  'Endpoint',
                  <code key="endpoint" className="break-all">
                    {endpoint}
                  </code>,
                ],
                ['Region', <code key="region">{s3Region}</code>],
                ['Bucket', link('buckets', 'One from Buckets')],
                [
                  'Access key and secret',
                  link('buckets', 'A key of its own for each program'),
                ],
                ['Path style', 'On'],
              ]}
            />
          </Card>
        </Section>
        <Section
          title="From your other apps"
          description="For apps on the same server. The traffic never leaves it."
        >
          <Plain value={inside} what="address for other apps" />
          {!!shared.length && (
            <p className="text-[13px] text-muted-foreground">
              Add the network <code>{shared.join(', ')}</code> under Settings of
              the app that connects.
            </p>
          )}
        </Section>
        <Section title="From the internet">
          {outside.map((address) => (
            <Plain key={address} value={address} what="public address" />
          ))}
          {domains && !outside.length && (
            <p className="max-w-[72ch] text-[13px] text-muted-foreground">
              Not reachable. Add a domain for the files under{' '}
              {link('domains', 'Domains')}, for public files, links that expire
              and servers elsewhere.
            </p>
          )}
        </Section>
        {outside[0] && (
          <Section
            title="A public file"
            description="Anyone can open a file in a public bucket like this, without a key. Links that expire need this address too."
          >
            <Plain
              value={`${outside[0]}/bucket/file`}
              what="address of a public file"
            />
          </Section>
        )}
      </Columns>
    </>
  )
}

import { Download } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, organizationApiPath } from '../api'
import { bytes, ErrorMessage, useLive } from '../components'
import { CopyButton } from '../components/copy-button'
import { StateMark } from '../components/state-mark'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert'
import { Button, Checkbox, Input } from '../components/ui/controls'
import { DialogFooter } from '../components/ui/dialog'
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from '../components/ui/field'
import { Form } from '../components/ui/form'
import { Switch } from '../components/ui/switch'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table'
import { Badge } from '../components/ui/badge'
import { Callout } from '../components/callout'
import { SettingRow } from '../components/setting-row'
import { Columns, Nothing, Section } from '../page'
import { Card, TableCard } from '../components/ui/card'
import { useAction } from '../use-action'
import { Modal, storageFields } from './database-backups'

interface Settings {
  enabled: boolean
  encrypted: boolean
  time: string
  timezone: string
  keep: number
  servers: string[]
  s3: { endpoint: string; bucket: string } | null
  next_run: string
}
interface Overview {
  settings: Settings | null
  problem: { level: string; title: string; detail: string } | null
  servers: { id: string; name: string; ready: boolean }[]
  backups: {
    id: string
    name: string
    state: 'running' | 'complete' | 'failed'
    created: string
    size: number | null
    error: string | null
    rows: number | null
    kept: boolean
    encrypted: boolean
    copies: {
      name: string
      state: 'waiting' | 'sending' | 'complete' | 'failed'
      error: string | null
    }[]
  }[]
}
const copyStates = {
  waiting: 'waiting',
  sending: 'on its way',
  complete: 'kept',
  failed: 'did not work',
}

const restoreCommand =
  'docker compose -f compose.dashboard.yaml run --rm restore FILE'

interface Opened {
  step: 'code' | 'plan'
  encrypted?: boolean
  s3?: boolean
}
export function KloudBackup() {
  const [turn, setTurn] = useState(0)
  const { data, error } = useLive<Overview>('/kloud-backup', turn)
  const action = useAction(() => setTurn((n) => n + 1))
  const { confirm, confirmationDialog } = useConfirmation()
  const [dialog, setDialog] = useState<Opened>()
  const close = () => {
    setDialog(undefined)
    setTurn((n) => n + 1)
  }
  const plan = data?.settings
  const running = data?.backups.some((item) => item.state === 'running')
  const servers = (data?.servers ?? [])
    .filter((item) => plan?.servers.includes(item.id))
    .map((item) => item.name)
  return (
    <>
      {confirmationDialog}
      <ErrorMessage message={error || action.error} />
      {data && !plan && (
        <Nothing title="Back up Kloud itself">
          <p className="max-w-[60ch] text-[13px] text-muted-foreground">
            Projects, domains, settings, people and saved passwords are in the
            database of Kloud. With a daily backup on another server you can
            bring all of it back on a new machine. The files and databases of
            your apps are not part of it.
          </p>
          <Button variant="primary" onClick={() => setDialog({ step: 'code' })}>
            Set up backups
          </Button>
        </Nothing>
      )}
      {plan && (
        <>
          {data.problem && (
            <Callout
              tone={data.problem.level === 'problem' ? 'danger' : 'warning'}
              title={data.problem.title}
            >
              {data.problem.detail}
            </Callout>
          )}
          <Columns side={<BringBack />}>
            <Section
              title="Kloud itself"
              description="Your settings, accounts, servers and saved passwords. Not the data of your apps."
              action={
                <Button onClick={() => setDialog({ step: 'plan' })}>
                  Change
                </Button>
              }
            >
              <Card size="flush" className="divide-y divide-border *:p-[18px]">
                <SettingRow
                  title={`Every day at ${plan.time}`}
                  detail={`In the time of ${plan.timezone}. Keeps the last ${plan.keep}. ${
                    plan.enabled
                      ? `Next one ${moment(plan.next_run)}.`
                      : 'Turned off.'
                  }`}
                  checked={plan.enabled}
                  disabled={!!action.busy}
                  onChange={(enabled) =>
                    void action.run('toggle', () => save({ ...plan, enabled }))
                  }
                />
                <SettingRow
                  title="Encrypted"
                  detail={
                    plan.encrypted
                      ? 'Opens only with your recovery code. Without it, nobody can read a backup.'
                      : 'Off. Anyone with a file can read all saved passwords.'
                  }
                  checked={plan.encrypted}
                  disabled={!!action.busy}
                  onChange={(encrypted) =>
                    setDialog({ step: 'code', encrypted })
                  }
                >
                  {plan.encrypted && (
                    <Button
                      size="sm"
                      onClick={() =>
                        setDialog({ step: 'code', encrypted: true })
                      }
                    >
                      New code
                    </Button>
                  )}
                </SettingRow>
                <SettingRow
                  title="Also keep a copy in S3"
                  detail={
                    plan.s3
                      ? `In ${plan.s3.bucket} at ${plan.s3.endpoint}.`
                      : servers.length
                        ? 'A place that none of your servers can take down with it.'
                        : 'Without another place, they are lost together with the server.'
                  }
                  checked={!!plan.s3}
                  disabled={!!action.busy}
                  onChange={async (on) => {
                    if (on) setDialog({ step: 'plan', s3: true })
                    else if (
                      await confirm({
                        title: 'Stop keeping copies in S3?',
                        description: `New backups no longer go to ${plan.s3?.bucket}, and Kloud forgets its keys. ${
                          servers.length
                            ? `They are still copied to ${servers.join(', ')}.`
                            : 'They then stay only on the server of Kloud, and are lost together with it.'
                        }`,
                        actionLabel: 'Stop using S3',
                        variant: 'destructive',
                      })
                    )
                      void action.run('s3', () => save(plan, { s3: null }))
                  }}
                />
                {!!servers.length && (
                  <p className="text-[13px] text-muted-foreground">
                    Also copied to {servers.join(', ')}.
                  </p>
                )}
              </Card>
            </Section>
            <Section
              title="Backups"
              description="Kloud restores every backup into a temporary database and counts all rows before it calls it good."
              action={
                <Button
                  variant="primary"
                  disabled={!!action.busy || running}
                  onClick={() =>
                    void action.run('run', () =>
                      api('/kloud-backup/run', 'POST'),
                    )
                  }
                >
                  Back up now
                </Button>
              }
            >
              {data.backups.length ? (
                <TableCard>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Made</TableHead>
                        <TableHead>Size</TableHead>
                        <TableHead>Kept on</TableHead>
                        <TableHead>
                          <span className="sr-only">Actions</span>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.backups.map((item) => (
                        <BackupRow key={item.id} item={item} />
                      ))}
                    </TableBody>
                  </Table>
                </TableCard>
              ) : (
                <Nothing title="No backups yet" />
              )}
            </Section>
          </Columns>
        </>
      )}
      {dialog && data && (
        <Setup
          data={data}
          step={dialog.step}
          encrypt={dialog.encrypted}
          withS3={dialog.s3}
          onClose={close}
          onlyCode={!!plan && dialog.step === 'code'}
        />
      )}
    </>
  )
}
const moment = (date: string) =>
  new Date(date).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
function BackupRow({ item }: { item: Overview['backups'][number] }) {
  const problems = [
    item.error,
    ...item.copies.map((copy) => copy.error && `${copy.name}: ${copy.error}`),
  ].filter(Boolean)
  return (
    <TableRow>
      <TableCell className="min-w-52 whitespace-normal">
        <div className="font-semibold whitespace-nowrap">
          {moment(item.created)}
        </div>
        <StateMark
          className="mt-0.5 font-normal whitespace-normal"
          state={
            item.state === 'complete'
              ? 'done'
              : item.state === 'running'
                ? 'deploying'
                : 'failed'
          }
          label={
            item.state === 'complete'
              ? `Restored as a test, all ${item.rows?.toLocaleString()} rows are there`
              : item.state === 'running'
                ? 'Being made and tested'
                : 'Did not work'
          }
        />
        {item.size !== null && !item.encrypted && (
          <span className="block text-[13px] text-status-warning">
            Not encrypted.
          </span>
        )}
        {problems.map((text) => (
          <span
            key={text}
            className="block text-[13px] break-words text-status-danger"
          >
            {text}
          </span>
        ))}
      </TableCell>
      <TableCell className="text-muted-foreground">
        {item.size !== null && bytes(item.size)}
      </TableCell>
      <TableCell>
        <div className="flex flex-wrap gap-1.5">
          {item.state === 'complete' && item.kept && (
            <Badge variant="secondary">This server</Badge>
          )}
          {item.copies.map((copy) => (
            <Badge
              key={copy.name}
              variant={copy.state === 'complete' ? 'secondary' : 'outline'}
            >
              {copy.name}
              {copy.state !== 'complete' && `: ${copyStates[copy.state]}`}
            </Badge>
          ))}
        </div>
      </TableCell>
      <TableCell className="text-right">
        {item.state === 'complete' && item.kept && (
          <Button asChild size="sm">
            <a
              href={organizationApiPath(`/kloud-backup/${item.id}/file`)}
              aria-label={`Download the backup of ${moment(item.created)}`}
              download
            >
              <Download aria-hidden="true" />
              Download
            </a>
          </Button>
        )}
      </TableCell>
    </TableRow>
  )
}
function BringBack() {
  const [error, setError] = useState('')
  return (
    <Section
      title="Bring Kloud back on a new server"
      description="You need one backup file, and its recovery code if it is encrypted."
    >
      <Card>
        <ol className="m-0 flex list-decimal flex-col gap-2.5 pl-5 text-[13px] text-muted-foreground">
          <li>
            Get a backup file from S3, from your downloads, or from another
            server, where it is in the folder{' '}
            <code className="break-words">
              /var/lib/kloud/backups/kloud-itself
            </code>
            .
          </li>
          <li>
            Put it on the new server, in the same folder as{' '}
            <code className="break-words">compose.dashboard.yaml</code>.
          </li>
          <li>
            Run <code className="break-words">{restoreCommand}</code> with the
            name of the file. It asks for the recovery code if it needs one, and
            tells you what to do next.
          </li>
          <li>
            Point the domain of the dashboard at the new server. Your other
            servers then connect again by themselves.
          </li>
        </ol>
        <ErrorMessage message={error} />
        <CopyButton
          variant="secondary"
          size="sm"
          className="self-start"
          text={restoreCommand}
          label="Copy the command"
          onError={setError}
        >
          Copy the command
        </CopyButton>
      </Card>
    </Section>
  )
}
const save = (
  { enabled, time, timezone, keep, servers }: Settings,
  more: { s3?: null } = {},
) =>
  api('/kloud-backup', 'PUT', {
    enabled,
    time,
    timezone,
    keep,
    servers,
    ...more,
  })

function Setup({
  data,
  step: first,
  onlyCode,
  encrypt,
  withS3,
  onClose,
}: {
  data: Overview
  step: 'code' | 'plan'
  onlyCode: boolean
  /** What someone just chose on the page, before it is saved. */
  encrypt?: boolean
  withS3?: boolean
  onClose: () => void
}) {
  const plan = data.settings
  const zone =
    plan?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  const [step, setStep] = useState(first),
    [code, setCode] = useState(''),
    [typed, setTyped] = useState(''),
    [encrypted, setEncrypted] = useState(encrypt ?? plan?.encrypted ?? true),
    [time, setTime] = useState(plan?.time ?? '03:00'),
    [keep, setKeep] = useState(String(plan?.keep ?? 14)),
    [servers, setServers] = useState<string[]>(plan?.servers ?? []),
    [useS3, setUseS3] = useState(withS3 ?? !!plan?.s3),
    [newS3, setNewS3] = useState(!plan?.s3),
    [values, setValues] = useState<Record<string, string>>({ prefix: 'kloud' })
  const { busy, error, run } = useAction(onClose)
  const start = useAction()
  useEffect(() => {
    if (first === 'code' && encrypted && !code)
      void start.run('code', async () =>
        setCode(
          (await api<{ code: string }>('/kloud-backup/code', 'POST')).code,
        ),
      )
  }, [first, encrypted])
  const plain = (text: string) => text.toUpperCase().replace(/[\s-]/g, '')
  const send = () =>
    void run('save', () =>
      api('/kloud-backup', 'PUT', {
        enabled: plan?.enabled ?? true,
        time,
        timezone: zone,
        keep: Number(keep),
        servers,
        ...(useS3 ? (newS3 ? { s3: values } : {}) : { s3: null }),
        ...(first === 'code'
          ? { encrypted, ...(encrypted ? { code } : {}) }
          : {}),
      }),
    )
  if (step === 'code')
    return (
      <Modal
        title={
          encrypted ? 'Keep this recovery code safe' : 'Without encryption'
        }
        description={
          encrypted
            ? 'Backups contain every saved password, so they are encrypted. Only this code opens them. Kloud shows it once, and nobody can get it back for you.'
            : 'You can restore these backups without a recovery code.'
        }
        onClose={onClose}
      >
        <Form
          onSubmit={(event) => {
            event.preventDefault()
            if (onlyCode) send()
            else setStep('plan')
          }}
        >
          <Field orientation="horizontal">
            <Switch checked={encrypted} onCheckedChange={setEncrypted} />
            <FieldLabel>Encrypt backups</FieldLabel>
          </Field>
          {encrypted ? (
            <>
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-4 py-3">
                <code className="min-w-0 flex-1 text-[15px] leading-relaxed tracking-wide">
                  {code || 'Making a code…'}
                </code>
                <CopyButton
                  variant="secondary"
                  disabled={!code}
                  text={code}
                  label="Copy recovery code"
                >
                  Copy
                </CopyButton>
              </div>
              <p className="text-[13px] text-muted-foreground">
                Put it in your password manager or on paper, away from this
                server. Without it, a backup is worthless.
                {plan &&
                  ' Backups you already have still need the old code, so keep that one too.'}
              </p>
              <Field>
                <FieldLabel>Enter the code from where you saved it</FieldLabel>
                <Input
                  required
                  autoComplete="off"
                  spellCheck={false}
                  value={typed}
                  onChange={(event) => setTyped(event.target.value)}
                />
              </Field>
            </>
          ) : (
            <Alert variant="destructive">
              <AlertTitle>
                Anyone with a file can read everything in it
              </AlertTitle>
              <AlertDescription>
                That includes every password saved in Kloud, and the keys that
                protect them. It counts for the copies on other servers and in
                S3 too.
                {plan?.encrypted &&
                  ' Backups you already have stay encrypted and still need their code.'}
              </AlertDescription>
            </Alert>
          )}
          <ErrorMessage message={start.error || error} />
          <DialogFooter>
            <Button type="button" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={
                !!busy ||
                (encrypted
                  ? !code || plain(typed) !== plain(code)
                  : plan?.encrypted === false)
              }
            >
              {!onlyCode
                ? 'Next'
                : encrypted
                  ? 'Use this code'
                  : 'Turn off encryption'}
            </Button>
          </DialogFooter>
        </Form>
      </Modal>
    )
  return (
    <Modal
      title="When and where"
      description="One copy always stays on the server of Kloud. Choose at least one more place, in case that server is lost."
      onClose={onClose}
    >
      <Form
        onSubmit={(event) => {
          event.preventDefault()
          send()
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel>Every day at</FieldLabel>
            <Input
              type="time"
              required
              value={time}
              onChange={(event) => setTime(event.target.value)}
            />
            <FieldDescription>In the time of {zone}.</FieldDescription>
          </Field>
          <Field>
            <FieldLabel>How many to keep</FieldLabel>
            <Input
              type="number"
              required
              min={1}
              max={365}
              value={keep}
              onChange={(event) => setKeep(event.target.value)}
            />
          </Field>
        </div>
        <FieldGroup className="gap-2">
          <h3 className="text-[13px] font-medium">Also keep a copy on</h3>
          {data.servers.map((server) => (
            <Field key={server.id} orientation="horizontal">
              <Checkbox
                disabled={!server.ready && !servers.includes(server.id)}
                checked={servers.includes(server.id)}
                onCheckedChange={(on) =>
                  setServers(
                    on
                      ? [...servers, server.id]
                      : servers.filter((id) => id !== server.id),
                  )
                }
              />
              <FieldLabel>
                {server.name}
                {!server.ready && ' (update its connector first)'}
              </FieldLabel>
            </Field>
          ))}
          <Field orientation="horizontal">
            <Checkbox
              checked={useS3}
              onCheckedChange={(on) => setUseS3(on === true)}
            />
            <FieldLabel>S3 storage</FieldLabel>
          </Field>
          {!servers.length && !useS3 && (
            <p className="text-[13px] text-status-warning">
              Without another place, the backups are lost together with the
              server.
            </p>
          )}
        </FieldGroup>
        {useS3 &&
          (newS3 ? (
            <div className="grid gap-4 sm:grid-cols-2">
              {storageFields.map(([key, label, example]) => (
                <Field key={key}>
                  <FieldLabel>{label}</FieldLabel>
                  <Input
                    required={key !== 'prefix'}
                    autoComplete="off"
                    spellCheck={false}
                    type={key === 'secretKey' ? 'password' : 'text'}
                    placeholder={example}
                    value={values[key] ?? ''}
                    onChange={(event) =>
                      setValues({ ...values, [key]: event.target.value })
                    }
                  />
                </Field>
              ))}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
              {plan?.s3?.bucket} at {plan?.s3?.endpoint}
              <Button
                type="button"
                disabled={!!start.busy}
                onClick={() =>
                  void start.run('s3', async () => {
                    setValues(await api('/kloud-backup/s3'))
                    setNewS3(true)
                  })
                }
              >
                Change
              </Button>
            </div>
          ))}
        <ErrorMessage message={start.error || error} />
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!!busy}>
            {plan ? 'Save' : 'Turn on backups'}
          </Button>
        </DialogFooter>
      </Form>
    </Modal>
  )
}

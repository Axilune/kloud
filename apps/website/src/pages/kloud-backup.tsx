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
import { Facts, Row, RowList, Section } from '../page'
import { Card } from '../components/ui/card'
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

export function KloudBackup() {
  const [turn, setTurn] = useState(0)
  const { data, error } = useLive<Overview>('/kloud-backup', turn)
  const action = useAction(() => setTurn((n) => n + 1))
  const [dialog, setDialog] = useState<'setup' | 'change' | 'code'>()
  const close = () => {
    setDialog(undefined)
    setTurn((n) => n + 1)
  }
  const plan = data?.settings
  const running = data?.backups.some((item) => item.state === 'running')
  const places = [
    ...(data?.servers ?? [])
      .filter((item) => plan?.servers.includes(item.id))
      .map((item) => item.name),
    ...(plan?.s3 ? [`S3 (${plan.s3.bucket})`] : []),
  ]
  return (
    <>
      <ErrorMessage message={error || action.error} />
      {data && !plan && (
        <Card>
          <h2>Back up Kloud itself</h2>
          <p className="max-w-[72ch] text-[13px] text-muted-foreground">
            Projects, domains, settings, people and saved passwords are in the
            database of Kloud. With a daily backup on another server you can
            bring all of it back on a new machine. The files and databases of
            your apps are not part of it.
          </p>
          <Button
            variant="primary"
            className="self-start"
            onClick={() => setDialog('setup')}
          >
            Set up backups
          </Button>
        </Card>
      )}
      {plan && (
        <>
          {data.problem && (
            <Alert
              variant={
                data.problem.level === 'problem' ? 'destructive' : 'default'
              }
            >
              <AlertTitle>{data.problem.title}</AlertTitle>
              <AlertDescription>{data.problem.detail}</AlertDescription>
            </Alert>
          )}
          <Section
            title="Every day"
            beside={
              <Switch
                aria-label="Back up Kloud every day"
                checked={plan.enabled}
                disabled={!!action.busy}
                onCheckedChange={(enabled) =>
                  void action.run('toggle', () => save({ ...plan, enabled }))
                }
              />
            }
            action={
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => setDialog('code')}>Encryption</Button>
                <Button onClick={() => setDialog('change')}>Change</Button>
              </div>
            }
          >
            <Card>
              <Facts
                items={[
                  [
                    'Next one',
                    plan.enabled
                      ? new Date(plan.next_run).toLocaleString()
                      : 'Turned off',
                  ],
                  [
                    'Copies',
                    places.length
                      ? places.join(', ')
                      : 'Only on this server. If it is lost, so are the backups.',
                  ],
                  ['Kept', `The last ${plan.keep}`],
                  [
                    'Encryption',
                    plan.encrypted
                      ? 'On. Only your recovery code opens them.'
                      : 'Off. Anyone with a file can read all saved passwords.',
                  ],
                ]}
              />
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
                  void action.run('run', () => api('/kloud-backup/run', 'POST'))
                }
              >
                Back up now
              </Button>
            }
          >
            {data.backups.length ? (
              <RowList>
                {data.backups.map((item) => (
                  <Row
                    key={item.id}
                    title={new Date(item.created).toLocaleString()}
                    detail={
                      <>
                        <StateMark
                          state={
                            item.state === 'complete'
                              ? 'running'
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
                        {item.size !== null && (
                          <span className="block">
                            {bytes(item.size)}.{' '}
                            {!item.encrypted && (
                              <span className="text-status-warning">
                                Not encrypted.{' '}
                              </span>
                            )}
                            {item.copies
                              .map(
                                (copy) =>
                                  `${copy.name}: ${copyStates[copy.state]}`,
                              )
                              .join(', ')}
                          </span>
                        )}
                        {[
                          item.error,
                          ...item.copies.map(
                            (copy) =>
                              copy.error && `${copy.name}: ${copy.error}`,
                          ),
                        ]
                          .filter(Boolean)
                          .map((text) => (
                            <span
                              key={text}
                              className="block text-status-danger"
                            >
                              {text}
                            </span>
                          ))}
                      </>
                    }
                  >
                    {item.state === 'complete' && item.kept && (
                      <Button asChild>
                        <a
                          href={organizationApiPath(
                            `/kloud-backup/${item.id}/file`,
                          )}
                          download
                        >
                          <Download aria-hidden="true" />
                          Download
                        </a>
                      </Button>
                    )}
                  </Row>
                ))}
              </RowList>
            ) : (
              <p className="text-[13px] text-dim">No backups yet.</p>
            )}
          </Section>
          <Section
            title="Bring Kloud back on a new server"
            description="You need one backup file, and its recovery code if it is encrypted."
          >
            <ol className="m-0 flex max-w-[72ch] list-decimal flex-col gap-2 pl-5 text-[13px] text-muted-foreground">
              <li>
                Get a backup file from S3, from your downloads, or from another
                server, where it is in the folder{' '}
                <code>/var/lib/kloud/backups/kloud-itself</code>.
              </li>
              <li>
                Put it on the new server, in the same folder as{' '}
                <code>compose.dashboard.yaml</code>.
              </li>
              <li>
                Run{' '}
                <code className="break-words">
                  docker compose -f compose.dashboard.yaml run --rm restore FILE
                </code>{' '}
                with the name of the file. It asks for the recovery code if it
                needs one, and tells you what to do next.
              </li>
              <li>
                Point the domain of the dashboard at the new server. Your other
                servers then connect again by themselves.
              </li>
            </ol>
          </Section>
        </>
      )}
      {dialog && data && (
        <Setup
          data={data}
          step={dialog === 'change' ? 'plan' : 'code'}
          onClose={close}
          onlyCode={dialog === 'code'}
        />
      )}
    </>
  )
}
const save = ({ enabled, time, timezone, keep, servers }: Settings) =>
  api('/kloud-backup', 'PUT', { enabled, time, timezone, keep, servers })

function Setup({
  data,
  step: first,
  onlyCode,
  onClose,
}: {
  data: Overview
  step: 'code' | 'plan'
  onlyCode: boolean
  onClose: () => void
}) {
  const plan = data.settings
  const zone =
    plan?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  const [step, setStep] = useState(first),
    [code, setCode] = useState(''),
    [typed, setTyped] = useState(''),
    [encrypted, setEncrypted] = useState(plan?.encrypted ?? true),
    [time, setTime] = useState(plan?.time ?? '03:00'),
    [keep, setKeep] = useState(String(plan?.keep ?? 14)),
    [servers, setServers] = useState<string[]>(plan?.servers ?? []),
    [useS3, setUseS3] = useState(!!plan?.s3),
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

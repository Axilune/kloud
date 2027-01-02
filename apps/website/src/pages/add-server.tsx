import { Link, useNavigate } from '@tanstack/react-router'
import { Check, CircleAlert, Lock, ShieldCheck } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { api, type Connector } from '../api'
import { bytes, ErrorMessage, useLive } from '../components'
import { CopyButton } from '../components/copy-button'
import { Card } from '../components/ui/card'
import { Button, Input, Textarea } from '../components/ui/controls'
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from '../components/ui/field'
import { Form } from '../components/ui/form'
import { SearchSelect } from '../components/ui/search-select'
import { ToggleGroup, ToggleGroupItem } from '../components/ui/toggle-group'
import { Columns, Facts, Page } from '../page'
import { useAction } from '../use-action'
import { cn } from '@/lib/utils'

export interface Setup {
  id: string
  host: string
  port: number
  fingerprint: string
  key_kind: string
  post_quantum: boolean
  username: string | null
  has_password: boolean
  logged_in: boolean
  root: 'none' | 'sudo' | 'su' | null
  look: {
    os: string
    id: string
    name: string
    kernel: string
    arch: string
    cpus: number | null
    memory: number
    disk: { total: number; free: number }
    user: string
    is_root: boolean
    sudo: boolean
    su: boolean
    folder_filled: boolean
    ports: { '80': string | null; '443': string | null }
    docker: {
      installed: boolean
      version: string | null
      error: string | null
      compose: string | null
      compose_ok: boolean
      podman: boolean
      can_install: boolean
    }
    connector: string | null
    coolify: boolean
    dokploy?: boolean
    reaches: boolean | null
  } | null
  folder: string
  address: string
  addresses: string[]
  connector: {
    id: string
    name: string
    connected: boolean
    existing: boolean
  } | null
  kept: 'key' | 'login' | null
  job: {
    kind: 'docker' | 'start-docker' | 'install' | 'key' | 'repair' | 'forget'
    state: 'working' | 'done' | 'failed'
    log: string
    error: string | null
  } | null
  commands: { docker: string; install: string }
}

const steps = [
  'Address',
  'Right server',
  'Log in',
  'Become root',
  'What is there',
  'Docker',
  'Install',
  'Way in',
] as const
type Step = (typeof steps)[number]

export function Commands({ text, label }: { text: string; label: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <pre
        tabIndex={0}
        aria-label={label}
        className="overflow-x-auto rounded-lg border border-border bg-rail p-4 font-mono text-[12.5px] leading-relaxed"
      >
        {text}
      </pre>
      <CopyButton
        text={text}
        label={`Copy: ${label}`}
        variant="secondary"
        className="self-start"
      >
        Copy
      </CopyButton>
    </div>
  )
}
/** Takes a connector away that was left behind. Its folder is from Docker. */
const removal = (folder: string) =>
  `cd '${folder.replaceAll("'", "'\\''")}' && docker compose -f compose.connector.yaml down && rm .env compose.connector.yaml`
/** The last lines of something that runs on the server. */
export function JobLog({ job }: { job: Setup['job'] }) {
  const box = useRef<HTMLPreElement>(null)
  useEffect(() => {
    const element = box.current
    if (element) element.scrollTop = element.scrollHeight
  }, [job?.log])
  return (
    !!job?.log && (
      <pre
        ref={box}
        tabIndex={0}
        aria-label="What the server says"
        className="max-h-80 overflow-auto rounded-lg border border-border bg-rail p-4 font-mono text-[12.5px] leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap"
      >
        {job.log}
      </pre>
    )
  )
}
function Finding({
  good,
  title,
  children,
}: {
  good: boolean
  title: string
  children?: ReactNode
}) {
  const Icon = good ? Check : CircleAlert
  return (
    <li className="flex gap-3">
      <Icon
        aria-label={good ? 'Fine' : 'Look at this'}
        className={cn(
          'mt-0.5 size-4 shrink-0',
          good ? 'text-status-success' : 'text-status-warning',
        )}
      />
      <div className="min-w-0 [overflow-wrap:anywhere]">
        {title}
        {children && (
          <div className="text-[13px] text-muted-foreground">{children}</div>
        )}
      </div>
    </li>
  )
}

export function AddServerPage({
  setup: id,
  server,
}: {
  setup?: string
  /** A server of Kloud that only needs a way in. */
  server?: string
}) {
  const navigate = useNavigate()
  const { data: known } = useLive<Connector>(
    server ? `/connectors/${server}` : null,
  )
  const [setup, setSetup] = useState<Setup>()
  const [step, setStep] = useState<Step>('Address')
  const [left, setLeft] = useState<string[]>()
  const { busy, error, setError, run } = useAction()
  const working = setup?.job?.state === 'working'

  const show = (next: Setup) => {
    setSetup(next)
    setError('')
  }
  /** Where it goes on, leaving out what this server does not need. */
  const after = (next: Setup): Step => {
    if (!next.logged_in || !next.look) return 'Right server'
    if (!next.root) return 'Become root'
    return 'What is there'
  }
  // After a reload of the page, the server knows how far this was.
  useEffect(() => {
    if (!id || setup) return
    void run('load', async () => {
      const next = await api<Setup>(`/server-setups/${id}`)
      setSetup(next)
      setStep(
        next.job?.kind === 'key'
          ? 'Way in'
          : next.job?.kind === 'install'
            ? 'Install'
            : next.job
              ? 'Docker'
              : after(next),
      )
    })
  }, [id])
  useEffect(() => {
    if (!working || !setup) return
    const timer = setInterval(() => {
      void api<Setup>(`/server-setups/${setup.id}`).then(setSetup, (e: Error) =>
        setError(e.message),
      )
    }, 1500)
    return () => clearInterval(timer)
  }, [working, setup?.id])

  const send = (path: string, body: unknown, then?: (next: Setup) => void) =>
    run('send', async () => {
      const next = await api<Setup>(
        setup ? `/server-setups/${setup.id}${path}` : path,
        'POST',
        body,
      )
      show(next)
      then?.(next)
    })
  async function end() {
    if (!setup) return []
    return (
      await api<{ left: string[] }>(`/server-setups/${setup.id}`, 'DELETE')
    ).left
  }
  const cancel = () =>
    run('cancel', async () => {
      const kept = await end()
      if (setup?.logged_in && !setup.connector?.connected) setLeft(kept)
      else
        await navigate(
          server
            ? {
                to: '/servers/$serverId',
                params: { serverId: server },
                search: { tab: 'settings' } as never,
              }
            : { to: '/servers' },
        )
    })
  const byHand = () =>
    run('cancel', async () => {
      await end()
      await navigate({
        to: '/servers',
        search: {
          connect: 'command',
          folder: setup?.folder,
        } as never,
      })
    })

  const look = setup?.look
  const visible = steps.filter(
    (item) =>
      (item !== 'Become root' || step === item || setup?.root !== 'none') &&
      (item !== 'Docker' ||
        step === item ||
        !look ||
        !look.docker.version ||
        !look.docker.compose_ok) &&
      (!server || !['Docker', 'Install'].includes(item)),
  )
  const footer = (primary: ReactNode) => (
    <div className="flex flex-wrap items-center gap-2 pt-1">{primary}</div>
  )
  const title = server
    ? `Way in to ${known?.name ?? 'this server'}`
    : 'Connect a server'
  if (left)
    return (
      <Page title={title} crumbs={[{ label: 'Servers', to: '/servers' }]}>
        <Card>
          <h2>Cancelled</h2>
          <p>
            Kloud closed the connection and forgot the login. No connector was
            added.
          </p>
          {left.length > 0 && (
            <div>
              <p>Still on the server:</p>
              <ul className="list-disc pl-5">
                {left.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button asChild>
              <Link to="/servers">Back to servers</Link>
            </Button>
          </div>
        </Card>
      </Page>
    )
  const at = visible.indexOf(step)
  const connected = !!setup?.connector?.connected
  return (
    <Page
      title={title}
      crumbs={[{ label: 'Servers', to: '/servers' }]}
      lead={
        server
          ? 'So that Kloud can log in when the connector does not answer.'
          : 'Any Linux machine, in the cloud or at home. Kloud looks first, and asks before every step.'
      }
      actions={
        !server &&
        !connected && (
          <Button
            variant="ghost"
            disabled={busy === 'cancel'}
            onClick={() => void byHand()}
          >
            Run a command yourself instead
          </Button>
        )
      }
    >
      <Columns
        side={
          <>
            {setup && (
              <Card>
                <h2>What Kloud knows</h2>
                <Facts items={knownFacts(setup)} />
              </Card>
            )}
            <Card className="flex-row gap-3">
              <Lock
                className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <p className="min-w-0 text-[13px] text-muted-foreground">
                Kloud keeps your login only until you are done here. It never
                ends up in a log, a file or a command.
              </p>
            </Card>
            {step !== 'Way in' && (
              <Button
                type="button"
                variant="ghost"
                className="self-start"
                disabled={busy === 'cancel'}
                onClick={() => void cancel()}
              >
                {busy === 'cancel'
                  ? 'One moment…'
                  : !server && connected
                    ? 'Finish'
                    : setup?.logged_in
                      ? 'Cancel and forget the login'
                      : 'Cancel'}
              </Button>
            )}
          </>
        }
      >
        <ol aria-label="Steps" className="m-0 flex list-none flex-col p-0">
          {visible.slice(0, at).map((item) => (
            <TimelineStep key={item} state="done" {...finished(item, setup)} />
          ))}
          <TimelineStep key={step} state="now">
            <Card>
              {step === 'Address' && (
                <AddressStep
                  busy={!!busy}
                  error={error}
                  footer={footer}
                  existing={!!server}
                  onSend={(host, port) =>
                    void run('send', async () => {
                      const next = await api<Setup>('/server-setups', 'POST', {
                        host,
                        port,
                        ...(server ? { connector_id: server } : {}),
                      })
                      show(next)
                      setStep('Right server')
                      await navigate({
                        to: '/servers/add',
                        search: { setup: next.id, server } as never,
                        replace: true,
                      })
                    })
                  }
                />
              )}
              {!setup && step !== 'Address' && <ErrorMessage message={error} />}
              {setup && step === 'Right server' && (
                <>
                  <h2>Is this your server?</h2>
                  <p className="max-w-[72ch]">
                    {setup.host} answered with this fingerprint. Nothing secret
                    was sent yet.
                  </p>
                  <code className="rounded-lg border border-border bg-rail p-4 text-[13px] [overflow-wrap:anywhere]">
                    {setup.fingerprint}
                  </code>
                  <p className="max-w-[72ch] text-[13px] text-muted-foreground">
                    Compare it with the one that your provider shows, or run
                    this on the server itself. If they differ, somebody may be
                    in between.
                  </p>
                  <Commands
                    label="Show the fingerprint on the server"
                    text={`ssh-keygen -lf /etc/ssh/ssh_host_${/ed25519/.test(setup.key_kind) ? 'ed25519' : /ecdsa/.test(setup.key_kind) ? 'ecdsa' : 'rsa'}_key.pub`}
                  />
                  <PostQuantum setup={setup} />
                  <ErrorMessage message={error} />
                  {footer(
                    <Button
                      variant="primary"
                      disabled={!!busy}
                      onClick={() => setStep('Log in')}
                    >
                      It is the right one
                    </Button>,
                  )}
                </>
              )}
              {setup && step === 'Log in' && (
                <LoginStep
                  setup={setup}
                  busy={!!busy}
                  error={error}
                  footer={footer}
                  onSend={(body) =>
                    void send(
                      '/login',
                      { fingerprint: setup.fingerprint, ...body },
                      (next) => setStep(after(next)),
                    )
                  }
                />
              )}
              {setup && step === 'Become root' && (
                <RootStep
                  setup={setup}
                  busy={!!busy}
                  error={error}
                  footer={footer}
                  onBack={() => setStep('Log in')}
                  onSend={(body) =>
                    void send('/root', body, () => setStep('What is there'))
                  }
                />
              )}
              {setup && look && step === 'What is there' && (
                <LookStep
                  key={`${setup.folder} ${setup.address}`}
                  setup={setup}
                  busy={!!busy}
                  error={error}
                  footer={footer}
                  existing={!!server}
                  onLook={(body) => void send('/look', body)}
                  onNext={() =>
                    setStep(
                      server
                        ? 'Way in'
                        : look.docker.version && look.docker.compose_ok
                          ? 'Install'
                          : 'Docker',
                    )
                  }
                />
              )}
              {setup && look && step === 'Docker' && (
                <DockerStep
                  setup={setup}
                  busy={!!busy || working}
                  error={error}
                  footer={footer}
                  onInstall={() => void send('/docker', {})}
                  onLook={() => void send('/look', {})}
                  onNext={() => setStep('Install')}
                />
              )}
              {setup && step === 'Install' && (
                <InstallStep
                  setup={setup}
                  busy={!!busy || working}
                  error={error}
                  footer={footer}
                  onBack={() => setStep('What is there')}
                  onInstall={(name) => void send('/install', { name })}
                  onNext={() => setStep('Way in')}
                />
              )}
              {setup && step === 'Way in' && (
                <KeepStep
                  setup={setup}
                  busy={!!busy || working}
                  error={error}
                  onKeep={(how) => void send('/keep', { how })}
                  onCheck={() => void send('/look', { reconnect: true })}
                  onDone={() =>
                    void run('cancel', async () => {
                      await end()
                      await navigate({
                        to: '/servers/$serverId',
                        params: { serverId: setup.connector!.id },
                      })
                    })
                  }
                />
              )}
            </Card>
          </TimelineStep>
          {visible.slice(at + 1).map((item) => (
            <TimelineStep key={item} state="later" {...later[item]} />
          ))}
          <TimelineStep
            state="later"
            last
            title="Done"
            detail={
              server
                ? 'The settings of the server then show how Kloud gets in.'
                : 'It shows up with your other servers.'
            }
          />
        </ol>
      </Columns>
    </Page>
  )
}

const later: Record<Step, { title: string; detail?: string }> = {
  Address: { title: 'Find the server' },
  'Right server': {
    title: 'Is it the right one?',
    detail: 'You compare its fingerprint before anything secret is sent.',
  },
  'Log in': {
    title: 'Log in',
    detail: 'With a password or an SSH key.',
  },
  'Become root': {
    title: 'Become root',
    detail: 'Only if you log in as somebody else.',
  },
  'What is there': {
    title: 'Look at what it has',
    detail: 'Nothing is changed by looking.',
  },
  Docker: {
    title: 'Docker',
    detail: 'Kloud can install it, if it is missing.',
  },
  Install: {
    title: 'Install the connector',
    detail:
      'One container that talks to this dashboard. No port has to be opened.',
  },
  'Way in': {
    title: 'Should Kloud be able to log in again?',
    detail: 'Only for repairs. You can say no.',
  },
}
/** What a step that is behind you has led to. */
function finished(
  step: Step,
  setup?: Setup,
): { title: string; detail?: string } {
  const look = setup?.look
  switch (step) {
    case 'Address':
      return { title: `Found ${setup?.host ?? 'the server'}` }
    case 'Right server':
      return { title: 'You confirmed its fingerprint' }
    case 'Log in':
      return { title: `Logged in as ${setup?.username ?? 'you'}` }
    case 'Become root':
      return {
        title:
          setup?.root === 'sudo' || setup?.root === 'su'
            ? `Became root with ${setup.root}`
            : 'Became root',
      }
    case 'What is there':
      return {
        title: 'Looked at what it has',
        detail: look
          ? `${look.os}, ${look.cpus ?? '?'} ${look.cpus === 1 ? 'core' : 'cores'}, ${bytes(look.memory)} of memory, ${bytes(look.disk.free)} free. Nothing was changed.`
          : undefined,
      }
    case 'Docker':
      return {
        title: `Docker ${look?.docker.version ?? ''} is ready`,
      }
    case 'Install':
      return {
        title: 'Installed the connector',
        detail: setup?.connector?.connected
          ? `${setup.connector.name} is connected.`
          : undefined,
      }
    case 'Way in':
      return { title: 'Done' }
  }
}
const knownFacts = (setup: Setup) => {
  const look = setup.look
  const ports = look && (look.ports['80'] ?? look.ports['443'])
  return [
    !!look && (['Server', look.name || setup.host] as const),
    [
      'Address',
      `${setup.host}${setup.port === 22 ? '' : `, port ${setup.port}`}`,
    ] as const,
    setup.logged_in &&
      !!setup.username &&
      ([
        'Logged in as',
        `${setup.username}${setup.root === 'sudo' || setup.root === 'su' ? `, root with ${setup.root}` : ''}`,
      ] as const),
    !!look &&
      (['Ports 80 and 443', ports ? `In use by ${ports}` : 'Free'] as const),
    !!look &&
      ([
        'Dokploy or Coolify',
        [look.dokploy && 'Dokploy', look.coolify && 'Coolify']
          .filter(Boolean)
          .join(' and ') || 'Not there',
      ] as const),
  ]
}
/** One step, with a line that leads to the next one. */
function TimelineStep({
  state,
  title,
  detail,
  last = false,
  children,
}: {
  state: 'done' | 'now' | 'later'
  title?: string
  detail?: string
  last?: boolean
  children?: ReactNode
}) {
  return (
    <li
      aria-current={state === 'now' ? 'step' : undefined}
      className="flex min-w-0 gap-3.5"
    >
      <div className="flex flex-col items-center">
        <span
          className={cn(
            'mt-px flex size-[22px] shrink-0 items-center justify-center rounded-full border-[1.5px]',
            state === 'done'
              ? 'border-status-success text-status-success'
              : state === 'now'
                ? 'mt-[18px] border-status-warning'
                : 'border-control',
          )}
        >
          {state === 'done' && <Check aria-label="Done" className="size-3" />}
          {state === 'now' && (
            <span className="size-2 rounded-full bg-status-warning" />
          )}
        </span>
        {!last && <span aria-hidden="true" className="w-px flex-1 bg-border" />}
      </div>
      <div className="min-w-0 flex-1 pb-5">
        {title && (
          <p
            className={cn(
              'font-semibold break-words',
              state === 'later' && 'font-medium text-muted-foreground',
            )}
          >
            {title}
          </p>
        )}
        {detail && (
          <p className="text-[13px] break-words text-muted-foreground">
            {detail}
          </p>
        )}
        {children}
      </div>
    </li>
  )
}

interface StepProps {
  setup: Setup
  busy: boolean
  error: string
  footer: (primary: ReactNode) => ReactNode
}
function PostQuantum({ setup }: { setup: Setup }) {
  return (
    <p className="flex max-w-[72ch] gap-2 text-[13px] text-muted-foreground">
      <ShieldCheck
        aria-hidden="true"
        className={cn(
          'mt-0.5 size-4 shrink-0',
          setup.post_quantum && 'text-status-success',
        )}
      />
      {setup.post_quantum
        ? 'The connection is encrypted in a way that is also safe against future quantum computers.'
        : 'The connection is encrypted, but not against future quantum computers. That needs OpenSSH 9.9 or newer on the server.'}
    </p>
  )
}
function AddressStep({
  busy,
  error,
  footer,
  existing,
  onSend,
}: Omit<StepProps, 'setup'> & {
  existing: boolean
  onSend: (host: string, port: number) => void
}) {
  return (
    <Form
      onSubmit={(event) => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        onSend(String(form.get('host')).trim(), Number(form.get('port')))
      }}
    >
      <h2>Where is the server?</h2>
      <p className="max-w-[72ch] text-muted-foreground">
        {existing
          ? 'Kloud connects to it, so that you can keep a way in for repairs.'
          : 'Kloud connects to it, looks what is there, and then asks before every step. Nothing is installed before you say so.'}
      </p>
      <FieldGroup className="grid items-start gap-4 sm:grid-cols-[minmax(0,1fr)_140px]">
        <Field>
          <FieldLabel htmlFor="ssh-host">Address</FieldLabel>
          <Input
            id="ssh-host"
            name="host"
            required
            autoFocus
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="203.0.113.10"
          />
          <FieldDescription>
            An IP address or a name that this dashboard can reach.
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="ssh-port">SSH port</FieldLabel>
          <Input
            id="ssh-port"
            name="port"
            type="number"
            min={1}
            max={65535}
            required
            defaultValue={22}
          />
        </Field>
      </FieldGroup>
      <ErrorMessage message={error} />
      {footer(
        <Button variant="primary" disabled={busy}>
          {busy ? 'Connecting…' : 'Connect'}
        </Button>,
      )}
    </Form>
  )
}
function LoginStep({
  setup,
  busy,
  error,
  footer,
  onSend,
}: StepProps & { onSend: (body: object) => void }) {
  const [by, setBy] = useState('password')
  return (
    <Form
      onSubmit={(event) => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        const text = (name: string) => String(form.get(name) ?? '')
        onSend({
          username: text('username').trim(),
          ...(by === 'password'
            ? { password: text('password') }
            : {
                private_key: text('private_key'),
                ...(text('passphrase')
                  ? { passphrase: text('passphrase') }
                  : {}),
              }),
        })
      }}
    >
      <h2>Log in to {setup.host}</h2>
      <p className="max-w-[72ch] text-muted-foreground">
        The account you use on the server itself.
      </p>
      <Field>
        <FieldLabel htmlFor="ssh-user">Username</FieldLabel>
        <Input
          id="ssh-user"
          name="username"
          required
          autoFocus
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          defaultValue={setup.username ?? ''}
          placeholder="root"
        />
        <FieldDescription>
          It does not have to be root. The next step asks how to get its rights.
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel>Log in with</FieldLabel>
        <ToggleGroup
          type="single"
          variant="outline"
          aria-label="Log in with"
          className="self-start"
          value={by}
          onValueChange={(value) => value && setBy(value)}
        >
          <ToggleGroupItem value="password" className="px-3">
            Password
          </ToggleGroupItem>
          <ToggleGroupItem value="key" className="px-3">
            SSH key
          </ToggleGroupItem>
        </ToggleGroup>
      </Field>
      {by === 'password' ? (
        <Field>
          <FieldLabel htmlFor="ssh-password">Password</FieldLabel>
          <Input
            id="ssh-password"
            name="password"
            type="password"
            required
            autoComplete="off"
          />
        </Field>
      ) : (
        <>
          <Field>
            <FieldLabel htmlFor="ssh-key">Private key</FieldLabel>
            <Textarea
              id="ssh-key"
              name="private_key"
              rows={5}
              required
              spellCheck={false}
              autoComplete="off"
              className="font-mono text-[12.5px]"
              placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
            />
            <FieldDescription>
              The whole file, such as ~/.ssh/id_ed25519.
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="ssh-passphrase">
              Passphrase (optional)
            </FieldLabel>
            <Input
              id="ssh-passphrase"
              name="passphrase"
              type="password"
              autoComplete="off"
            />
          </Field>
        </>
      )}
      <ErrorMessage message={error} />
      {footer(
        <Button variant="primary" disabled={busy}>
          {busy ? 'Logging in…' : 'Log in and look around'}
        </Button>,
      )}
    </Form>
  )
}
function RootStep({
  setup,
  busy,
  error,
  footer,
  onSend,
  onBack,
}: StepProps & { onSend: (body: object) => void; onBack: () => void }) {
  const look = setup.look!
  const [via, setVia] = useState(look.sudo ? 'sudo' : 'su')
  const [same, setSame] = useState(setup.has_password)
  const reuse = via === 'sudo' && setup.has_password && same
  return (
    <Form
      onSubmit={(event) => {
        event.preventDefault()
        const password = new FormData(event.currentTarget).get('password')
        onSend({ via, ...(reuse ? {} : { password }) })
      }}
    >
      <h2>{look.user} is not root</h2>
      <p className="max-w-[72ch] text-muted-foreground">
        The connector controls Docker, so installing it needs the rights of
        root. How does {look.user} get them on {look.os}?
      </p>
      <Field>
        <FieldLabel htmlFor="root-via">Become root with</FieldLabel>
        <SearchSelect
          id="root-via"
          value={via}
          onChange={(event) => setVia(event.target.value)}
        >
          {look.sudo && (
            <option value="sudo">sudo, with the password of {look.user}</option>
          )}
          {look.su && <option value="su">su, with the password of root</option>}
        </SearchSelect>
      </Field>
      {reuse ? (
        <p>
          Kloud uses the password you logged in with.{' '}
          <Button
            type="button"
            variant="link"
            className="h-auto p-0"
            onClick={() => setSame(false)}
          >
            Enter another one
          </Button>
        </p>
      ) : (
        <Field>
          <FieldLabel htmlFor="root-password">
            {via === 'sudo' ? `Password of ${look.user}` : 'Password of root'}
          </FieldLabel>
          <Input
            key={via}
            id="root-password"
            name="password"
            type="password"
            required
            autoComplete="off"
          />
        </Field>
      )}
      <ErrorMessage message={error} />
      {footer(
        <>
          <Button type="button" disabled={busy} onClick={onBack}>
            Log in as someone else
          </Button>
          <Button variant="primary" disabled={busy}>
            {busy ? 'Trying…' : 'Continue'}
          </Button>
        </>,
      )}
    </Form>
  )
}
function LookStep({
  setup,
  busy,
  error,
  footer,
  existing,
  onLook,
  onNext,
}: StepProps & {
  existing: boolean
  onLook: (body: object) => void
  onNext: () => void
}) {
  const look = setup.look!
  const { docker } = look
  const [folder, setFolder] = useState(setup.folder)
  const [address, setAddress] = useState(setup.address)
  const changed = folder.trim() !== setup.folder || address !== setup.address
  const taken = (['80', '443'] as const).filter(
    (port) => look.ports[port] && !look.connector,
  )
  return (
    <Form
      onSubmit={(event) => {
        event.preventDefault()
        if (changed) onLook({ folder: folder.trim(), address })
        else onNext()
      }}
    >
      <h2>{look.name || setup.host}</h2>
      <Facts
        items={[
          ['System', `${look.os} (${look.arch})`],
          [
            'Processor and memory',
            `${look.cpus ?? '?'} ${look.cpus === 1 ? 'core' : 'cores'}, ${bytes(look.memory)}`,
          ],
          [
            'Storage',
            `${bytes(look.disk.free)} free of ${bytes(look.disk.total)}`,
          ],
          [
            'Logged in as',
            `${setup.username}${look.is_root && setup.root !== 'none' ? `, and root with ${setup.root}` : ''}`,
          ],
        ]}
      />
      <ul className="flex flex-col gap-3">
        {docker.podman ? (
          <Finding good={false} title="This is Podman, not Docker">
            Kloud is only made for Docker.
          </Finding>
        ) : docker.version ? (
          <Finding
            good={docker.compose_ok}
            title={`Docker ${docker.version}, ${docker.compose ? `Compose ${docker.compose}` : 'without Compose'}`}
          >
            {!docker.compose_ok &&
              'Kloud needs Docker Compose 2.23.1 or newer.'}
          </Finding>
        ) : (
          <Finding
            good={false}
            title={
              docker.installed
                ? 'Docker is installed, but does not run'
                : 'Docker is not installed'
            }
          >
            The connector needs it. The next step asks what to do.
          </Finding>
        )}
        {look.connector && (
          <Finding
            good={existing}
            title={`A connector of Kloud runs in ${look.connector}`}
          >
            {!existing && (
              <>
                If this server is in your list of servers, it is connected and
                there is nothing to add. Otherwise remove the old connector as
                root, then look again. Apps, builds and backups stay.
                <Commands
                  label="Remove the old connector"
                  text={removal(look.connector)}
                />
              </>
            )}
          </Finding>
        )}
        {look.coolify && (
          <Finding good={false} title="Coolify runs here">
            Both can run side by side, but only one of them can use ports 80 and
            443 for websites.
          </Finding>
        )}
        {look.dokploy && (
          <Finding good={false} title="Dokploy runs here">
            Both can run side by side. Turn off Daily Docker Cleanup in Dokploy
            first: every night it deletes stopped apps and databases of Kloud
            too. Domains work once Dokploy no longer uses ports 80 and 443.
          </Finding>
        )}
        {!existing &&
          (taken.length ? (
            <Finding
              good={false}
              title={`${taken.length > 1 ? 'Ports 80 and 443 are' : `Port ${taken[0]} is`} in use by ${look.ports[taken[0]!]}`}
            >
              Kloud needs them only for domains that lead to this server.
            </Finding>
          ) : (
            !look.connector && (
              <Finding good title="Ports 80 and 443 are free" />
            )
          ))}
        {!existing && look.reaches !== null && (
          <Finding
            good={look.reaches}
            title={
              look.reaches
                ? `It reaches Kloud at ${setup.address}`
                : `It does not reach Kloud at ${setup.address}`
            }
          >
            {!look.reaches &&
              'The connector would not connect. Choose another address, or check the firewall.'}
          </Finding>
        )}
      </ul>
      {!existing && (
        <FieldGroup className="flex flex-col gap-4">
          <Field>
            <FieldLabel htmlFor="ssh-folder">Folder for Kloud</FieldLabel>
            <Input
              id="ssh-folder"
              required
              spellCheck={false}
              autoComplete="off"
              className="font-mono text-[13px]"
              value={folder}
              onChange={(event) => setFolder(event.target.value)}
            />
            <FieldDescription>
              {look.folder_filled && !changed
                ? 'There are files in this folder already. Kloud does not remove them, but one of its own is tidier.'
                : 'Everything goes in here: settings, builds and backups. Volumes stay where Docker keeps them.'}
            </FieldDescription>
          </Field>
          {setup.addresses.length > 1 && (
            <Field>
              <FieldLabel htmlFor="ssh-address">
                Address it reaches Kloud at
              </FieldLabel>
              <SearchSelect
                id="ssh-address"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
              >
                {setup.addresses.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </SearchSelect>
            </Field>
          )}
        </FieldGroup>
      )}
      <PostQuantum setup={setup} />
      <ErrorMessage
        message={
          error ||
          (existing && !look.connector
            ? 'There is no connector of Kloud on this server. Is it the right one?'
            : '')
        }
      />
      {footer(
        <>
          {!changed && (
            <Button type="button" disabled={busy} onClick={() => onLook({})}>
              Look again
            </Button>
          )}
          <Button
            variant="primary"
            disabled={
              busy ||
              docker.podman ||
              (existing ? !look.connector : !!look.connector)
            }
          >
            {busy ? 'Looking…' : changed ? 'Check this' : 'Continue'}
          </Button>
        </>,
      )}
    </Form>
  )
}
function DockerStep({
  setup,
  busy,
  error,
  footer,
  onInstall,
  onLook,
  onNext,
}: StepProps & {
  onInstall: () => void
  onLook: () => void
  onNext: () => void
}) {
  const { docker, os } = setup.look!
  const job = setup.job?.kind.includes('docker') ? setup.job : null
  const ready = !!docker.version && docker.compose_ok
  const offer = !docker.version && (docker.installed || docker.can_install)
  return (
    <>
      <h2>
        {ready
          ? `Docker ${docker.version} is ready`
          : docker.version
            ? 'Docker Compose is missing or too old'
            : docker.installed
              ? 'Start Docker?'
              : 'Install Docker?'}
      </h2>
      {ready ? (
        <p>The connector itself is not installed yet.</p>
      ) : docker.version ? (
        <p className="max-w-[72ch]">
          Kloud needs Docker Compose 2.23.1 or newer
          {docker.compose ? `, and this server has ${docker.compose}` : ''}.
          Update it the way Docker was installed on {os}, then look again. The{' '}
          <a
            href="https://docs.docker.com/compose/install/linux/"
            target="_blank"
            rel="noreferrer"
            className="underline"
          >
            instructions of Docker
          </a>{' '}
          help.
        </p>
      ) : docker.installed ? (
        <p className="max-w-[72ch]">
          Docker is on the server, but does not run. Kloud can start it, also
          after every restart of the server.
        </p>
      ) : docker.can_install ? (
        <>
          <p className="max-w-[72ch]">
            Kloud can run the installer of Docker on {os}. It adds the packages
            of Docker to the system. These are the commands:
          </p>
          <Commands label="Install Docker" text={setup.commands.docker} />
        </>
      ) : (
        <p className="max-w-[72ch]">
          The installer of Docker does not know {os}. Install Docker with the
          packages of that system, then look again.
        </p>
      )}
      <JobLog job={job} />
      <ErrorMessage message={error || (job?.error ?? '')} />
      {footer(
        ready ? (
          <Button variant="primary" onClick={onNext}>
            Continue
          </Button>
        ) : (
          <>
            <Button
              disabled={busy}
              variant={offer ? 'secondary' : 'primary'}
              onClick={onLook}
            >
              Look again
            </Button>
            {offer && (
              <Button variant="primary" disabled={busy} onClick={onInstall}>
                {busy
                  ? 'Working…'
                  : docker.installed
                    ? 'Start Docker'
                    : 'Install Docker'}
              </Button>
            )}
          </>
        ),
      )}
    </>
  )
}
function InstallStep({
  setup,
  busy,
  error,
  footer,
  onInstall,
  onBack,
  onNext,
}: StepProps & {
  onInstall: (name: string) => void
  onBack: () => void
  onNext: () => void
}) {
  const job = setup.job?.kind === 'install' ? setup.job : null
  const connected = setup.connector?.connected
  return (
    <Form
      onSubmit={(event) => {
        event.preventDefault()
        if (connected) onNext()
        else
          onInstall(
            String(new FormData(event.currentTarget).get('name')).trim(),
          )
      }}
    >
      <h2>
        {connected
          ? `${setup.connector!.name} is connected`
          : job?.state === 'working'
            ? 'Installing the connector'
            : 'Install the connector now?'}
      </h2>
      {connected ? (
        <p>You can deploy to it now. One question is left.</p>
      ) : (
        job?.state !== 'working' && (
          <>
            <p className="max-w-[72ch]">
              This is the last question before anything of Kloud goes on{' '}
              {setup.host}. Kloud then does the same as these commands, as root:
            </p>
            <Commands
              label="Install the connector"
              text={setup.commands.install}
            />
            <Field>
              <FieldLabel htmlFor="server-name">Name in Kloud</FieldLabel>
              <Input
                id="server-name"
                name="name"
                required
                maxLength={100}
                defaultValue={
                  setup.connector?.name ?? setup.look?.name ?? setup.host
                }
              />
            </Field>
          </>
        )
      )}
      <JobLog job={job} />
      <ErrorMessage message={error || (job?.error ?? '')} />
      {footer(
        <>
          {!connected && !setup.connector && (
            <Button type="button" disabled={busy} onClick={onBack}>
              Back
            </Button>
          )}
          <Button variant="primary" disabled={busy}>
            {connected
              ? 'Continue'
              : busy
                ? 'Installing…'
                : job?.state === 'failed'
                  ? 'Try again'
                  : 'Install the connector'}
          </Button>
        </>,
      )}
    </Form>
  )
}
function KeepStep({
  setup,
  busy,
  error,
  onKeep,
  onCheck,
  onDone,
}: Omit<StepProps, 'footer'> & {
  onKeep: (how: 'key' | 'login') => void
  onCheck: () => void
  onDone: () => void
}) {
  const existing = !!setup.connector?.existing
  const [how, setHow] = useState(existing ? 'key' : 'none')
  const job = setup.job?.kind === 'key' ? setup.job : null
  const options = [
    ...(existing
      ? []
      : [
          {
            value: 'none',
            title: 'No, forget the login',
            detail:
              'The connector keeps working. For repairs, you log in to the server yourself.',
          },
        ]),
    {
      value: 'key',
      title: 'Yes, with a key of its own',
      detail:
        'Kloud makes a new key for this server only and lets it log in as root. It keeps working when your password changes, and you can remove it at any time.',
    },
    {
      value: 'login',
      title: 'Yes, with the login I used',
      detail:
        'Stored encrypted. It stops working when you change the password or key.',
    },
  ]
  return (
    <>
      <h2>
        {setup.kept
          ? 'Kloud has a way in'
          : 'Should Kloud be able to log in again?'}
      </h2>
      {setup.kept ? (
        <p className="max-w-[72ch]">
          You can start the connector again from the settings of the server, and
          take this back there.
        </p>
      ) : (
        <>
          <p className="max-w-[72ch] text-muted-foreground">
            Only for repairs, such as a connector that does not start any more.
            Whoever controls this dashboard can then also log in to the server.
          </p>
          <ToggleGroup
            type="single"
            spacing={2}
            aria-label="Should Kloud be able to log in again?"
            className="grid w-full gap-3"
            value={how}
            onValueChange={(value) => value && setHow(value)}
          >
            {options.map(({ value, title, detail }) => (
              <ToggleGroupItem
                key={value}
                value={value}
                variant="outline"
                className="h-auto flex-col items-start gap-1 rounded-lg px-4 py-3 text-left whitespace-normal data-[state=on]:border-primary"
              >
                <span className="font-semibold">{title}</span>
                <span className="text-[13px] font-normal text-muted-foreground">
                  {detail}
                </span>
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          {how === 'key' && (
            <p className="max-w-[72ch] text-[13px] text-muted-foreground">
              It is an Ed25519 key, whichever OpenSSH the server has. Kloud
              cannot make keys that are safe against quantum computers yet. If
              root may not log in over SSH, Kloud adds a user named kloud that
              can become root without a password.
            </p>
          )}
          <div className="flex flex-col items-start gap-2">
            <PostQuantum setup={setup} />
            {!setup.post_quantum && (
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={onCheck}
              >
                Check again
              </Button>
            )}
          </div>
        </>
      )}
      <JobLog job={job} />
      <ErrorMessage message={error || (job?.error ?? '')} />
      {setup.kept || how === 'none' ? (
        <div className="flex flex-wrap gap-2 pt-1">
          <Button variant="primary" disabled={busy} onClick={onDone}>
            {setup.kept ? 'Done' : 'Forget it and finish'}
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2 pt-1">
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={onDone}
          >
            {existing ? 'Cancel' : 'Skip'}
          </Button>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => onKeep(how as 'key' | 'login')}
          >
            {busy
              ? 'Working…'
              : how === 'key'
                ? 'Install the key'
                : 'Keep this login'}
          </Button>
        </div>
      )}
    </>
  )
}

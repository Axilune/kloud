import { createFileRoute, useRouter } from '@tanstack/react-router'
import { startRegistration } from '@simplewebauthn/browser'
import {
  Fingerprint,
  Lock,
  Mail,
  Smartphone,
  type LucideIcon,
} from 'lucide-react'
import QRCode from 'qrcode'
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import type {
  AuthenticationResult,
  FactorMethod,
  SecurityStatus,
} from '@kloud/protocol/auth'
import { api, ApiError, session } from '../api'
import { ErrorMessage } from '../components'
import { FactorVerification } from '../components/factor-verification'
import { StateIcon, StateMark } from '../components/state-mark'
import { Alert, AlertDescription } from '../components/ui/alert'
import { Card } from '../components/ui/card'
import { Button, Input } from '../components/ui/controls'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '../components/ui/field'
import { Form } from '../components/ui/form'
import { Columns, Page, Row, RowList, Section } from '../page'

export const Route = createFileRoute('/_app/account/security')({
  remountDeps: ({ params }) => params,
  loader: async () => ({
    user: await session(),
    security: await api<SecurityStatus>('/auth/security'),
  }),
  component: AccountSecurity,
})
type Enrollment = { method: 'email' | 'totp'; secret?: string; qr?: string }
/** What the open window does, once you have confirmed who you are. */
type Task =
  | { kind: 'passkey' | 'totp' | 'email' | 'codes' }
  | { kind: 'remove'; method: 'email' | 'totp' | 'all' }
  | { kind: 'remove'; method: 'passkey'; id: string; name: string }

const titles = {
  passkey: [
    'Add a passkey',
    'Sign in with only your fingerprint, face or PIN. After your password, a passkey is also one of the second steps.',
  ],
  totp: [
    'Use an authenticator app',
    'An app on your phone makes a new code of six digits every 30 seconds. Kloud asks for one after your password.',
  ],
  email: [
    'Get codes by email',
    'Kloud sends a code to this address after your password.',
  ],
  codes: [
    'Make new recovery codes',
    'You get ten new codes. The ones that you have now stop working.',
  ],
} as const
function describe(task: Task): readonly [title: string, text: string] {
  if (task.kind !== 'remove') return titles[task.kind]
  if (task.method === 'passkey')
    return [
      `Remove ${task.name}`,
      'This passkey can no longer be used to sign in.',
    ]
  if (task.method === 'all')
    return [
      'Turn off every second step',
      'Your passkeys, authenticator app, codes by email and recovery codes are removed. After that, your password alone is enough to sign in.',
    ]
  return task.method === 'totp'
    ? [
        'Turn off the authenticator app',
        'Kloud no longer asks for its codes when you sign in.',
      ]
    : [
        'Turn off codes by email',
        'Kloud no longer sends codes when you sign in.',
      ]
}
const count = (number: number, word: string) =>
  `${number} ${word}${number === 1 ? '' : 's'}`

function AccountSecurity() {
  const [task, setTask] = useState<Task>()
  const { user, security: initial } = Route.useLoaderData()
  const [security, setSecurity] = useState(initial),
    [unlocked, setUnlocked] = useState(false)
  const [challenge, setChallenge] =
    useState<
      Extract<AuthenticationResult, { status: 'second_factor_required' }>
    >()
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('')
  const [savedEmail, setSavedEmail] = useState(user.email ?? '')
  const [savedName, setSavedName] = useState(user.name)
  const [displayName, setDisplayName] = useState(user.name)
  const router = useRouter()
  const [profileEmail, setProfileEmail] = useState(user.email ?? '')
  const [email, setEmail] = useState(initial.email ?? ''),
    [name, setName] = useState(''),
    [code, setCode] = useState('')
  const [enrollment, setEnrollment] = useState<Enrollment>(),
    [codes, setCodes] = useState<string[]>()
  useEffect(() => {
    if (!unlocked) return
    const timeout = setTimeout(() => {
      setUnlocked(false)
      setEnrollment(undefined)
    }, 300000)
    return () => clearTimeout(timeout)
  }, [unlocked])
  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await action()
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        setUnlocked(false)
        setEnrollment(undefined)
        if (e.message === 'Authentication required')
          location.assign('/login?next=/account/security')
      }
      setError(
        e instanceof Error ? e.message : 'Unable to update security settings',
      )
    } finally {
      setBusy(false)
    }
  }
  async function reauth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget,
      password = new FormData(form).get('password')
    form.reset()
    await run(async () => {
      const result = await api<AuthenticationResult>(
        '/auth/security/reauth',
        'POST',
        { password },
      )
      if (result.status === 'authenticated') setUnlocked(true)
      else setChallenge(result)
    })
  }
  function open(next: Task) {
    setError('')
    setNotice('')
    setCode('')
    setName('')
    setEnrollment(undefined)
    setEmail(security.email ?? savedEmail)
    setTask(next)
  }
  function close() {
    if (busy || codes) return
    setTask(undefined)
    setChallenge(undefined)
    setEnrollment(undefined)
    setError('')
  }
  async function finish(result: { recoveryCodes?: string[] }) {
    setCodes(result.recoveryCodes)
    setUnlocked(false)
    setEnrollment(undefined)
    setCode('')
    setSecurity(await api<SecurityStatus>('/auth/security'))
    setNotice('Saved. Every other browser has been signed out.')
    // New codes are shown only once, so the window stays until they are saved.
    if (!result.recoveryCodes) setTask(undefined)
  }
  async function enroll(method: FactorMethod) {
    await run(async () => {
      const result = await api<{
        secret?: string
        uri?: string
        options?: Parameters<typeof startRegistration>[0]['optionsJSON']
      }>('/auth/security/enroll', 'POST', {
        method,
        email: method === 'email' ? email : undefined,
        name: method === 'passkey' ? name || 'Passkey' : undefined,
      })
      if (method === 'passkey') {
        const response = await startRegistration({
          optionsJSON: result.options!,
        })
        await finish(await api('/auth/security/confirm', 'POST', { response }))
      } else {
        setEnrollment({
          method,
          secret: result.secret,
          qr: result.uri
            ? await QRCode.toDataURL(result.uri, { width: 240, margin: 2 })
            : undefined,
        })
        setCode('')
        if (method === 'email')
          setNotice(
            'Code sent. Check your email. You can resend after 60 seconds.',
          )
      }
    })
  }
  async function confirm(event: FormEvent) {
    event.preventDefault()
    await run(async () =>
      finish(await api('/auth/security/confirm', 'POST', { code })),
    )
  }
  const remove = (gone: Extract<Task, { kind: 'remove' }>) =>
    run(async () =>
      finish(
        await api('/auth/security/remove', 'POST', {
          method: gone.method,
          ...(gone.method === 'passkey' ? { credentialId: gone.id } : {}),
        }),
      ),
    )
  const on = (method: FactorMethod) => security.methods.includes(method)
  const left = security.recoveryCodesRemaining
  /** What the window shows after you have confirmed who you are. */
  function step(now: Task) {
    const cancel = (
      <Button type="button" disabled={busy} onClick={close}>
        Cancel
      </Button>
    )
    if (enrollment)
      return (
        <>
          {enrollment.qr && (
            <img
              src={enrollment.qr}
              width={240}
              height={240}
              alt="Scan this QR code with your authenticator app"
              className="max-w-full self-center rounded-md"
            />
          )}
          {enrollment.secret && (
            <p className="text-[13px] text-muted-foreground">
              Or enter this key in the app:{' '}
              <code className="break-all text-foreground">
                {enrollment.secret}
              </code>
            </p>
          )}
          <Form
            onSubmit={(event) => void confirm(event)}
            className="flex flex-col gap-4"
          >
            <Field>
              <FieldLabel>Verification code</FieldLabel>
              <Input
                autoComplete="one-time-code"
                inputMode="numeric"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                required
                maxLength={6}
              />
            </Field>
            <DialogFooter>
              {cancel}
              {enrollment.method === 'email' && (
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() => void enroll('email')}
                >
                  Send it again
                </Button>
              )}
              <Button variant="primary" disabled={busy}>
                Verify and turn on
              </Button>
            </DialogFooter>
          </Form>
        </>
      )
    if (now.kind === 'remove')
      return (
        <DialogFooter>
          {cancel}
          <Button
            variant="destructive"
            disabled={busy}
            onClick={() => void remove(now)}
          >
            {now.method === 'passkey' ? 'Remove passkey' : 'Turn off'}
          </Button>
        </DialogFooter>
      )
    if (now.kind === 'codes')
      return (
        <DialogFooter>
          {cancel}
          <Button
            variant="primary"
            disabled={busy}
            onClick={() =>
              void run(async () =>
                finish(await api('/auth/security/recovery-codes', 'POST')),
              )
            }
          >
            Make new codes
          </Button>
        </DialogFooter>
      )
    const method = now.kind
    return (
      <Form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          void enroll(method)
        }}
      >
        {method === 'passkey' && (
          <Field>
            <FieldLabel>Passkey name</FieldLabel>
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={100}
              placeholder="MacBook"
            />
            <FieldDescription>
              So that you can tell your devices apart.
            </FieldDescription>
          </Field>
        )}
        {method === 'email' && (
          <Field>
            <FieldLabel>Send codes to</FieldLabel>
            <Input
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              maxLength={254}
            />
          </Field>
        )}
        <DialogFooter>
          {cancel}
          <Button variant="primary" disabled={busy}>
            {method === 'passkey'
              ? 'Add passkey'
              : method === 'email'
                ? 'Send a code'
                : 'Show the QR code'}
          </Button>
        </DialogFooter>
      </Form>
    )
  }
  const [title, text] = codes
    ? [
        'Save your recovery codes',
        'Each code works once, after your password. They are shown only now, so keep them somewhere safe.',
      ]
    : task
      ? describe(task)
      : ['', '']
  return (
    <Page
      title="Account and security"
      lead="The same in every organization you belong to."
      actions={
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await api('/auth/logout', 'POST')
              location.assign('/login')
            })
          }
        >
          Sign out
        </Button>
      }
    >
      <ErrorMessage message={task ? '' : error} />
      {notice && !task && (
        <Alert role="status">
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      )}
      <Columns
        side={
          <>
            <Section title="If you lose your devices">
              <Card>
                <div>
                  <p className="font-semibold">
                    {security.methods.length
                      ? `${count(left, 'recovery code')} left`
                      : 'No recovery codes yet'}
                  </p>
                  <p className="mt-1 text-[13px] text-muted-foreground">
                    {security.methods.length
                      ? 'Each one works once, after your password.'
                      : 'You get ten when you turn on a second step.'}
                  </p>
                </div>
                {!!security.methods.length && (
                  <Button
                    size="sm"
                    className="self-start"
                    onClick={() => open({ kind: 'codes' })}
                  >
                    Make new ones
                  </Button>
                )}
              </Card>
            </Section>
            <Section title="Security">
              <Card>
                <ul className="m-0 flex list-none flex-col gap-2 p-0 text-[13px]">
                  <Check done={on('passkey')}>Two ways to sign in</Check>
                  <Check done={!!security.methods.length}>
                    A second step after the password
                  </Check>
                  <Check done={left > 0}>Recovery codes for an emergency</Check>
                </ul>
                {!!security.methods.length && (
                  <Button
                    size="sm"
                    variant="destructive"
                    className="self-start"
                    onClick={() => open({ kind: 'remove', method: 'all' })}
                  >
                    Turn off every second step
                  </Button>
                )}
              </Card>
            </Section>
          </>
        }
      >
        <Section title="You">
          <Card className="gap-5">
            <Form
              className="flex flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault()
                void run(async () => {
                  const saved = await api<{ name: string }>(
                    '/auth/profile/name',
                    'PUT',
                    { name: displayName },
                  )
                  setSavedName(saved.name)
                  setDisplayName(saved.name)
                  setNotice('Your name is saved.')
                  void router.invalidate()
                })
              }}
            >
              <Field>
                <FieldLabel>Your name</FieldLabel>
                <Input
                  autoComplete="name"
                  required
                  maxLength={60}
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  disabled={busy}
                />
                <FieldDescription>What other people see.</FieldDescription>
              </Field>
              <Button
                className="self-start"
                disabled={
                  busy ||
                  !displayName.trim() ||
                  displayName.trim() === savedName
                }
              >
                Save name
              </Button>
            </Form>
            <Form
              className="flex flex-col gap-3 border-t border-border pt-5"
              onSubmit={(event) => {
                event.preventDefault()
                const password = new FormData(event.currentTarget).get(
                  'password',
                )
                void run(async () => {
                  await api('/auth/profile', 'PATCH', {
                    email: profileEmail,
                    password,
                  })
                  setSavedEmail(profileEmail)
                  setNotice(
                    `Saved. From now on you sign in with ${profileEmail}.`,
                  )
                })
              }}
            >
              <Field>
                <FieldLabel>Email address</FieldLabel>
                <Input
                  type="email"
                  autoComplete="email"
                  required
                  maxLength={254}
                  value={profileEmail}
                  onChange={(event) => setProfileEmail(event.target.value)}
                  disabled={busy}
                />
                <FieldDescription>
                  {savedEmail
                    ? 'You sign in with it, and invitations go to it.'
                    : 'You still sign in with your old username. Add your email address to sign in with that from then on.'}
                </FieldDescription>
              </Field>
              {profileEmail !== savedEmail && (
                <Field>
                  <FieldLabel>Current password</FieldLabel>
                  <Input
                    name="password"
                    type="password"
                    autoComplete="current-password"
                    required
                    maxLength={256}
                    disabled={busy}
                  />
                </Field>
              )}
              <Button
                className="self-start"
                disabled={busy || !profileEmail || profileEmail === savedEmail}
              >
                Save email address
              </Button>
            </Form>
          </Card>
        </Section>
        <Section
          title="How you sign in"
          description="Changes here ask for your password first."
        >
          <RowList>
            <Way
              icon={Fingerprint}
              title="Passkeys"
              detail={
                security.passkeyAvailable === false
                  ? 'Passkeys require HTTPS on a domain name or localhost. Use another second step at this address.'
                  : security.passkeys.length
                    ? 'Enough on their own, without your password'
                    : 'Sign in with your fingerprint, face or PIN'
              }
            >
              <Button
                size="sm"
                disabled={security.passkeyAvailable === false}
                onClick={() => open({ kind: 'passkey' })}
              >
                {security.passkeys.length ? 'Add another' : 'Add passkey'}
              </Button>
            </Way>
            {security.passkeys.map((key) => (
              <Way
                key={key.id}
                title={key.name}
                detail={key.rpId ? `For ${key.rpId}` : undefined}
              >
                <Button
                  size="sm"
                  aria-label={`Remove ${key.name}`}
                  onClick={() =>
                    open({
                      kind: 'remove',
                      method: 'passkey',
                      id: key.id,
                      name: key.name,
                    })
                  }
                >
                  Remove
                </Button>
              </Way>
            ))}
            <Way
              icon={Lock}
              title="Password"
              detail="You also need it to change anything here"
            >
              <StateMark state="done" label="Set" />
            </Way>
            <Way
              icon={Smartphone}
              title="Authenticator app"
              detail={
                security.totpAvailable
                  ? 'A code of six digits, after your password'
                  : 'An administrator must set AUTH_ENCRYPTION_KEY on the dashboard first'
              }
            >
              <OnOff on={on('totp')} />
              <Button
                size="sm"
                disabled={!security.totpAvailable}
                aria-label={
                  on('totp')
                    ? 'Replace the authenticator app'
                    : 'Turn on the authenticator app'
                }
                onClick={() => open({ kind: 'totp' })}
              >
                {on('totp') ? 'Replace' : 'Turn on'}
              </Button>
              {on('totp') && (
                <Button
                  size="sm"
                  aria-label="Turn off the authenticator app"
                  onClick={() => open({ kind: 'remove', method: 'totp' })}
                >
                  Turn off
                </Button>
              )}
            </Way>
            <Way
              icon={Mail}
              title="Code by email"
              detail={
                !security.emailAvailable
                  ? 'An administrator must set up sending email (SMTP) first'
                  : on('email') && security.email
                    ? `To ${security.email}, after your password`
                    : 'A code to your email address, after your password'
              }
            >
              <OnOff on={on('email')} />
              <Button
                size="sm"
                disabled={!security.emailAvailable}
                aria-label={
                  on('email')
                    ? 'Change the address for codes'
                    : 'Turn on codes by email'
                }
                onClick={() => open({ kind: 'email' })}
              >
                {on('email') ? 'Change' : 'Turn on'}
              </Button>
              {on('email') && (
                <Button
                  size="sm"
                  aria-label="Turn off codes by email"
                  onClick={() => open({ kind: 'remove', method: 'email' })}
                >
                  Turn off
                </Button>
              )}
            </Way>
          </RowList>
        </Section>
      </Columns>
      <Dialog
        open={!!task}
        onOpenChange={(next) => {
          if (!next) close()
        }}
      >
        <DialogContent
          showCloseButton={!codes}
          onInteractOutside={(event) => event.preventDefault()}
        >
          <DialogHeader className="pr-6">
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{text}</DialogDescription>
          </DialogHeader>
          <ErrorMessage message={error} />
          {notice && !codes && (
            <p role="status" className="text-[13px]">
              {notice}
            </p>
          )}
          {codes ? (
            <>
              <ul className="m-0 grid list-none gap-2 rounded-md bg-rail p-3.5 font-mono text-[13px] sm:grid-cols-2">
                {codes.map((value) => (
                  <li key={value}>{value}</li>
                ))}
              </ul>
              <DialogFooter>
                <Button
                  onClick={() => {
                    const url = URL.createObjectURL(
                      new Blob([codes.join('\n')], { type: 'text/plain' }),
                    )
                    const link = document.createElement('a')
                    link.href = url
                    link.download = 'kloud-recovery-codes.txt'
                    link.click()
                    setTimeout(() => URL.revokeObjectURL(url), 1000)
                  }}
                >
                  Download recovery codes
                </Button>
                <Button
                  variant="primary"
                  onClick={() => {
                    setCodes(undefined)
                    setTask(undefined)
                  }}
                >
                  I have saved these codes
                </Button>
              </DialogFooter>
            </>
          ) : !task ? null : unlocked ? (
            step(task)
          ) : challenge ? (
            <FactorVerification
              challenge={challenge}
              onComplete={() => {
                setChallenge(undefined)
                setUnlocked(true)
              }}
              onCancel={() => setChallenge(undefined)}
            />
          ) : (
            <Form
              onSubmit={(event) => void reauth(event)}
              className="flex flex-col gap-4"
            >
              <Field>
                <FieldLabel>Current password</FieldLabel>
                <Input
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  required
                  maxLength={256}
                />
                <FieldDescription>
                  Kloud asks for it before every change to how you sign in.
                </FieldDescription>
              </Field>
              <DialogFooter>
                <Button type="button" disabled={busy} onClick={close}>
                  Cancel
                </Button>
                <Button variant="primary" disabled={busy}>
                  Continue
                </Button>
              </DialogFooter>
            </Form>
          )}
        </DialogContent>
      </Dialog>
    </Page>
  )
}

function OnOff({ on }: { on: boolean }) {
  return on ? (
    <StateMark state="done" label="On" />
  ) : (
    <StateMark state="new" label="Off" />
  )
}
/** One way to sign in. Without an icon it belongs to the row above. */
function Way({
  icon: Icon,
  title,
  detail,
  children,
}: {
  icon?: LucideIcon
  title: string
  detail?: string
  children: ReactNode
}) {
  return (
    <Row
      icon={
        <span
          aria-hidden="true"
          className="w-[18px] shrink-0 self-start pt-0.5 text-muted-foreground"
        >
          {Icon && <Icon className="size-[18px]" />}
        </span>
      }
      title={title}
      detail={detail}
    >
      {children}
    </Row>
  )
}
function Check({ done, children }: { done: boolean; children: string }) {
  return (
    <li className="flex items-baseline gap-2">
      <StateIcon state={done ? 'done' : 'new'} />
      <span className={done ? undefined : 'text-muted-foreground'}>
        {children}
        {!done && <span className="sr-only">, not yet</span>}
      </span>
    </li>
  )
}

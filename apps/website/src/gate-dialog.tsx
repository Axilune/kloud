import { Plus, X } from 'lucide-react'
import { useState } from 'react'
import { api } from './api'
import { ErrorMessage } from './components'
import { useConfirmation } from './components/ui/confirmation-dialog'
import { Button, Input, Textarea } from './components/ui/controls'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from './components/ui/dialog'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from './components/ui/field'
import { Form } from './components/ui/form'
import { Switch } from './components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from './components/ui/toggle-group'
import { useAction } from './use-action'

/** A login in front of a domain, without its passwords. */
export interface GateInfo {
  mode: 'form' | 'basic'
  /** An empty name is one password for everyone. */
  logins: string[]
  open: string[]
}
export function describeGate(gate: GateInfo | null | undefined) {
  if (!gate) return ''
  const who = !gate.logins[0]
    ? 'a password'
    : gate.logins.length === 1
      ? 'one login'
      : `${gate.logins.length} logins`
  return `Visitors need ${who}${gate.open.length ? `, except for ${gate.open.join(', ')}` : ''}.`
}

const modes = [
  {
    value: 'form',
    title: 'Login page',
    detail: 'A page with a form. People stay logged in for 30 days.',
  },
  {
    value: 'basic',
    title: 'Browser prompt',
    detail: 'Basic auth, which also works for scripts and other programs.',
  },
] as const
interface Login {
  key: number
  username: string
  password: string
  /** It has a password already. */
  saved: boolean
}
let count = 0
const login = (username = '', saved = false): Login => ({
  key: ++count,
  username,
  password: '',
  saved,
})

/** `path` is the route or tunnel the hostname belongs to. */
export function GateDialog({
  path,
  hostname,
  gate,
  onClose,
  onSaved,
}: {
  path: string
  hostname: string
  gate?: GateInfo | null
  onClose: () => void
  onSaved: () => void
}) {
  const { busy, error, setError, run } = useAction(onSaved)
  const { confirm, confirmationDialog } = useConfirmation()
  const [mode, setMode] = useState<GateInfo['mode']>(gate?.mode ?? 'form')
  const [names, setNames] = useState(!!gate?.logins[0])
  const [logins, setLogins] = useState(
    gate?.logins[0] ? gate.logins.map((name) => login(name, true)) : [login()],
  )
  const [shared, setShared] = useState('')
  const [open, setOpen] = useState(gate?.open.join('\n') ?? '')
  const sharedSaved = !!gate && !gate.logins[0]
  const change = (key: number, value: Partial<Login>) =>
    setLogins((old) =>
      old.map((item) => (item.key === key ? { ...item, ...value } : item)),
    )
  const secret = (password: string) => (password ? { password } : {})
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        {confirmationDialog}
        <DialogTitle className="[overflow-wrap:anywhere]">
          Login for {hostname}
        </DialogTitle>
        <DialogDescription>
          Visitors log in before anything reaches the app. The server checks it
          itself, so it also works while this dashboard is off.
        </DialogDescription>
        <Form
          onChange={() => error && setError('')}
          onSubmit={(event) => {
            event.preventDefault()
            void run('save', async () => {
              await api(`${path}/gate`, 'PUT', {
                mode,
                logins: names
                  ? logins.map((item) => ({
                      username: item.username.trim(),
                      ...secret(item.password),
                    }))
                  : [{ username: '', ...secret(shared) }],
                open: open
                  .split('\n')
                  .map((line) => line.trim())
                  .filter(Boolean),
              })
              onClose()
            })
          }}
        >
          <ToggleGroup
            type="single"
            spacing={2}
            aria-label="How visitors log in"
            className="grid w-full gap-3 sm:grid-cols-2"
            value={mode}
            onValueChange={(value) =>
              value && setMode(value as GateInfo['mode'])
            }
          >
            {modes.map(({ value, title, detail }) => (
              <ToggleGroupItem
                key={value}
                value={value}
                variant="outline"
                className="h-auto flex-col items-start justify-start gap-1 rounded-lg px-4 py-3 text-left whitespace-normal data-[state=on]:border-primary"
              >
                <span className="font-semibold">{title}</span>
                <span className="text-[13px] font-normal text-muted-foreground">
                  {detail}
                </span>
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <Field orientation="horizontal" className="items-start">
            <Switch
              id="gate-names"
              checked={names}
              onCheckedChange={setNames}
            />
            <FieldContent>
              <FieldLabel htmlFor="gate-names">
                Ask for a username too
              </FieldLabel>
              <FieldDescription>
                {names
                  ? 'Everyone gets their own login, which you can remove later.'
                  : `One password for everyone.${mode === 'basic' ? ' The browser still asks for a name, and any name works.' : ''}`}
              </FieldDescription>
            </FieldContent>
          </Field>
          {names ? (
            <FieldSet className="flex flex-col gap-3">
              <FieldLegend>Logins</FieldLegend>
              {logins.map((item, index) => (
                <div key={item.key} className="flex items-center gap-2">
                  <Input
                    required
                    aria-label={`Username ${index + 1}`}
                    placeholder="Username"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    maxLength={100}
                    className="min-w-0 flex-1"
                    value={item.username}
                    onChange={(event) =>
                      // Another name is another login, with its own password.
                      change(item.key, {
                        username: event.target.value,
                        saved: !!gate?.logins.includes(
                          event.target.value.trim(),
                        ),
                      })
                    }
                  />
                  <Input
                    type="password"
                    required={!item.saved}
                    aria-label={`Password ${index + 1}`}
                    placeholder={item.saved ? 'Unchanged' : 'Password'}
                    autoComplete="new-password"
                    minLength={8}
                    maxLength={200}
                    className="min-w-0 flex-1"
                    value={item.password}
                    onChange={(event) =>
                      change(item.key, { password: event.target.value })
                    }
                  />
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    disabled={logins.length === 1}
                    aria-label={`Remove ${item.username || `login ${index + 1}`}`}
                    onClick={() =>
                      setLogins((old) =>
                        old.filter((other) => other.key !== item.key),
                      )
                    }
                  >
                    <X aria-hidden="true" />
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                className="self-start"
                disabled={logins.length >= 50}
                onClick={() => setLogins((old) => [...old, login()])}
              >
                <Plus aria-hidden="true" />
                Add login
              </Button>
            </FieldSet>
          ) : (
            <Field>
              <FieldLabel htmlFor="gate-password">Password</FieldLabel>
              <Input
                id="gate-password"
                type="password"
                required={!sharedSaved}
                placeholder={sharedSaved ? 'Unchanged' : ''}
                autoComplete="new-password"
                minLength={8}
                maxLength={200}
                value={shared}
                onChange={(event) => setShared(event.target.value)}
              />
              <FieldDescription>
                At least 8 characters. A new one logs everyone out.
              </FieldDescription>
            </Field>
          )}
          <Field>
            <FieldLabel htmlFor="gate-open">
              Paths without a login (optional)
            </FieldLabel>
            <Textarea
              id="gate-open"
              rows={2}
              spellCheck={false}
              className="font-mono text-[13px]"
              placeholder="/api/webhook"
              value={open}
              onChange={(event) => setOpen(event.target.value)}
            />
            <FieldDescription>
              One per line, including everything below it. For webhooks and
              other programs that cannot log in.
            </FieldDescription>
          </Field>
          <p className="text-[13px] text-muted-foreground">
            {mode === 'basic'
              ? 'The app must not use the Authorization header itself, as the browser can only send one. If it does, choose the login page.'
              : 'Phone apps and other programs cannot fill in the page. Leave their paths open, or choose the browser prompt.'}{' '}
            If the app also has an open port on the server, people can still
            reach it there without this login.
          </p>
          <ErrorMessage message={error} />
          <DialogFooter>
            {gate && (
              <Button
                type="button"
                variant="destructive"
                disabled={!!busy}
                className="sm:mr-auto"
                onClick={async () => {
                  if (
                    await confirm({
                      title: `Turn off the login for ${hostname}?`,
                      description:
                        'Everyone who knows the address can then open the app.',
                      actionLabel: 'Turn off',
                      variant: 'destructive',
                    })
                  )
                    void run('remove', async () => {
                      await api(`${path}/gate`, 'DELETE')
                      onClose()
                    })
                }}
              >
                Turn off
              </Button>
            )}
            <Button type="button" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!!busy}>
              {busy === 'save'
                ? 'Saving…'
                : gate
                  ? 'Save'
                  : 'Turn on the login'}
            </Button>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  )
}

import { Link } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { api, type Connector } from '../api'
import { ErrorMessage, useLive } from '../components'
import { StateMark } from '../components/state-mark'
import { Card } from '../components/ui/card'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { Button } from '../components/ui/controls'
import { Facts, Section } from '../page'
import { useAction } from '../use-action'
import { ago } from '../workspace'
import { Commands, JobLog, type Setup } from './add-server'

interface Access {
  host: string
  port: number
  username: string
  kind: 'key' | 'login'
  fingerprint: string
  public_key: string | null
  made_user: boolean
  post_quantum: boolean
  created: string
  used: string | null
}

/** How Kloud can log in to a server when its connector does not run. */
export function WayIn({ server }: { server: Connector }) {
  const [turn, setTurn] = useState(0)
  const refresh = () => setTurn((n) => n + 1)
  const { data, error: loadError } = useLive<{ access: Access | null }>(
    `/connectors/${server.id}/ssh`,
    turn,
  )
  const { busy, error, setError, run } = useAction(refresh)
  const { confirm, confirmationDialog } = useConfirmation()
  const [setup, setSetup] = useState<Setup>()
  const [message, setMessage] = useState('')
  const job = setup?.job
  const working = job?.state === 'working'
  useEffect(() => {
    if (!setup || !working) return
    const timer = setInterval(() => {
      void api<Setup>(`/server-setups/${setup.id}`).then(
        (next) => {
          setSetup(next)
          if (next.job?.state === 'working') return
          refresh()
          // The connection is not needed any longer.
          void api(`/server-setups/${setup.id}`, 'DELETE').catch(() => {})
        },
        (e: Error) => {
          setError(e.message)
          setSetup(undefined)
        },
      )
    }, 1500)
    return () => clearInterval(timer)
  }, [working, setup?.id])
  const access = data?.access
  const start = (path?: 'repair' | 'forget' | 'keep') =>
    run(path ?? 'check', async () => {
      setMessage('')
      setSetup(undefined)
      const next = await api<Setup>('/server-setups/known', 'POST', {
        connector_id: server.id,
      })
      if (!path) {
        await api(`/server-setups/${next.id}`, 'DELETE')
        setMessage(
          `It works. ${next.look?.os ?? 'The server'} answered, and Kloud became root.`,
        )
        return
      }
      setSetup(
        await api<Setup>(
          `/server-setups/${next.id}/${path}`,
          'POST',
          path === 'keep' ? { how: 'key' } : {},
        ),
      )
    })
  const off = !!busy || working
  return (
    <Section
      title="SSH for repairs"
      description="Lets Kloud log in when its connector does not answer."
    >
      {confirmationDialog}
      <Card>
        {data && !access && (
          <>
            <div>
              <p className="font-semibold">
                Kloud cannot log in to this server
              </p>
              <p className="text-[13px] text-muted-foreground">
                Everything works without it.
              </p>
            </div>
            <Button asChild className="self-start">
              <Link to="/servers/add" search={{ server: server.id } as never}>
                Let Kloud log in
              </Link>
            </Button>
          </>
        )}
        {access && (
          <>
            <StateMark
              state="done"
              label={`Kloud can log in as ${access.username}`}
              className="whitespace-normal"
            />
            <Facts
              items={[
                [
                  'Login',
                  `${access.username} at ${access.host}${access.port === 22 ? '' : `, port ${access.port}`}`,
                ],
                [
                  'With',
                  access.kind === 'key'
                    ? `A key that Kloud made${access.username === 'root' ? '' : ', for a user that is as powerful as root'}`
                    : 'The login that was entered, stored encrypted',
                ],
                [
                  'Connection',
                  access.post_quantum
                    ? 'Encrypted, also against future quantum computers'
                    : 'Encrypted, without post-quantum protection',
                ],
                ['Last used', access.used ? ago(access.used) : 'Never'],
              ]}
            />
            {access.public_key && (
              <Commands
                label="Public key in authorized_keys"
                text={access.public_key}
              />
            )}
            <div className="flex flex-wrap gap-2">
              <Button disabled={off} onClick={() => void start()}>
                {busy === 'check' ? 'Trying…' : 'Try it'}
              </Button>
              <Button
                disabled={off}
                onClick={async () => {
                  if (
                    await confirm({
                      title: `Start the connector of ${server.name} again?`,
                      description:
                        'Your apps keep running. Kloud cannot show or change them for about a minute.',
                      actionLabel: 'Start it again',
                    })
                  )
                    void start('repair')
                }}
              >
                Start the connector again
              </Button>
              <Button
                disabled={off}
                onClick={async () => {
                  if (
                    await confirm({
                      title:
                        access.kind === 'key'
                          ? 'Replace the key?'
                          : 'Use a key instead?',
                      description:
                        access.kind === 'key'
                          ? 'Kloud adds a new key, tries it, and then removes the old one from the server.'
                          : 'Kloud makes a key for this server and lets it log in as root. It then forgets the login it has now.',
                      actionLabel: 'Make a new key',
                    })
                  )
                    void start('keep')
                }}
              >
                {access.kind === 'key'
                  ? 'Replace the key'
                  : 'Use a key instead'}
              </Button>
              <Button
                variant="destructive"
                disabled={off}
                onClick={async () => {
                  if (
                    await confirm({
                      title: 'Take this way in back?',
                      description:
                        access.kind === 'key'
                          ? `Kloud removes its key${access.made_user ? ' and the user it made' : ''} from the server, and then forgets it. Other keys stay.`
                          : 'Kloud forgets the login. Nothing changes on the server.',
                      actionLabel: 'Take it back',
                      variant: 'destructive',
                    })
                  )
                    void (access.kind === 'key'
                      ? start('forget')
                      : run('forget', () =>
                          api(`/connectors/${server.id}/ssh`, 'DELETE'),
                        ))
                }}
              >
                Take it back
              </Button>
            </div>
            {error && access.kind === 'key' && (
              <p className="max-w-[72ch] text-[13px] text-muted-foreground">
                If the server is gone,{' '}
                <Button
                  variant="link"
                  className="h-auto"
                  disabled={off}
                  onClick={() =>
                    void run('drop', () =>
                      api(`/connectors/${server.id}/ssh`, 'DELETE'),
                    )
                  }
                >
                  forget the key only in Kloud
                </Button>
                . It is then useless, but its line stays in authorized_keys.
              </p>
            )}
          </>
        )}
        {job && <JobLog job={job} />}
        {message && <p role="status">{message}</p>}
        {job?.state === 'done' && <p role="status">Done.</p>}
        <ErrorMessage message={error || job?.error || loadError} />
      </Card>
    </Section>
  )
}

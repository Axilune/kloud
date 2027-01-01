/**
 * Runs scripts on a server over SSH, for adding it and for repairs. Passwords
 * travel inside the encrypted connection only: never as an argument, in a
 * variable or in a file, where others on that server could read them.
 */
import { createHash } from 'node:crypto'
import ssh2, { type Client, type ClientChannel } from 'ssh2'

export class SshProblem extends Error {
  constructor(
    public code:
      | 'unreachable'
      | 'host-key'
      | 'login'
      | 'root'
      | 'root-denied'
      | 'private-key'
      | 'timeout'
      | 'failed',
    message: string,
  ) {
    super(message)
  }
}
export interface Place {
  host: string
  port: number
}
export interface Login {
  username: string
  password?: string
  privateKey?: string
  passphrase?: string
}
/** How the person who logs in becomes root. */
export interface Root {
  via: 'none' | 'sudo' | 'su'
  password?: string
}

export const fingerprint = (key: Buffer) =>
  `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`
/** Such as ssh-ed25519: every key begins with the name of its kind. */
export const keyKind = (key: Buffer) =>
  key.subarray(4, 4 + key.readUInt32BE(0)).toString('latin1')

function explain(error: Error & { code?: string; level?: string }, at: Place) {
  const where = `${at.host}:${at.port}`
  if (error instanceof SshProblem) return error
  if (error.level === 'client-authentication')
    return new SshProblem('login', 'The server did not accept this login.')
  if (error.code === 'ECONNREFUSED')
    return new SshProblem(
      'unreachable',
      `${where} refused the connection. Check the port and whether SSH is turned on.`,
    )
  if (error.code === 'ENOTFOUND' || error.code === 'EAI_AGAIN')
    return new SshProblem('unreachable', `There is no server named ${at.host}.`)
  if (
    error.level === 'client-timeout' ||
    ['ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH'].includes(error.code ?? '')
  )
    return new SshProblem(
      'unreachable',
      `${where} did not answer. Check the address, and whether its firewall lets this dashboard in.`,
    )
  return new SshProblem('failed', `The connection failed: ${error.message}`)
}

export interface Connection {
  client: Client
  hostKey: Buffer
  /** Agreed with a method that is also safe against quantum computers. */
  postQuantum: boolean
}
function connect(
  at: Place,
  login: Login | undefined,
  known: Buffer | undefined,
): Promise<Connection> {
  return new Promise((resolve, reject) => {
    const client = new ssh2.Client()
    let hostKey: Buffer | undefined,
      postQuantum = false,
      asked = false,
      strange = '',
      changed = false
    const give = () => resolve({ client, hostKey: hostKey!, postQuantum })
    const fail = (error: Error) => {
      client.destroy()
      // Without a login, this is where reading the key of the server ends.
      if (!login && hostKey && !changed) return give()
      reject(
        changed
          ? new SshProblem(
              'host-key',
              'This server now shows another key than before. It may have been reinstalled, or somebody is in between. Nothing was sent to it.',
            )
          : strange
            ? new SshProblem('login', strange)
            : explain(error, at),
      )
    }
    client.on('handshake', (negotiated) => {
      postQuantum = /mlkem|sntrup/.test(negotiated.kex)
    })
    client.on('ready', give)
    client.on('error', fail)
    client.on('close', () => fail(new Error('the server closed it')))
    client.on(
      'keyboard-interactive',
      (_name, _text, _lang, prompts, answer) => {
        if (!prompts.length) return answer([])
        if (
          prompts.length === 1 &&
          !asked &&
          /passw/i.test(prompts[0]!.prompt)
        ) {
          asked = true
          return answer([login?.password ?? ''])
        }
        if (!asked || !/passw/i.test(prompts[0]!.prompt))
          strange =
            'This server asks for more than a password, such as a code. Use a key, or install the connector yourself.'
        answer([])
        client.end()
      },
    )
    const methods = [
      ...(login?.privateKey ? ['publickey'] : []),
      ...(login?.password !== undefined
        ? ['password', 'keyboard-interactive']
        : []),
    ]
    try {
      client.connect({
        host: at.host,
        port: at.port,
        username: login?.username ?? 'kloud',
        ...(login?.privateKey
          ? { privateKey: login.privateKey, passphrase: login.passphrase }
          : {}),
        ...(login?.password === undefined ? {} : { password: login.password }),
        tryKeyboard: login?.password !== undefined,
        // Only what was entered, and nothing at all while reading the key.
        authHandler: methods as never,
        hostVerifier: (key: Buffer) => {
          changed = !!known && !known.equals(key)
          hostKey ??= Buffer.from(key)
          return !changed
        },
        readyTimeout: 20000,
        keepaliveInterval: 15000,
        keepaliveCountMax: 4,
      })
    } catch (error) {
      reject(
        new SshProblem(
          'private-key',
          /passphrase/i.test((error as Error).message)
            ? 'This key needs its passphrase, or the passphrase is wrong.'
            : 'This private key could not be read.',
        ),
      )
    }
  })
}
/** Only asks the server who it is. Does not try to log in. */
export async function readHostKey(at: Place) {
  const { client, hostKey, postQuantum } = await connect(
    at,
    undefined,
    undefined,
  )
  client.destroy()
  return { hostKey, postQuantum }
}
export const logIn = (at: Place, login: Login, hostKey: Buffer) =>
  connect(at, login, hostKey)

const ready = 'kloud-ready',
  go = 'kloud-go'
/**
 * Runs as root. `sudo` and `su` read the password from standard input, and the
 * script follows once they let us through. What they left unread is skipped.
 */
const boot = `echo ${ready}; while IFS= read -r line; do [ "$line" = ${go} ] && exec sh -s; done`
const commands = (root: Root) =>
  root.via === 'none'
    ? 'sh -s'
    : root.via === 'sudo'
      ? root.password === undefined
        ? 'sudo -n sh -s'
        : `env LC_ALL=C sudo -S -p "" sh -c '${boot}'`
      : `env LC_ALL=C su root -c '${boot}'`

export interface Result {
  code: number
  out: string
  err: string
}
export function runScript(
  connection: Pick<Connection, 'client'>,
  script: string,
  {
    root = { via: 'none' },
    timeout = 30000,
    signal,
    onText,
  }: {
    root?: Root
    timeout?: number
    signal?: AbortSignal
    onText?: (text: string) => void
  } = {},
): Promise<Result> {
  // The shell has to read all of it before a command can take the rest.
  const text = `main() {\nPATH="$PATH:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"; LC_ALL=C; export PATH LC_ALL\n${script}\n}\nmain </dev/null\n`
  return new Promise((resolve, reject) => {
    const lost = () =>
      reject(
        new SshProblem(
          'failed',
          'The connection to the server was lost. Log in again.',
        ),
      )
    const start = (error: Error | undefined, channel: ClientChannel) => {
      if (error) return reject(new SshProblem('failed', error.message))
      const waits = root.password !== undefined
      let through = !waits,
        out = '',
        err = '',
        code: number | null = null,
        settled = false
      const finish = (problem?: Error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', stop)
        if (!problem) return resolve({ code: code ?? 1, out, err })
        channel.close()
        reject(problem)
      }
      const stop = () => finish(new SshProblem('failed', 'Stopped'))
      const timer = setTimeout(
        () =>
          finish(
            new SshProblem(
              through ? 'timeout' : 'root',
              through
                ? 'The server took too long.'
                : 'The server did not accept this password.',
            ),
          ),
        timeout,
      )
      signal?.addEventListener('abort', stop)
      if (signal?.aborted) return stop()
      const refused = () => {
        if (through) return
        if (/not in the sudoers|may not run|not allowed/i.test(err))
          finish(
            new SshProblem('root-denied', 'This user may not become root.'),
          )
        else if (
          /a terminal is required|must have a tty|from a terminal/i.test(err)
        )
          finish(
            new SshProblem(
              'root-denied',
              'This server only lets people become root in a terminal. Install the connector yourself, or log in as root.',
            ),
          )
        else if (/not found|no such file/i.test(err))
          finish(
            new SshProblem(
              'root-denied',
              `There is no ${root.via} on this server.`,
            ),
          )
        else if (/try again|incorrect|failure|denied/i.test(err))
          finish(
            new SshProblem('root', 'The server did not accept this password.'),
          )
      }
      channel.setEncoding('utf8')
      channel.stderr.setEncoding('utf8')
      channel.on('data', (part: string) => {
        out = (out + part).slice(-200000)
        if (through) return onText?.(part)
        const at = out.indexOf(ready)
        if (at < 0) return
        through = true
        out = out.slice(at + ready.length).replace(/^\r?\n/, '')
        err = ''
        channel.end(`${go}\n${text}`)
      })
      channel.stderr.on('data', (part: string) => {
        err = (err + part).slice(-20000)
        if (through) onText?.(part)
        else refused()
      })
      channel.on('exit', (value: number | null) => (code = value))
      channel.on('error', (problem: Error) =>
        finish(new SshProblem('failed', problem.message)),
      )
      channel.on('close', () => {
        refused()
        if (!through && !settled)
          return finish(
            new SshProblem('root', 'The server did not accept this password.'),
          )
        finish()
      })
      if (waits) channel.write(`${root.password}\n`)
      else channel.end(text)
    }
    try {
      connection.client.exec(commands(root), start)
    } catch {
      lost()
    }
  })
}
/** Safe inside single quotes of a shell. */
export const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

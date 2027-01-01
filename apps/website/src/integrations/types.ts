import {
  GitBranch,
  Globe,
  KeyRound,
  Lock,
  Server,
  type LucideIcon,
} from 'lucide-react'

export type Problem = 'refused' | 'repository' | 'unreachable' | 'host_key'
interface Checked {
  id: string
  name: string
  checked: string | null
  problem: Problem | null
  problem_since: string | null
  all_projects: boolean
  projects: string[]
}
export interface GitRow extends Checked {
  provider: string
  origin: string
  mine: boolean
  /** Who added it. Nobody, when it is shared with every project. */
  owner: string | null
  account?: string
  manage_url?: string
  public_key?: string
  fingerprint?: string
  host_keys?: string[]
  apps: { project: string; slug: string; name: string }[]
  other_apps: number
}
export interface DomainRow extends Checked {
  owner_project: string | null
  enabled: boolean
  zones: string[]
}
export interface ProjectChoice {
  slug: string
  name: string
  standalone: boolean
  space: string | null
  manage: boolean
}
export interface IntegrationList {
  can: {
    connect: boolean
    any_server: boolean
    share_all: boolean
    domains: 'shared' | 'project' | 'none'
  }
  projects: ProjectChoice[]
  git: GitRow[]
  dns: DomainRow[]
}
export type Kind =
  'github' | 'github_token' | 'forgejo' | 'ssh' | 'http' | 'cloudflare'

export interface Draft {
  owner: 'me' | 'organization'
  organization: string
  host: string
  username: string
  token: string
  mode: 'new' | 'own'
  private_key: string
  repository: string
  name: string
  who: 'me' | 'projects' | 'all'
  projects: string[]
  /** For someone who can only add domains to a project of their own. */
  project: string
  zones?: string[]
}
export type DraftText = {
  [Key in keyof Draft]-?: Draft[Key] extends string ? Key : never
}[keyof Draft]

export interface FieldText {
  key: DraftText
  label: string
  help?: string
  placeholder?: string
  secret?: boolean
  area?: boolean
  options?: [string, string][]
  shown?: (draft: Draft) => boolean
  /** Shown when it is left empty. Without one it is optional. */
  missing?: string
}
export interface KindText {
  label: string
  icon: LucideIcon
  group: 'git' | 'domains'
  pick?: string
  title: string
  description: string
  go: string
  /** While the main button works. */
  doing: string
  name: string
  fields: FieldText[]
}
const label = 'Only a label, so you can tell your connections apart.'
const named = (help = label): FieldText => ({
  key: 'name',
  label: 'Name in Kloud',
  help,
  missing: 'Give it a name.',
})
const stored = 'Kloud stores it encrypted and never shows it again.'

export const kinds: Record<Kind, KindText> = {
  github: {
    label: 'GitHub',
    icon: GitBranch,
    group: 'git',
    pick: 'Deploys when you push. You choose which repositories it can read.',
    title: 'Connect GitHub',
    description:
      'GitHub opens in a new window. You create a small app there that belongs to you, and choose the repositories it can read.',
    go: 'Continue on GitHub',
    doing: 'Opening GitHub…',
    name: 'GitHub',
    fields: [
      {
        key: 'owner',
        label: 'Where are the repositories?',
        options: [
          ['me', 'My own account'],
          ['organization', 'An organization'],
        ],
      },
      {
        key: 'organization',
        label: 'Organization',
        help: 'The name in its link: github.com/name.',
        placeholder: 'my-team',
        shown: (draft) => draft.owner === 'organization',
        missing: 'Enter the name of the organization.',
      },
    ],
  },
  github_token: {
    label: 'GitHub, access token',
    icon: GitBranch,
    group: 'git',
    title: 'Connect GitHub with a token',
    description: 'For when you cannot add an app on GitHub.',
    go: 'Connect',
    doing: 'Checking…',
    name: 'GitHub token',
    fields: [
      {
        key: 'token',
        label: 'Access token',
        help: `Paste the token GitHub showed you. ${stored}`,
        secret: true,
        missing: 'Paste the token you created on GitHub.',
      },
      named(),
    ],
  },
  forgejo: {
    label: 'Forgejo or Gitea',
    icon: Server,
    group: 'git',
    pick: 'Your own Git server, with an access token.',
    title: 'Connect Forgejo or Gitea',
    description: 'Kloud reads your repositories with an access token.',
    go: 'Connect',
    doing: 'Checking…',
    name: 'Forgejo',
    fields: [
      {
        key: 'host',
        label: 'Server address',
        help: 'Where you open Forgejo in your browser.',
        placeholder: 'https://git.example.com',
        missing: 'Enter the address, starting with https://.',
      },
      {
        key: 'username',
        label: 'Your username there',
        help: 'The account that the token belongs to.',
        missing: 'Enter the username that the token belongs to.',
      },
      {
        key: 'token',
        label: 'Access token',
        help: `In Forgejo, open Settings, then Applications, and create a token that can read and write repositories. Writing lets Kloud add the webhook that deploys when you push. ${stored}`,
        secret: true,
        missing: 'Paste the access token.',
      },
      named(),
    ],
  },
  ssh: {
    label: 'SSH key',
    icon: KeyRound,
    group: 'git',
    pick: 'For any Git server, and links that start with git@.',
    title: 'Add an SSH key',
    description:
      'Kloud signs in with this key, and a server lets it in because it knows the public half. It works with GitHub, GitLab, Forgejo and any other Git server.',
    go: 'Create key',
    doing: 'Creating…',
    name: 'SSH key',
    fields: [
      {
        key: 'host',
        label: 'Git server',
        help: 'The part after git@ in the repository’s SSH link.',
        placeholder: 'github.com',
        missing: 'Enter the server, such as github.com.',
      },
      {
        key: 'mode',
        label: 'Key',
        options: [
          ['new', 'Create a new key for me'],
          ['own', 'Use a key I already have'],
        ],
        help: 'A new key is the safer choice, because nothing else uses it.',
      },
      {
        key: 'private_key',
        label: 'Private key',
        help: 'The whole file, from BEGIN to END. It stays in this window until you save, then Kloud stores it encrypted.',
        placeholder: '-----BEGIN OPENSSH PRIVATE KEY-----',
        area: true,
        shown: (draft) => draft.mode === 'own',
        missing: 'Paste the private key.',
      },
      named('Only a label, so you can tell your keys apart.'),
    ],
  },
  http: {
    label: 'Username and password',
    icon: Lock,
    group: 'git',
    pick: 'For any Git server, and links that start with https://.',
    title: 'Add a username and password',
    description:
      'Kloud signs in with these when it reads a repository over https. This is also called HTTP basic auth.',
    go: 'Save',
    doing: 'Checking…',
    name: 'Git server',
    fields: [
      {
        key: 'host',
        label: 'Git server',
        help: 'Kloud only sends the password to this server.',
        placeholder: 'https://git.example.com',
        missing: 'Enter the address, starting with https://.',
      },
      {
        key: 'username',
        label: 'Username',
        help: 'The name you sign in with on that server.',
        missing: 'Enter the username.',
      },
      {
        key: 'token',
        label: 'Password or access token',
        help: `GitHub, and many other servers, only accept an access token here. ${stored}`,
        secret: true,
        missing: 'Enter the password or an access token.',
      },
      {
        key: 'repository',
        label: 'Repository to test with (optional)',
        help: 'Paste the https link of one, and Kloud checks now that it can open it.',
        placeholder: 'https://git.example.com/me/website',
      },
      named(),
    ],
  },
  cloudflare: {
    label: 'Cloudflare',
    icon: Globe,
    group: 'domains',
    pick: 'Kloud sets up the domain when you give an app an address.',
    title: 'Connect Cloudflare',
    description: 'Kloud can then point your domains at your apps for you.',
    go: 'Find my domains',
    doing: 'Looking…',
    name: 'Cloudflare',
    fields: [
      {
        key: 'token',
        label: 'Cloudflare API token',
        help: `Paste the token you just created. ${stored}`,
        secret: true,
        missing: 'Paste the token you created in Cloudflare.',
      },
      named('Only a label, in case you connect a second account.'),
    ],
  },
}
export const emptyDraft = (kind: Kind, list: IntegrationList): Draft => ({
  owner: 'me',
  organization: '',
  host: '',
  username: '',
  token: '',
  mode: 'new',
  private_key: '',
  repository: '',
  name: kinds[kind].name,
  // Domains without a project could not be used by any app.
  who: kind === 'cloudflare' ? 'all' : 'me',
  projects: [],
  project: list.projects.find((item) => item.manage)?.slug ?? '',
})
export const kindOf = (row: GitRow): Kind =>
  row.provider === 'github_app'
    ? 'github'
    : row.provider === 'github'
      ? 'github_token'
      : row.provider === 'git'
        ? row.origin.startsWith('ssh:')
          ? 'ssh'
          : 'http'
        : 'forgejo'
export const hostOf = (origin: string) => new URL(origin).host
export const projectName = (item: ProjectChoice) =>
  item.space ? `${item.name} (${item.space})` : item.name

const and = (names: string[]) =>
  names.length < 2
    ? names.join('')
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
export const appNames = (row: GitRow) =>
  and([
    ...row.apps.map((app) => app.name),
    ...(row.other_apps
      ? [`${row.other_apps} other app${row.other_apps === 1 ? '' : 's'}`]
      : []),
  ])
/** What went wrong, and what it means for the apps. */
export function explain(row: GitRow | DomainRow, domains: boolean) {
  const host = 'origin' in row ? hostOf(row.origin) : 'Cloudflare'
  const kind = 'origin' in row ? kindOf(row) : 'cloudflare'
  const what = {
    refused:
      kind === 'ssh'
        ? `${host} does not accept this key. Add its public key there, or check whether it was removed.`
        : kind === 'github'
          ? 'The app can no longer sign in to GitHub. It may have been uninstalled there.'
          : kind === 'http'
            ? `${host} no longer accepts this username and password.`
            : `${host} no longer accepts the token. It may have expired or been deleted.`,
    repository:
      kind === 'http' || kind === 'ssh'
        ? `${host} no longer opens a repository that an app is deployed from. The ${kind === 'ssh' ? 'key' : 'password'} may have been removed there, or the repository has moved.`
        : `${host} no longer opens a repository that an app is deployed from. Kloud may have lost access to it, or the repository has moved.`,
    unreachable: `${host} did not answer.`,
    host_key: `${host} identifies itself with another key than before. That happens after it was reinstalled, but it could also be another server. Kloud has stopped using it until you compare the two.`,
  }[row.problem!]
  if (domains)
    return `${what} Your websites keep working, but Kloud cannot change their records.`
  const apps = appNames(row as GitRow)
  const count = (row as GitRow).apps.length + (row as GitRow).other_apps
  return apps
    ? `${what} ${apps} ${count === 1 ? 'keeps' : 'keep'} running, but new versions cannot be deployed.`
    : what
}

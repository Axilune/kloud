import { useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { ExternalLink, LoaderCircle } from 'lucide-react'
import { api, organizationPath } from '../api'
import { cloudflareTokenUrl, TunnelPermissionNote } from '../cloudflare-links'
import { CopyButton } from '../components/copy-button'
import { Button } from '../components/ui/controls'
import { Dialog, DialogContent } from '../components/ui/dialog'
import { Field, FieldLabel } from '../components/ui/field'
import { SearchSelect } from '../components/ui/search-select'
import { ProviderZones } from '../dns'
import { defaultGithubAppName, useGithubApp } from '../github-app-connect'
import { readPrivateKey } from '../private-key'
import { useAction } from '../use-action'
import { ago } from '../workspace'
import {
  CheckList,
  KeyReport,
  PublicKeyCard,
  Step,
  TextField,
  WhoFields,
  type WhoValue,
} from './parts'
import {
  appNames,
  emptyDraft,
  explain,
  hostOf,
  kindOf,
  kinds,
  projectName,
  type DomainRow,
  type Draft,
  type DraftText,
  type GitRow,
  type IntegrationList,
  type Kind,
  type Problem,
} from './types'

/** The steps of the window. Each one goes back to the one before it. */
export type View =
  | { at: 'pick' }
  | { at: 'form' | 'github' | 'domains' | 'key'; kind: Kind }
  | {
      at: 'manage' | 'replace' | 'remove' | 'choose' | 'limits' | 'host'
      id: string
    }
interface MadeKey {
  id: string
  host: string
  mode: Draft['mode']
  private_key: string
  public_key: string
  fingerprint: string
}
interface Domain {
  id: string
  name: string
  used?: boolean
  gone?: boolean
}
interface TestResult {
  works: boolean
  problem?: Problem
  message?: string
  host_keys?: string[]
  old_host_keys?: string[]
}
type Errors = Partial<Record<DraftText | 'projects' | 'zones', string>>
type Settings = WhoValue & { name: string }

const count = (number: number, word: string) =>
  `${number} ${word}${number === 1 ? '' : 's'}`
const settingsOf = (row: GitRow | DomainRow): Settings => ({
  name: row.name,
  who: row.all_projects
    ? 'all'
    : row.projects.length || !('provider' in row)
      ? 'projects'
      : 'me',
  projects: row.projects,
})
const whoBody = (value: WhoValue) =>
  value.who === 'projects'
    ? { type: 'projects', projects: value.projects }
    : { type: value.who }

export function IntegrationWindow({
  first,
  list,
  onClose,
  onChanged,
  say,
}: {
  first: View
  list: IntegrationList
  onClose: () => void
  onChanged: () => void
  say: (message: string) => void
}) {
  const [opener] = useState(() => document.activeElement)
  const [views, setViews] = useState<View[]>([first])
  // Everything typed lives here, and is gone once the window closes.
  const [drafts, setDrafts] = useState<Partial<Record<Kind, Draft>>>({})
  const [edits, setEdits] = useState<Record<string, Settings>>({})
  const [errors, setErrors] = useState<Errors>({})
  const [found, setFound] = useState<{ token: string; domains: Domain[] }>()
  const [made, setMade] = useState<MadeKey>()
  const [secret, setSecret] = useState('')
  const [repository, setRepository] = useState('')
  const [hostKeys, setHostKeys] = useState<TestResult>()
  const [chosen, setChosen] = useState<string[]>()
  const [turn, setTurn] = useState(0)
  const { busy, error, setError, run } = useAction(onChanged)

  const view = views.at(-1)!
  const kind = 'kind' in view ? view.kind : undefined
  const draft = kind && (drafts[kind] ?? emptyDraft(kind, list))
  const id = 'id' in view ? view.id : undefined
  const git = list.git.find((row) => row.id === id)
  const domain = list.dns.find((row) => row.id === id)
  const row = git ?? domain

  const show = (next: View[]) => {
    setErrors({})
    setError('')
    setViews(next)
  }
  const open = (next: View) => show([...views, next])
  const finish = (message: string) => {
    onClose()
    say(message)
  }
  const github = useGithubApp({
    base: '/integrations/github-app',
    onConnected: async (connection) => {
      const value = drafts.github ?? emptyDraft('github', list)
      await api(`/integrations/git/${connection}`, 'PUT', {
        name: kinds.github.name,
        who: whoBody(value),
      })
      onChanged()
      finish(
        'GitHub is connected. Its repositories now show when you add an app.',
      )
    },
    onFailed: () =>
      setViews((now) => (now.at(-1)!.at === 'github' ? now.slice(0, -1) : now)),
  })
  const back = () => {
    if (busy) return
    if (view.at === 'github') github.cancel()
    if (view.at === 'replace') setSecret('')
    if (view.at === 'choose') setChosen(undefined)
    if (views.length > 1) show(views.slice(0, -1))
    else onClose()
  }
  const close = () => {
    if (view.at === 'github') github.cancel()
    onClose()
    // The public key may already be at the server, so the key stays.
    if (view.at === 'key' && made) say(keySaved)
  }
  const change = (values: Partial<Draft>) => {
    setDrafts((now) => ({
      ...now,
      [kind!]: { ...(now[kind!] ?? emptyDraft(kind!, list)), ...values },
    }))
    setErrors((now) => {
      const next = { ...now }
      for (const key of Object.keys(values))
        delete next[(key === 'who' ? 'projects' : key) as keyof Errors]
      return next
    })
    setError('')
    github.setError('')
  }
  const keySaved = error
    ? 'Key saved. Add it at the server before you deploy with it.'
    : 'Key saved. Kloud tests it at the next deploy.'
  const leave = (
    <Button type="button" disabled={!!busy} onClick={back}>
      {views.length > 1 ? 'Back' : 'Cancel'}
    </Button>
  )
  const main = (label: string, doing: string, name = 'main') => (
    <Button type="submit" variant="primary" disabled={!!busy}>
      {busy === name ? doing : label}
    </Button>
  )
  const asText = () =>
    Object.fromEntries(
      (['host', 'username', 'token', 'name'] as const).map((key) => [
        key,
        draft![key].trim(),
      ]),
    ) as Record<'host' | 'username' | 'token' | 'name', string>

  // ---- Adding a connection

  async function saveKey() {
    const text = asText()
    const settings = { name: text.name, who: whoBody(draft!) }
    const same =
      made &&
      made.host === text.host &&
      made.mode === draft!.mode &&
      made.private_key === draft!.private_key
    if (same) {
      await api(`/integrations/git/${made.id}`, 'PUT', settings)
      return made
    }
    const result = await api<{
      id: string
      public_key: string
      fingerprint: string
    }>('/integrations/git', 'POST', {
      kind: 'ssh',
      host: text.host,
      ...settings,
      ...(draft!.mode === 'own' ? { private_key: draft!.private_key } : {}),
    })
    // Back and forward with another server leaves only the last key.
    if (made) await api(`/integrations/git/${made.id}`, 'DELETE')
    const next = {
      ...result,
      host: text.host,
      mode: draft!.mode,
      private_key: draft!.private_key,
    }
    setMade(next)
    return next
  }
  function submitForm() {
    const text = kinds[kind!]
    const wrong: Errors = {}
    for (const field of text.fields)
      if (
        field.missing &&
        (field.shown?.(draft!) ?? true) &&
        !draft![field.key].trim()
      )
        wrong[field.key] = field.missing
    if (draft!.who === 'projects' && !draft!.projects.length)
      wrong.projects = 'Choose at least one project.'
    setErrors(wrong)
    if (Object.keys(wrong).length || busy) return
    const values = asText()
    const who = whoBody(draft!)
    if (kind === 'github') {
      open({ at: 'github', kind })
      void github.connect({
        name: defaultGithubAppName(),
        scope: draft!.who === 'all' ? 'shared' : 'personal',
        ...(draft!.who === 'all' ? { all_projects: true } : {}),
        ...(draft!.owner === 'organization'
          ? { organization: draft!.organization.trim() }
          : {}),
      })
    } else if (kind === 'cloudflare')
      void run('main', async () => {
        const domains = await api<Domain[]>(
          '/integrations/cloudflare/domains',
          'POST',
          { token: values.token },
        )
        if (!domains.length)
          throw new Error(
            'This token opens no domains. Add a domain in Cloudflare first, or create a token that includes one.',
          )
        setFound({ token: values.token, domains })
        if (found?.token !== values.token)
          change({ zones: domains.map((item) => item.id) })
        open({ at: 'domains', kind })
      })
    else if (kind === 'ssh') {
      if (draft!.mode === 'own') {
        const read = readPrivateKey(draft!.private_key)
        if (!read || 'problem' in read) return
        // It is only sent with the test or when it is saved.
        return open({ at: 'key', kind })
      }
      void run('main', async () => {
        await saveKey()
        open({ at: 'key', kind })
      })
    } else
      void run('main', async () => {
        await api('/integrations/git', 'POST', {
          kind: kind === 'github_token' ? 'github' : kind,
          name: values.name,
          token: values.token,
          who,
          ...(kind === 'github_token'
            ? {}
            : { host: values.host, username: values.username }),
          ...(kind === 'http' && draft!.repository.trim()
            ? { repository: draft!.repository.trim() }
            : {}),
        })
        finish(
          kind === 'http' && !draft!.repository.trim()
            ? 'Saved. Kloud tests it at the next deploy.'
            : 'Connected. You can choose it when you add an app.',
        )
      })
  }
  const pick = (next: Kind) => open({ at: 'form', kind: next })
  const body = () => {
    if (view.at === 'pick')
      return (
        <Step
          title="Add a connection"
          description="Choose what Kloud should be able to use."
          buttons={leave}
        >
          <KindList list={list} onPick={pick} />
        </Step>
      )
    if (view.at === 'form') {
      const text = kinds[view.kind]
      const own = view.kind === 'ssh' && draft!.mode === 'own'
      const domains = view.kind === 'cloudflare'
      const managed = list.projects.filter((item) => item.manage)
      return (
        <Step
          title={text.title}
          description={text.description}
          error={error || (view.kind === 'github' ? github.error : '')}
          onSubmit={submitForm}
          buttons={
            <>
              {leave}
              {main(own ? 'Continue' : text.go, text.doing)}
            </>
          }
        >
          {(domains || view.kind === 'github_token') && (
            <div className="flex flex-col items-start gap-2">
              <Button asChild>
                <a
                  href={
                    domains
                      ? cloudflareTokenUrl
                      : 'https://github.com/settings/personal-access-tokens/new?name=Kloud&description=Lets+Kloud+deploy+your+repositories&contents=read&repository_hooks=write'
                  }
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {domains
                    ? 'Create a token in Cloudflare'
                    : 'Create a token on GitHub'}
                  <ExternalLink aria-hidden="true" />
                </a>
              </Button>
              <p className="text-[13px] text-muted-foreground">
                {domains
                  ? 'Start here. The right permissions are already chosen: pick Continue to summary, then Create Token, and copy it.'
                  : 'The permissions are already chosen. Pick the repositories you want to deploy, generate the token and copy it.'}
              </p>
              {domains && <TunnelPermissionNote />}
            </div>
          )}
          {text.fields
            .filter((field) => field.shown?.(draft!) ?? true)
            .map((field) => (
              <TextField
                key={field.key}
                text={field}
                value={draft![field.key]}
                error={errors[field.key]}
                onChange={(value) => change({ [field.key]: value })}
              >
                {field.area && draft![field.key].trim() ? (
                  <KeyReport
                    value={draft![field.key]}
                    onCreate={() => change({ mode: 'new', private_key: '' })}
                  />
                ) : undefined}
              </TextField>
            ))}
          {domains && list.can.domains === 'project' ? (
            <Field>
              <FieldLabel>Project that uses the domains</FieldLabel>
              <SearchSelect
                value={draft!.project}
                onChange={(event) => change({ project: event.target.value })}
              >
                {managed.map((item) => (
                  <option key={item.slug} value={item.slug}>
                    {projectName(item)}
                  </option>
                ))}
              </SearchSelect>
            </Field>
          ) : (
            <WhoFields
              value={draft!}
              projects={list.projects}
              domains={domains}
              canShareAll={domains || list.can.share_all}
              error={errors.projects}
              onChange={(value) =>
                change({ who: value.who, projects: value.projects })
              }
            />
          )}
          {view.kind === 'github' && (
            <Button
              type="button"
              variant="link"
              className="self-start"
              onClick={() => pick('github_token')}
            >
              Use an access token instead
            </Button>
          )}
          {domains && (
            <p className="text-[13px] text-muted-foreground">
              Do the domains belong to someone else? <InviteLink say={say} />
            </p>
          )}
        </Step>
      )
    }
    if (view.at === 'github')
      return (
        <Step
          title="Waiting for GitHub"
          description="Finish in the GitHub window. This one closes by itself when GitHub is done."
          buttons={
            <>
              {leave}
              {github.installUrl && (
                <Button asChild variant="primary">
                  <a
                    href={github.installUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Choose repositories
                    <ExternalLink aria-hidden="true" />
                  </a>
                </Button>
              )}
            </>
          }
        >
          <p role="status" className="flex items-center gap-3 text-sm">
            <LoaderCircle
              aria-hidden="true"
              className="size-4 shrink-0 animate-spin text-status-info"
            />
            {github.status}
          </p>
          {github.installUrl && (
            <p className="text-[13px] text-muted-foreground">
              Did the GitHub window close? Continue with Choose repositories.
            </p>
          )}
        </Step>
      )
    if (view.at === 'domains') {
      const zones = draft!.zones ?? []
      return (
        <Step
          title="Choose your domains"
          description="Kloud only changes the domains that you choose here."
          error={error}
          onSubmit={() => {
            if (!zones.length)
              return setErrors({ zones: 'Choose at least one domain.' })
            void run('main', async () => {
              const values = asText()
              await api('/integrations/cloudflare', 'POST', {
                name: values.name,
                token: values.token,
                zones,
                who:
                  list.can.domains === 'project'
                    ? { type: 'own', project: draft!.project }
                    : whoBody(draft!),
              })
              finish(
                'Cloudflare is connected. You can now pick these domains for your apps.',
              )
            })
          }}
          buttons={
            <>
              {leave}
              {main(`Use ${count(zones.length, 'domain')}`, 'Saving…')}
            </>
          }
        >
          <CheckList
            label="Domains"
            empty="This token opens no domains."
            error={errors.zones}
            items={found!.domains.map((item) => ({
              id: item.id,
              label: item.name,
            }))}
            value={zones}
            onChange={(value) => change({ zones: value })}
          />
        </Step>
      )
    }
    if (view.at === 'key') {
      const own = draft!.mode === 'own'
      const read = own ? readPrivateKey(draft!.private_key) : undefined
      const shown =
        made && !own
          ? made
          : read && 'key' in read
            ? { public_key: read.key.full, fingerprint: read.key.fingerprint }
            : made
      const host = hostName(draft!.host)
      return (
        <Step
          title={
            own ? `Does ${host} know this key?` : `Give this key to ${host}`
          }
          description={
            own
              ? 'If not, copy the public key and add it there first. Then test it.'
              : 'Copy the public key and add it there, so the server lets Kloud in.'
          }
          error={error}
          onSubmit={() =>
            void run('main', async () => {
              const key = await saveKey()
              const result = await api<TestResult>(
                `/integrations/git/${key.id}/test`,
                'POST',
                draft!.repository.trim()
                  ? { repository: draft!.repository.trim() }
                  : {},
              )
              onChanged()
              if (!result.works) throw new Error(result.message)
              finish(
                draft!.repository.trim()
                  ? 'It works. Kloud can read that repository.'
                  : `It works. ${host} lets Kloud in.`,
              )
            })
          }
          buttons={
            <>
              {leave}
              <Button
                type="button"
                disabled={!!busy}
                onClick={() =>
                  void run('later', async () => {
                    await saveKey()
                    finish(keySaved)
                  })
                }
              >
                {busy === 'later' ? 'Saving…' : 'Finish without testing'}
              </Button>
              {main('Test and finish', 'Testing…')}
            </>
          }
        >
          {shown && (
            <PublicKeyCard
              publicKey={shown.public_key}
              fingerprint={shown.fingerprint}
            />
          )}
          <WhereToAdd host={host} />
          <TextField
            text={{
              key: 'repository',
              label: 'Repository to test with (optional)',
              help: 'Paste its SSH link. Without one, Kloud only checks that the server lets this key in.',
              placeholder: `git@${host}:me/website.git`,
            }}
            value={draft!.repository}
            onChange={(value) => change({ repository: value })}
          />
        </Step>
      )
    }

    // ---- An existing connection

    if (!row)
      return (
        <Step
          title="This connection was removed"
          buttons={
            <Button type="button" onClick={onClose}>
              Close
            </Button>
          }
        />
      )
    const base = `/integrations/${git ? 'git' : 'cloudflare'}/${row.id}`
    const label = git ? kinds[kindOf(git)].label : kinds.cloudflare.label
    const test = (sent: object = {}) =>
      run('test', async () => {
        const result = await api<TestResult>(`${base}/test`, 'POST', sent)
        if (result.works) {
          say(`${row.name} works.`)
          if (view.at === 'host') back()
          return
        }
        if (result.problem === 'host_key' && view.at !== 'host') {
          setHostKeys(result)
          open({ at: 'host', id: row.id })
          return
        }
        throw new Error(result.message)
      })
    if (view.at === 'manage') {
      const edit = edits[row.id] ?? settingsOf(row)
      const set = (values: Partial<Settings>) => {
        setEdits((now) => ({ ...now, [row.id]: { ...edit, ...values } }))
        setErrors({})
      }
      const own = !git || git.mine || git.owner === null
      const fixed = !!domain?.owner_project
      const ssh = git && kindOf(git) === 'ssh'
      const plain = git?.provider === 'git'
      const before = settingsOf(row)
      const moved =
        edit.who !== before.who ||
        (edit.who === 'projects' &&
          [...edit.projects].sort().join() !==
            [...before.projects].sort().join())
      return (
        <Step
          title={row.name}
          description={[
            label,
            git
              ? (git.account ?? hostOf(git.origin))
              : domain!.zones.join(', '),
            git && !git.mine && git.owner && `added by ${git.owner}`,
          ]
            .filter(Boolean)
            .join(' · ')}
          error={error}
          onSubmit={() => {
            const wrong: Errors = {
              ...(edit.name.trim() ? {} : { name: 'Give it a name.' }),
              ...(moved && edit.who === 'projects' && !edit.projects.length
                ? { projects: 'Choose at least one project.' }
                : {}),
            }
            setErrors(wrong)
            if (Object.keys(wrong).length) return
            void run('main', async () => {
              await api(base, 'PUT', {
                name: edit.name.trim(),
                ...(moved ? { who: whoBody(edit) } : {}),
              })
              finish('Saved.')
            })
          }}
          buttons={
            <>
              <Button
                type="button"
                variant="destructive"
                className="mr-auto"
                disabled={!!busy}
                onClick={() => open({ at: 'remove', id: row.id })}
              >
                Remove
              </Button>
              {leave}
              {main('Save', 'Saving…')}
            </>
          }
        >
          <div className="flex flex-col gap-3 rounded-md border border-border bg-card p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Status row={row} />
              <div className="flex flex-wrap gap-2">
                {domain && !domain.enabled && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={!!busy}
                    onClick={() =>
                      void run('on', () => api(base, 'PUT', { enabled: true }))
                    }
                  >
                    Turn on
                  </Button>
                )}
                {(!plain || ssh || !!appNames(git!)) && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={!!busy}
                    onClick={() => void test()}
                  >
                    {busy === 'test' ? 'Testing…' : 'Test now'}
                  </Button>
                )}
                {own &&
                  (git?.provider === 'github_app' ? (
                    git.manage_url && (
                      <Button asChild size="sm">
                        <a
                          href={git.manage_url}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Choose repositories
                          <ExternalLink aria-hidden="true" />
                        </a>
                      </Button>
                    )
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      disabled={!!busy}
                      onClick={() => open({ at: 'replace', id: row.id })}
                    >
                      {replaceText(git).button}
                    </Button>
                  ))}
              </div>
            </div>
            {row.problem && (
              <p className="text-[13px] text-status-danger">
                {explain(row, !git)}
              </p>
            )}
          </div>
          {git?.public_key && (
            <PublicKeyCard
              publicKey={git.public_key}
              fingerprint={git.fingerprint}
            />
          )}
          {plain && !appNames(git!) && (
            <div className="flex flex-col gap-3">
              <TextField
                text={{
                  key: 'repository',
                  label: 'Test it with a repository',
                  help: 'Paste the link of one that it should open.',
                }}
                value={repository}
                onChange={setRepository}
              />
              <Button
                type="button"
                className="self-start"
                disabled={!!busy || !repository.trim()}
                onClick={() => void test({ repository: repository.trim() })}
              >
                {busy === 'test' ? 'Testing…' : 'Test this repository'}
              </Button>
            </div>
          )}
          <TextField
            text={{ key: 'name', label: 'Name in Kloud' }}
            value={edit.name}
            error={errors.name}
            onChange={(value) => set({ name: value })}
          />
          {own && !fixed && (
            <WhoFields
              value={edit}
              projects={list.projects}
              domains={!git}
              canShareAll={!git || list.can.share_all}
              error={errors.projects}
              onChange={set}
            />
          )}
          {git ? (
            <div className="flex flex-col gap-1 text-[13px]">
              <span className="font-semibold">Apps that use it</span>
              <span className="break-words text-muted-foreground">
                {git.apps.map((app, index) => (
                  <span key={`${app.project}/${app.slug}`}>
                    {!!index && ', '}
                    <Link
                      to="/projects/$projectSlug/applications/$appSlug"
                      params={{ projectSlug: app.project, appSlug: app.slug }}
                      className="text-foreground underline-offset-4 hover:underline"
                    >
                      {app.name}
                    </Link>
                  </span>
                ))}
                {!!git.other_apps &&
                  `${git.apps.length ? ', and ' : ''}${count(git.other_apps, 'app')} you cannot open`}
                {!appNames(git) && 'No apps yet'}
              </span>
            </div>
          ) : (
            <div className="flex flex-col items-start gap-2">
              <span className="text-[13px] font-semibold">Domains</span>
              <span className="text-[13px] break-words text-muted-foreground">
                {domain!.zones.join(', ') || 'None chosen yet'}
              </span>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={!!busy}
                  onClick={() =>
                    void run('choose', async () => {
                      const domains = await api<Domain[]>(`${base}/domains`)
                      setFound({ token: '', domains })
                      setChosen(domains.filter((z) => z.used).map((z) => z.id))
                      open({ at: 'choose', id: row.id })
                    })
                  }
                >
                  {busy === 'choose' ? 'Looking…' : 'Choose domains'}
                </Button>
                {!fixed && !!domain!.zones.length && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={!!busy}
                    onClick={() => open({ at: 'limits', id: row.id })}
                  >
                    Limit what a project may change
                  </Button>
                )}
              </div>
            </div>
          )}
        </Step>
      )
    }
    if (view.at === 'replace') {
      const text = replaceText(git)
      const ssh = !!git && kindOf(git) === 'ssh'
      return (
        <Step
          title={
            row.problem ? `Fix ${row.name}` : `${text.button} for ${row.name}`
          }
          description={text.description}
          error={error}
          onSubmit={() => {
            if (!secret.trim()) return setErrors({ token: text.missing })
            if (ssh) {
              const read = readPrivateKey(secret)
              if (!read || 'problem' in read) return
            }
            void run('main', async () => {
              const result = git
                ? await api<{ tested: boolean }>(`${base}/secret`, 'PUT', {
                    [ssh ? 'private_key' : 'token']: secret,
                  })
                : (await api(base, 'PUT', { token: secret }), { tested: true })
              setSecret('')
              const message = result.tested
                ? `${row.name} works. ${git ? 'You can deploy now.' : 'Kloud can change your domains again.'}`
                : 'Saved. Kloud tests it at the next deploy.'
              if (views.length < 2) return finish(message)
              say(message)
              show(views.slice(0, -1))
            })
          }}
          buttons={
            <>
              {leave}
              {main('Save and test', 'Testing…')}
            </>
          }
        >
          {!git && (
            <Button asChild className="self-start">
              <a
                href={cloudflareTokenUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                Create a token in Cloudflare
                <ExternalLink aria-hidden="true" />
              </a>
            </Button>
          )}
          <TextField
            text={{
              key: 'token',
              label: text.label,
              help: text.help,
              secret: !ssh,
              area: ssh,
              placeholder: ssh
                ? '-----BEGIN OPENSSH PRIVATE KEY-----'
                : undefined,
            }}
            value={secret}
            saved={
              ssh
                ? undefined
                : async () =>
                    (await api<{ token: string }>(`${base}/secret`)).token
            }
            error={errors.token}
            onChange={(value) => {
              setSecret(value)
              setErrors({})
              setError('')
            }}
          >
            {ssh && secret.trim() ? <KeyReport value={secret} /> : undefined}
          </TextField>
        </Step>
      )
    }
    if (view.at === 'host')
      return (
        <Step
          title={`Is this still ${hostOf(git!.origin)}?`}
          description="It identifies itself with other keys than before. Compare these fingerprints with the ones its owner publishes, for example in the documentation of GitHub or on the server itself."
          error={error}
          onSubmit={() =>
            hostKeys?.host_keys && void test({ trust: hostKeys.host_keys })
          }
          buttons={
            <>
              {leave}
              {hostKeys ? (
                main('They match, use them', 'Testing…', 'test')
              ) : (
                <Button
                  type="button"
                  variant="primary"
                  disabled={!!busy}
                  onClick={() =>
                    void run('look', async () => {
                      const result = await api<TestResult>(
                        `${base}/test`,
                        'POST',
                        {},
                      )
                      if (result.works) {
                        say(`${row.name} works.`)
                        return back()
                      }
                      if (!result.host_keys) throw new Error(result.message)
                      setHostKeys(result)
                    })
                  }
                >
                  {busy ? 'Asking the server…' : 'Show the new fingerprints'}
                </Button>
              )}
            </>
          }
        >
          {(
            [
              ['Now', hostKeys?.host_keys],
              ['Before', git!.host_keys],
            ] as const
          ).map(
            ([when, keys]) =>
              keys && (
                <div key={when} className="flex flex-col gap-1.5">
                  <span className="text-[13px] font-semibold">{when}</span>
                  {keys.map((key) => (
                    <code
                      key={key}
                      className="text-xs leading-5 break-all text-muted-foreground"
                    >
                      {key}
                    </code>
                  ))}
                </div>
              ),
          )}
        </Step>
      )
    if (view.at === 'choose')
      return (
        <Step
          title={`Domains of ${row.name}`}
          description="Kloud only changes the domains that you choose here. Their records stay as they are."
          error={error}
          onSubmit={() => {
            if (!chosen?.length)
              return setErrors({ zones: 'Choose at least one domain.' })
            void run('main', async () => {
              await api(base, 'PUT', { zones: chosen })
              say('Saved.')
              show(views.slice(0, -1))
            })
          }}
          buttons={
            <>
              {leave}
              {main('Save', 'Saving…')}
            </>
          }
        >
          <CheckList
            label="Domains"
            empty="This token opens no domains."
            error={errors.zones}
            items={(found?.domains ?? []).map((item) => ({
              id: item.id,
              label: item.name,
              detail: item.gone ? 'This token no longer opens it' : undefined,
            }))}
            value={chosen ?? []}
            onChange={(value) => {
              setChosen(value)
              setErrors({})
            }}
          />
        </Step>
      )
    if (view.at === 'limits')
      return (
        <Step
          title="Limit what a project may change"
          description="A project can normally change every record of a domain. Here you can allow less, such as one name or only reading."
          error={error}
          buttons={leave}
        >
          <ProviderZones
            base={`/admin/dns/providers/${row.id}`}
            projects={list.projects.map((item) => ({
              slug: item.slug,
              name: projectName(item),
            }))}
            revision={turn}
            disabled={!!busy}
            action={async (path, method, sent) => {
              const saved = await run('limit', () => api(path, method, sent))
              setTurn((now) => now + 1)
              return saved
            }}
          />
        </Step>
      )
    const apps = git ? appNames(git) : ''
    const several = git && git.apps.length + git.other_apps > 1
    return (
      <Step
        title={`Remove ${row.name}?`}
        description={
          !git
            ? 'Your domains and their records stay as they are. Kloud can no longer change them.'
            : apps
              ? `${apps} ${several ? 'keep' : 'keeps'} running, but cannot deploy new versions until you choose another connection.`
              : 'No app uses it.'
        }
        error={error}
        onSubmit={() =>
          void run('main', async () => {
            await api(base, 'DELETE')
            finish(`${row.name} was removed.`)
          })
        }
        buttons={
          <>
            {leave}
            <Button type="submit" variant="destructive" disabled={!!busy}>
              {busy ? 'Removing…' : 'Remove'}
            </Button>
          </>
        }
      >
        {git && git.provider !== 'git' && (
          <p className="text-[13px] text-muted-foreground">
            {git.provider === 'github_app'
              ? 'The app stays on GitHub. You can delete it there, under the developer settings of your account.'
              : `The token stays valid at ${hostOf(git.origin)} until you delete it there.`}
          </p>
        )}
      </Step>
    )
  }
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !busy) close()
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        className="top-[max(1rem,8dvh)] flex max-w-xl max-h-[calc(100dvh-max(2rem,16dvh))] translate-y-0 flex-col gap-0 overflow-hidden p-0"
        // The step itself takes the focus, so its title is read first.
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (opener?.isConnected) (opener as HTMLElement).focus()
        }}
        onEscapeKeyDown={(event) => {
          event.preventDefault()
          back()
        }}
        onInteractOutside={(event) => {
          // Only the list of types has nothing typed that could be lost.
          if (view.at !== 'pick') event.preventDefault()
        }}
      >
        <StepKey key={`${views.length}:${view.at}:${kind ?? id ?? ''}`}>
          {body()}
        </StepKey>
      </DialogContent>
    </Dialog>
  )
}
/** A new step is a new form, which takes the focus when it appears. */
const StepKey = ({ children }: { children: ReactNode }) => (
  <div className="flex min-h-0 flex-col">{children}</div>
)

export function KindList({
  list,
  onPick,
}: {
  list: IntegrationList
  onPick: (kind: Kind) => void
}) {
  return (
    <>
      {(
        [
          ['Code', 'git', list.can.connect],
          ['Domains', 'domains', list.can.domains !== 'none'],
        ] as const
      ).map(
        ([title, group, allowed]) =>
          allowed && (
            <div key={group} className="flex flex-col gap-2">
              <h3 className="text-[13px] font-semibold text-muted-foreground">
                {title}
              </h3>
              {(Object.keys(kinds) as Kind[])
                .filter(
                  (kind) => kinds[kind].pick && kinds[kind].group === group,
                )
                .map((kind) => {
                  const { icon: Icon, label, pick } = kinds[kind]
                  return (
                    <Button
                      key={kind}
                      type="button"
                      variant="choice"
                      className="w-full justify-start gap-3.5 rounded-md px-4 py-3 text-left"
                      onClick={() => onPick(kind)}
                    >
                      <Icon
                        aria-hidden="true"
                        className="size-[18px] text-muted-foreground"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-semibold">
                          {label}
                        </span>
                        <span className="block font-normal text-muted-foreground">
                          {pick}
                        </span>
                      </span>
                    </Button>
                  )
                })}
            </div>
          ),
      )}
    </>
  )
}

export function Status({ row }: { row: GitRow | DomainRow }) {
  const off = 'enabled' in row && !row.enabled
  const [word, color, path] = off
    ? ['Turned off', 'text-status-neutral', circle]
    : row.problem
      ? ['Not working', 'text-status-danger', cross]
      : row.checked
        ? ['Working', 'text-status-success', check]
        : ['Not tested yet', 'text-status-neutral', circle]
  return (
    <span className="flex min-w-0 items-start gap-2 text-[13px]">
      <svg
        viewBox="0 0 12 12"
        aria-hidden="true"
        className={`mt-1 size-[11px] shrink-0 ${color}`}
      >
        <path
          d={path}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span>
        <span className={`block font-medium ${color}`}>{word}</span>
        <span className="block text-dim">
          {off
            ? 'Kloud does not use it'
            : row.problem
              ? `Since ${ago(row.problem_since)}`
              : row.checked
                ? `Checked ${ago(row.checked)}`
                : 'Tested at the next deploy'}
        </span>
      </span>
    </span>
  )
}
const check = 'M1.8 6.4l2.8 2.8 5.6-6',
  cross = 'M2.2 2.2l7.6 7.6M9.8 2.2l-7.6 7.6',
  circle = 'M6 1.8a4.2 4.2 0 1 0 0 8.4a4.2 4.2 0 1 0 0-8.4'

/** The part after git@, also when a whole link was pasted. */
const hostName = (value: string) =>
  value
    .trim()
    .replace(/^[a-z]+:\/\//i, '')
    .replace(/^[^@/]*@/, '')
    .replace(/[:/].*$/, '') || 'your Git server'

function WhereToAdd({ host }: { host: string }) {
  const place = {
    'github.com': [
      'For one repository, open its Settings, then Deploy keys. For all of yours, add it to your account:',
      'https://github.com/settings/ssh/new',
    ],
    'gitlab.com': [
      'For one repository, open its Settings, Repository, then Deploy keys. For all of yours, add it to your account:',
      'https://gitlab.com/-/user_settings/ssh_keys',
    ],
    'codeberg.org': [
      'For one repository, open its Settings, then Deploy Keys. For all of yours, add it to your account:',
      'https://codeberg.org/user/settings/keys',
    ],
    'bitbucket.org': [
      'For one repository, open its Repository settings, then Access keys.',
    ],
  }[host]
  return (
    <p className="text-[13px] text-muted-foreground">
      {place?.[0] ??
        'In Forgejo and Gitea, one repository has it under Settings, then Deploy Keys, and your account under SSH / GPG Keys. On your own server, it is a line in the file .ssh/authorized_keys.'}{' '}
      {place?.[1] && (
        <a
          href={place[1]}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary underline-offset-4 hover:underline"
        >
          Open the SSH keys of {host}
        </a>
      )}{' '}
      Reading is enough.
    </p>
  )
}

function InviteLink({ say }: { say: (message: string) => void }) {
  return (
    <CopyButton
      variant="link"
      className="inline-flex"
      text={`${location.origin}${organizationPath('/connect/cloudflare')}`}
      label="Copy a link for them"
      onError={say}
    >
      Copy a link for them
    </CopyButton>
  )
}

const replaceText = (git: GitRow | undefined) => {
  const kind = git ? kindOf(git) : 'cloudflare'
  const stored = 'Kloud stores it encrypted and never shows it again.'
  if (kind === 'ssh')
    return {
      button: 'Replace key',
      description:
        'Paste the new private key here. Add its public key at the server first. Your apps do not change.',
      label: 'Private key',
      help: stored,
      missing: 'Paste the new key.',
    }
  if (kind === 'http')
    return {
      button: 'Change password',
      description: 'Enter the new one here. Your apps do not change.',
      label: 'Password or access token',
      help: stored,
      missing: 'Enter the new password.',
    }
  return {
    button: 'Replace token',
    description:
      kind === 'forgejo'
        ? 'Create a new token in Forgejo and paste it here. Your apps do not change.'
        : 'Paste the new one here. Your apps do not change.',
    label: 'New access token',
    help:
      kind === 'forgejo'
        ? 'In Forgejo, open Settings, then Applications, and create a token that can read and write repositories.'
        : stored,
    missing: 'Paste the new token.',
  }
}

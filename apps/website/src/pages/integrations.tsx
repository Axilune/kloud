import { Link } from '@tanstack/react-router'
import { Plus } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { useLive } from '../components'
import { Callout } from '../components/callout'
import { Button } from '../components/ui/controls'
import {
  KindList,
  IntegrationWindow,
  Status,
  type View,
} from '../integrations/windows'
import {
  explain,
  hostOf,
  kindOf,
  kinds,
  type DomainRow,
  type GitRow,
  type IntegrationList,
} from '../integrations/types'
import { Nothing, Page, RowList, Section } from '../page'
import { useWorkspace } from '../workspace'
import { GitExceptions } from './git-exceptions'

export function IntegrationsPage() {
  const databases = useWorkspace().apps.some((app) => app.type === 'database')
  const [turn, setTurn] = useState(0)
  const { data, error } = useLive<IntegrationList>('/integrations', turn)
  const [view, setView] = useState<View>()
  const [message, setMessage] = useState('')
  useEffect(() => {
    if (!message) return
    const timer = setTimeout(() => setMessage(''), 5000)
    return () => clearTimeout(timer)
  }, [message])
  const some = !!data && !!(data.git.length + data.dns.length)
  const may = !!data && (data.can.connect || data.can.domains !== 'none')
  return (
    <Page
      title="Integrations"
      lead="Connect something once, and every app can use it."
      error={error}
      actions={
        some &&
        may && (
          <Button variant="primary" onClick={() => setView({ at: 'pick' })}>
            <Plus aria-hidden="true" />
            Add connection
          </Button>
        )
      }
    >
      {data && !some && !may && (
        <Nothing title="You cannot add connections here">
          <p className="max-w-[56ch] text-[13px] text-muted-foreground">
            Ask whoever runs this Kloud for a space of your own, or for the
            right to create Git connections.
          </p>
        </Nothing>
      )}
      {data && !some && may && (
        <div className="flex max-w-2xl flex-col gap-5">
          <p className="text-sm text-pretty text-muted-foreground">
            Start with where your code and your domains are.
          </p>
          <KindList
            list={data}
            onPick={(kind) => setView({ at: 'form', kind })}
          />
        </div>
      )}
      {some && (
        <>
          {(data.can.connect || !!data.git.length) && (
            <Section
              title="Code"
              description="Where Kloud reads the repositories of your apps."
            >
              {data.git.length ? (
                <RowList>
                  {data.git.map((row) => (
                    <Connection
                      key={row.id}
                      row={row}
                      list={data}
                      onOpen={(at) => setView({ at, id: row.id })}
                    />
                  ))}
                </RowList>
              ) : (
                <Nothing title="No Git account is connected">
                  <p className="max-w-[56ch] text-[13px] text-muted-foreground">
                    Public repositories already work. Connect one to deploy
                    private ones, or to deploy when you push.
                  </p>
                  <Button onClick={() => setView({ at: 'pick' })}>
                    Connect one
                  </Button>
                </Nothing>
              )}
            </Section>
          )}
          {(data.can.domains !== 'none' || !!data.dns.length) && (
            <Section
              title="Domains"
              description="Where Kloud sets up the addresses of your apps."
            >
              {data.dns.length ? (
                <RowList>
                  {data.dns.map((row) => (
                    <Connection
                      key={row.id}
                      row={row}
                      list={data}
                      onOpen={(at) => setView({ at, id: row.id })}
                    />
                  ))}
                </RowList>
              ) : (
                <Nothing title="Cloudflare is not connected">
                  <p className="max-w-[56ch] text-[13px] text-muted-foreground">
                    With it, Kloud points your domains at your apps. Without it,
                    you add the record yourself where you bought the domain.
                  </p>
                  <Button
                    onClick={() => setView({ at: 'form', kind: 'cloudflare' })}
                  >
                    Connect Cloudflare
                  </Button>
                </Nothing>
              )}
            </Section>
          )}
          <GitExceptions />
          {data.can.connect && (
            <Section title="More you can connect">
              <ul className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(min(280px,100%),1fr))] gap-3.5 p-0">
                <More
                  title="Another Git server"
                  detail="Gitea, or anything with SSH or HTTPS"
                >
                  <Button
                    size="sm"
                    aria-label="Connect another Git server"
                    onClick={() => setView({ at: 'pick' })}
                  >
                    Connect
                  </Button>
                </More>
                {databases && (
                  <More
                    title="S3 for backups"
                    detail="Another place, outside your servers"
                  >
                    <Button asChild size="sm">
                      <Link to="/backups" search={{ tab: 'places' }}>
                        See backup places
                      </Link>
                    </Button>
                  </More>
                )}
              </ul>
            </Section>
          )}
        </>
      )}
      {!data && !error && (
        <p className="text-sm text-muted-foreground">Loading…</p>
      )}
      {view && data && (
        <IntegrationWindow
          first={view}
          list={data}
          onClose={() => setView(undefined)}
          onChanged={() => setTurn((now) => now + 1)}
          say={setMessage}
        />
      )}
      <div role="status" className="contents">
        {message && (
          <p className="fixed bottom-5 left-1/2 z-[60] w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-md border border-control bg-popover px-4 py-3 text-sm text-popover-foreground shadow-lg">
            {message}
          </p>
        )}
      </div>
    </Page>
  )
}

function Connection({
  row,
  list,
  onOpen,
}: {
  row: GitRow | DomainRow
  list: IntegrationList
  onOpen: (at: 'manage' | 'replace' | 'host') => void
}) {
  const git = 'provider' in row ? row : undefined
  const text = kinds[git ? kindOf(git) : 'cloudflare']
  const Icon = text.icon
  const where = git
    ? (git.account ?? hostOf(git.origin))
    : (row as DomainRow).zones.join(', ') || 'No domains chosen'
  const names = (slugs: string[]) =>
    slugs.map(
      (slug) => list.projects.find((item) => item.slug === slug)?.name ?? slug,
    )
  const owner = git ? null : (row as DomainRow).owner_project
  const who = row.all_projects
    ? 'All projects'
    : owner
      ? names([owner])[0]!
      : row.projects.length
        ? names(row.projects).join(', ')
        : git
          ? git.mine
            ? 'Only you'
            : git.owner
              ? `Only ${git.owner}`
              : 'Administrators'
          : 'No projects yet'
  const used = git ? git.apps.length + git.other_apps : 0
  const number = git ? used : (row as DomainRow).zones.length
  const word = git ? 'app' : 'domain'
  const own = !git || git.mine || git.owner === null
  const fix =
    !row.problem || !own
      ? undefined
      : row.problem === 'host_key'
        ? (['host', 'Compare'] as const)
        : row.problem === 'refused' && git?.provider !== 'github_app'
          ? // A key only has to be added at the server again.
            ([git?.public_key ? 'manage' : 'replace', 'Fix'] as const)
          : undefined
  const count = number
    ? `${number} ${word}${number === 1 ? '' : 's'}`
    : git
      ? 'No apps yet'
      : ''
  return (
    <li className="flex flex-col gap-3 px-[18px] py-[13px]">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2.5">
        <div className="flex min-w-0 flex-[1_1_300px] items-start gap-3.5">
          <Icon
            aria-hidden="true"
            className="mt-0.5 size-[18px] shrink-0 text-muted-foreground"
          />
          <div className="min-w-0">
            <div className="font-semibold break-words">{row.name}</div>
            <div className="text-[13px] break-words text-muted-foreground">
              {[row.name === text.label ? '' : text.label, where, count, who]
                .filter(Boolean)
                .join(', ')}
            </div>
          </div>
        </div>
        <div className="w-[150px]">
          <Status row={row} />
        </div>
        <Button
          size="sm"
          aria-label={`Manage ${row.name}`}
          onClick={() => onOpen('manage')}
        >
          Manage
        </Button>
      </div>
      {row.problem && (
        <Callout
          tone="warning"
          title={explain(row, !git)}
          action={
            fix && (
              <Button variant="primary" onClick={() => onOpen(fix[0])}>
                {fix[1]}
              </Button>
            )
          }
        />
      )}
    </li>
  )
}

function More({
  title,
  detail,
  children,
}: {
  title: string
  detail: string
  children: ReactNode
}) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-control px-[18px] py-3.5">
      <div className="min-w-0 flex-[1_1_160px]">
        <div className="font-semibold">{title}</div>
        <div className="text-[13px] text-muted-foreground">{detail}</div>
      </div>
      {children}
    </li>
  )
}

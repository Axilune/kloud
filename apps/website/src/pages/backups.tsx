import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { api, currentOrganization } from '../api'
import { bytes, ErrorMessage, useLive } from '../components'
import { Button } from '../components/ui/controls'
import {
  lastBackup,
  type Destination,
  type Detail,
  type List,
} from './database-backups'
import { activeTab, Nothing, Page, Row, RowList } from '../page'
import { useAction } from '../use-action'
import { appHref, ownSpace, useWorkspace, type AppRow } from '../workspace'
import { NewButton } from './home'
import { KloudBackup } from './kloud-backup'

const allTabs = [
  { id: 'databases', label: 'Databases' },
  { id: 'places', label: 'Where backups go' },
  { id: 'kloud', label: 'Kloud itself' },
]
export function BackupsPage({ tab: wanted }: { tab?: string }) {
  const { apps, list, projects, user, space } = useWorkspace()
  // The whole installation, so only for its administrators.
  const operator =
    user.admin && space === ownSpace && currentOrganization() === 'default'
  const tabs = allTabs.filter((item) => item.id !== 'kloud' || operator)
  const tab = activeTab(tabs, wanted)
  const databases = apps.filter((app) => app.type === 'database')
  return (
    <Page title="Backups" tabs={tabs} tab={tab}>
      {tab === 'kloud' && <KloudBackup />}
      {tab !== 'kloud' && list && !databases.length && (
        <Nothing title="No databases to back up yet">
          <NewButton />
        </Nothing>
      )}
      {tab === 'databases' && !!databases.length && (
        <RowList>
          {databases.map((app) => (
            <DatabaseRow key={app.id} app={app} />
          ))}
        </RowList>
      )}
      {tab === 'places' &&
        projects
          .filter((project) =>
            databases.some((app) => app.project === project.slug),
          )
          .map((project) => (
            <Places
              key={project.slug}
              project={project}
              databases={databases.filter(
                (app) => app.project === project.slug,
              )}
            />
          ))}
    </Page>
  )
}
function DatabaseRow({ app }: { app: AppRow }) {
  const path = `/projects/${app.project}/databases/${app.id}`
  const [turn, setTurn] = useState(0)
  const { data, error } = useLive<Detail>(path, turn)
  const action = useAction(() => setTurn((n) => n + 1))
  const last = lastBackup(data)
  const latest = data?.archives[0]
  const policy = data?.policies[0]
  const next = data?.policies.find((item) => item.enabled)
  return (
    <Row
      title={
        <Link
          to={appHref(app)}
          search={{ tab: 'backups' }}
          className="hover:underline"
        >
          {app.name}
        </Link>
      }
      detail={
        <>
          {data &&
            (last
              ? `Last backup ${last.text}, ${bytes(last.metadata.size ?? 0)}, on ${last.destination_name}. `
              : 'No backup yet. ')}
          {next && `Next one ${new Date(next.next_run).toLocaleString()}.`}
          {latest?.metadata.error && (
            <span className="block text-status-danger">
              The latest backup failed: {latest.metadata.error}
            </span>
          )}
          <ErrorMessage message={error || action.error} />
        </>
      }
    >
      {policy ? (
        <Button
          disabled={!!action.busy}
          onClick={() =>
            void action.run('backup', () =>
              api(`${path}/backups`, 'POST', {
                policy: policy.id,
                request_key: crypto.randomUUID(),
              }),
            )
          }
        >
          Back up now
        </Button>
      ) : (
        data && (
          <Button asChild>
            <Link to={appHref(app)} search={{ tab: 'backups' }}>
              Set up backups
            </Link>
          </Button>
        )
      )}
    </Row>
  )
}
function Places({
  project,
  databases,
}: {
  project: { slug: string; name: string }
  databases: AppRow[]
}) {
  const base = `/projects/${project.slug}/databases`
  const { data: list } = useLive<List>(base)
  const { data, error } = useLive<Destination[]>(`${base}/destinations/list`)
  const action = useAction()
  const [tested, setTested] = useState('')
  const first = databases[0]!
  return (
    <section className="flex flex-col gap-3">
      <h2>{project.name}</h2>
      <ErrorMessage message={error || action.error} />
      {data && !data.length && (
        <p className="text-[13px] text-muted-foreground">
          No place yet.{' '}
          <Link
            to={appHref(first)}
            search={{ tab: 'backups' }}
            className="text-primary hover:underline"
          >
            Add one with {first.name}
          </Link>
        </p>
      )}
      {!!data?.length && (
        <RowList>
          {data.map((place) => {
            const resource = list?.resources.find(
              (item) => item.connector_id === place.connector_id,
            )
            return (
              <Row
                key={place.id}
                title={place.name}
                detail={
                  tested === place.id
                    ? `The test is running. Its result is in the logs of ${resource?.name}.`
                    : place.kind === 's3'
                      ? 'S3 storage'
                      : 'Folder on the server'
                }
              >
                {list?.can_destinations && resource && (
                  <Button
                    disabled={!!action.busy}
                    onClick={() =>
                      void action.run('test', async () => {
                        await api(
                          `${base}/destinations/${place.id}/test`,
                          'POST',
                          {
                            resource: resource.id,
                            request_key: crypto.randomUUID(),
                          },
                        )
                        setTested(place.id)
                      })
                    }
                  >
                    Test
                  </Button>
                )}
              </Row>
            )
          })}
        </RowList>
      )}
    </section>
  )
}

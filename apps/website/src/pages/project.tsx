import { ProjectSwitcher } from '../app-switcher'
import { Link, useNavigate } from '@tanstack/react-router'
import { Plus, Tag } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { api, hasServer, type Project } from '../api'
import { ErrorMessage, useLive } from '../components'
import { StateMark } from '../components/state-mark'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { Button, Input } from '../components/ui/controls'
import { Field, FieldLabel } from '../components/ui/field'
import { Form } from '../components/ui/form'
import { Compute } from '../compute'
import { DatabaseAccess } from '../database-access'
import type { List } from './database-backups'
import { activeTab, Nothing, Page, Row, RowList, Section } from '../page'
import { Pm2Page } from '../pm2'
import { ProjectAccessPage } from '../project-access'
import { useAction } from '../use-action'
import { TagDialog } from '../tag-dialog'
import { ago, appHref, useWorkspace, type AppRow } from '../workspace'

export function ProjectPage({
  slug,
  tab: wanted,
}: {
  slug: string
  tab?: string
}) {
  const { user, list, refresh } = useWorkspace()
  const navigate = useNavigate()
  const { confirm, confirmationDialog } = useConfirmation()
  const action = useAction(refresh)
  const { data: projects } = useLive<Project[]>('/projects')
  const { data: pm2 } = useLive<unknown[]>(`/projects/${slug}/pm2`)
  const project = list?.projects.find((item) => item.slug === slug)
  const apps = list?.apps.filter((item) => item.project === slug) ?? []
  const manage = !!project?.can_manage
  const [tagging, setTagging] = useState<AppRow>()
  const tagsUsed = [
    ...new Set(apps.flatMap((item) => (item.tag ? [item.tag] : []))),
  ].sort((a, b) => a.localeCompare(b))
  const groups = [...tagsUsed, ...(apps.some((item) => !item.tag) ? [''] : [])]
  const own = hasServer(user, 'projects.manage')
  const { data: databases } = useLive<List>(
    manage && wanted === 'access' ? `/projects/${slug}/databases` : null,
  )
  const tabs = [
    { id: 'apps', label: 'Apps' },
    { id: 'containers', label: 'Containers' },
    ...(pm2?.length ? [{ id: 'pm2', label: 'PM2' }] : []),
    ...(manage ? [{ id: 'access', label: 'Who can use it' }] : []),
    ...(own ? [{ id: 'settings', label: 'Settings' }] : []),
  ]
  const tab = activeTab(tabs, wanted)
  const add = project?.can_create && (
    <Button asChild variant="primary">
      <Link to="/apps/new" search={{ project: slug }}>
        <Plus aria-hidden="true" />
        Add an app
      </Link>
    </Button>
  )
  function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const name = new FormData(event.currentTarget).get('name')
    void action.run('rename', () =>
      api(`/admin/projects/${slug}`, 'PUT', { name }),
    )
  }
  if (list && !project)
    return (
      <Page title="Project" crumbs={[{ label: 'Apps', to: '/apps' }]}>
        <Nothing title="This project does not exist, or you cannot open it" />
      </Page>
    )
  return (
    <Page
      title={project?.name ?? slug}
      switcher={
        <ProjectSwitcher project={slug} title={project?.name ?? slug} />
      }
      crumbs={[{ label: 'Apps', to: '/apps' }]}
      actions={add}
      tabs={tabs}
      tab={tab}
    >
      {confirmationDialog}
      {tagging && (
        <TagDialog
          app={tagging}
          used={tagsUsed}
          onClose={() => setTagging(undefined)}
          onSaved={refresh}
        />
      )}
      <ErrorMessage message={action.error} />
      {tab === 'apps' &&
        list &&
        (apps.length ? (
          groups.map((group) => (
            <Section
              key={group}
              title={tagsUsed.length ? group || 'No tag' : undefined}
            >
              <RowList>
                {apps
                  .filter((app) => (app.tag ?? '') === group)
                  .map((app) => (
                    <Row
                      key={`${app.type}/${app.slug}`}
                      title={
                        <Link to={appHref(app)} className="hover:underline">
                          {app.name}
                        </Link>
                      }
                      detail={[
                        app.addresses.map((item) => item.label).join(', ') ||
                          'Private',
                        app.kind,
                        app.servers.join(', '),
                        app.deployed && `deployed ${ago(app.deployed)}`,
                      ]
                        .filter(Boolean)
                        .join(', ')}
                    >
                      <StateMark state={app.state} />
                      {(app.can_deploy || manage) && (
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Tag ${app.name}`}
                          onClick={() => setTagging(app)}
                        >
                          <Tag aria-hidden="true" />
                        </Button>
                      )}
                    </Row>
                  ))}
              </RowList>
            </Section>
          ))
        ) : (
          <Nothing title="No apps in this project yet">
            {project?.can_create && (
              <Button asChild>
                <Link to="/apps/new" search={{ project: slug }}>
                  Add an app
                </Link>
              </Button>
            )}
          </Nothing>
        ))}
      {tab === 'containers' && (
        <Compute user={user} projects={projects ?? []} project={slug} />
      )}
      {tab === 'pm2' && (
        <Pm2Page user={user} projects={projects ?? []} project={slug} />
      )}
      {tab === 'access' && (
        <>
          <ProjectAccessPage
            user={user}
            projects={projects ?? []}
            project={slug}
          />
          {databases?.can_manage_access && !!databases.resources.length && (
            <DatabaseAccess project={slug} resources={databases.resources} />
          )}
        </>
      )}
      {tab === 'settings' && project && (
        <>
          <Form
            key={project.name}
            onSubmit={rename}
            className="flex-row flex-wrap items-end gap-2"
          >
            <Field className="max-w-sm">
              <FieldLabel>Name</FieldLabel>
              <Input
                name="name"
                required
                maxLength={100}
                defaultValue={project.name}
              />
            </Field>
            <Button className="flex-none" disabled={!!action.busy}>
              Rename
            </Button>
          </Form>
          <Section
            title="Delete this project"
            description={
              apps.length
                ? 'Delete its apps and databases first, so that nothing keeps running unseen.'
                : 'Removes the project and who can use it.'
            }
            action={
              !apps.length && (
                <Button
                  variant="destructive"
                  disabled={!!action.busy}
                  onClick={async () => {
                    if (
                      await confirm({
                        title: `Delete ${project.name}?`,
                        description: 'This cannot be undone.',
                        actionLabel: 'Delete project',
                        variant: 'destructive',
                      })
                    )
                      void action.run('delete', async () => {
                        await api(`/admin/projects/${slug}`, 'DELETE')
                        await navigate({ to: '/apps' })
                      })
                  }}
                >
                  Delete project
                </Button>
              )
            }
          >
            {null}
          </Section>
        </>
      )}
    </Page>
  )
}

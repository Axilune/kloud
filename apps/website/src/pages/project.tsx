import { ProjectSwitcher } from '../app-switcher'
import { Link } from '@tanstack/react-router'
import { Plus } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { api, type Project } from '../api'
import { ErrorMessage, useLive } from '../components'
import { Button, Input } from '../components/ui/controls'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../components/ui/dialog'
import { Field, FieldLabel } from '../components/ui/field'
import { Form } from '../components/ui/form'
import { Compute } from '../compute'
import { DatabaseAccess } from '../database-access'
import type { List } from './database-backups'
import { ProjectMenu, useDeleteProject } from './delete-project'
import { activeTab, Nothing, Page, Section } from '../page'
import { Pm2Page } from '../pm2'
import { ProjectAccessPage } from '../project-access'
import { ProjectMap } from '../project-map'
import { useAction } from '../use-action'
import { TagDialog } from '../tag-dialog'
import {
  ownSpace,
  useWorkspace,
  type AppRow,
  type ProjectRow,
} from '../workspace'
import { AppTable } from './apps'
import { ProjectVariables } from './project-variables'

export function ProjectPage({
  slug,
  tab: wanted,
}: {
  slug: string
  tab?: string
}) {
  const { user, list, spaces, refresh } = useWorkspace()
  const remove = useDeleteProject()
  const action = useAction(refresh)
  const { data: projects } = useLive<Project[]>('/projects')
  const { data: pm2 } = useLive<unknown[]>(`/projects/${slug}/pm2`)
  const project = list?.projects.find((item) => item.slug === slug)
  const apps = list?.apps.filter((item) => item.project === slug) ?? []
  const manage = !!project?.can_manage
  const space = spaces.find((item) => item.id === (project?.space ?? ownSpace))
  const [tagging, setTagging] = useState<AppRow>(),
    [renaming, setRenaming] = useState(false)
  const tagsUsed = [
    ...new Set(apps.flatMap((item) => (item.tag ? [item.tag] : []))),
  ].sort((a, b) => a.localeCompare(b))
  const groups = [...tagsUsed, ...(apps.some((item) => !item.tag) ? [''] : [])]
  const { data: databases } = useLive<List>(
    manage && wanted === 'access' ? `/projects/${slug}/databases` : null,
  )
  const tabs = [
    { id: 'apps', label: 'Apps' },
    ...(manage ? [{ id: 'variables', label: 'Variables' }] : []),
    { id: 'containers', label: 'Containers' },
    ...(pm2?.length ? [{ id: 'pm2', label: 'PM2' }] : []),
    ...(manage ? [{ id: 'access', label: 'Who can use it' }] : []),
    ...(project?.owned ? [{ id: 'settings', label: 'Settings' }] : []),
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
      actions={
        project && (
          <>
            {project.owned && (
              <Button variant="ghost" onClick={() => setRenaming(true)}>
                Rename
              </Button>
            )}
            {add}
            <ProjectMenu project={project} />
          </>
        )
      }
      lead={
        project &&
        `${apps.length} ${apps.length === 1 ? 'app or database' : 'apps and databases'}${
          space ? ` in ${space.name}` : ''
        }.`
      }
      tabs={tabs}
      tab={tab}
    >
      {renaming && project && (
        <RenameProject
          project={project}
          onClose={() => setRenaming(false)}
          onSaved={refresh}
        />
      )}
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
          <>
            <ProjectMap project={slug} apps={apps} />
            {groups.map((group) => (
              <Section
                key={group}
                title={tagsUsed.length ? group || 'No tag' : 'All of them'}
              >
                <AppTable
                  apps={apps.filter((app) => (app.tag ?? '') === group)}
                  action={action}
                  mayTag={(app) => app.can_deploy || manage}
                  onTag={setTagging}
                />
              </Section>
            ))}
          </>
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
      {tab === 'variables' && (
        <ProjectVariables project={slug} name={project?.name ?? slug} />
      )}
      {tab === 'containers' && (
        <Compute user={user} projects={projects ?? []} project={slug} />
      )}
      {tab === 'pm2' && (
        <Pm2Page user={user} projects={projects ?? []} project={slug} />
      )}
      {tab === 'access' && (
        <>
          <ProjectAccessPage user={user} project={slug} />
          {databases?.can_manage_access && !!databases.resources.length && (
            <DatabaseAccess project={slug} resources={databases.resources} />
          )}
        </>
      )}
      {tab === 'settings' && project?.owned && (
        <>
          <Section
            title="Name"
            description={`It is called ${project.name}. Its address stays the same when you rename it.`}
            action={<Button onClick={() => setRenaming(true)}>Rename</Button>}
          >
            {null}
          </Section>
          <Section
            title="Delete this project"
            description="Stops and deletes everything in it. You see the list first, and volumes stay unless you choose otherwise."
            action={
              <Button variant="destructive" onClick={() => remove(project)}>
                Delete project
              </Button>
            }
          >
            {null}
          </Section>
        </>
      )}
    </Page>
  )
}

function RenameProject({
  project,
  onClose,
  onSaved,
}: {
  project: ProjectRow
  onClose: () => void
  onSaved: () => void
}) {
  const { busy, error, run } = useAction(onSaved)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const name = String(new FormData(event.currentTarget).get('name')).trim()
    if (
      await run('rename', () =>
        api(`/admin/projects/${project.slug}`, 'PUT', { name }),
      )
    )
      onClose()
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>Rename {project.name}</DialogTitle>
        <DialogDescription>
          Only the name changes. Its apps keep running and keep their addresses.
        </DialogDescription>
        <Form onSubmit={(event) => void submit(event)}>
          <Field>
            <FieldLabel>Name</FieldLabel>
            <Input
              name="name"
              required
              maxLength={100}
              defaultValue={project.name}
              autoFocus
            />
          </Field>
          <ErrorMessage message={error} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!!busy}>
              {busy ? 'Saving…' : 'Rename'}
            </Button>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  )
}

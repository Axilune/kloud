import { useNavigate } from '@tanstack/react-router'
import { useState, type FormEvent, type ReactNode } from 'react'
import { api } from '../api'
import { ErrorMessage } from '../components'
import { Button, Input } from '../components/ui/controls'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
} from '../components/ui/dialog'
import { Field, FieldLabel } from '../components/ui/field'
import { Form } from '../components/ui/form'
import { organizationSlug as slugOf } from '../organization-switcher'
import { useAction } from '../use-action'
import { ownSpace, useWorkspace } from '../workspace'

/** Groups apps that belong together. A single app does not need one. */
export function NewProjectButton({
  onMade,
  children,
}: {
  /** What to do with the new project instead of opening it. */
  onMade?: (slug: string) => void
  /** Another button that opens the dialog. */
  children?: ReactNode
}) {
  const { space, list, refresh } = useWorkspace()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const { busy, error, run } = useAction(refresh)
  if (space === ownSpace && !list?.can_create_project) return null
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    // The button can be inside another form, which must not be sent.
    event.stopPropagation()
    const name = String(new FormData(event.currentTarget).get('name')).trim()
    const body = { slug: slugOf(name) || 'project', name }
    await run('create', async () => {
      const made = await api<{ project?: string }>(
        space === ownSpace ? '/admin/projects' : `/spaces/${space}/projects`,
        'POST',
        body,
      )
      const slug = made.project ?? body.slug
      setOpen(false)
      if (onMade) onMade(slug)
      else
        await navigate({
          to: '/projects/$projectSlug',
          params: { projectSlug: slug },
        })
    })
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {children ?? <Button variant="outline">New project</Button>}
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>New project</DialogTitle>
        <DialogDescription>
          A project keeps apps together that belong together, such as a website
          and its database. A single app does not need one.
        </DialogDescription>
        <Form onSubmit={(event) => void submit(event)}>
          <Field>
            <FieldLabel>Name</FieldLabel>
            <Input name="name" required maxLength={60} autoFocus />
          </Field>
          <ErrorMessage message={error} />
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button variant="primary" disabled={!!busy}>
              {busy ? 'Creating…' : 'Create project'}
            </Button>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  )
}

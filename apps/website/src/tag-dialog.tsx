import { useState } from 'react'
import { api } from './api'
import { ErrorMessage } from './components'
import { Button, Input } from './components/ui/controls'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from './components/ui/dialog'
import { Field, FieldLabel } from './components/ui/field'
import { Form } from './components/ui/form'
import { useAction } from './use-action'
import type { AppRow } from './workspace'

const common = ['Services', 'Databases', 'Websites', 'Workers']

/** Puts one app or database of a project in a group. */
export function TagDialog({
  app,
  used,
  onClose,
  onSaved,
}: {
  app: AppRow
  used: string[]
  onClose: () => void
  onSaved: () => void
}) {
  const action = useAction(onSaved)
  const [tag, setTag] = useState(app.tag ?? '')
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  const offered = [
    ...used,
    ...common.filter((item) => !used.some((other) => same(other, item))),
  ]
  async function save(value: string) {
    // "database" joins an existing "Database" instead of a second group.
    const name = used.find((item) => same(item, value.trim())) ?? value.trim()
    const path =
      app.type === 'database' ? `databases/${app.id}` : `services/${app.slug}`
    if (
      await action.run('save', () =>
        api(`/projects/${app.project}/${path}/tag`, 'PUT', {
          tag: name || null,
        }),
      )
    )
      onClose()
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogTitle>Tag for {app.name}</DialogTitle>
        <DialogDescription>
          Apps with the same tag are listed together in the project.
        </DialogDescription>
        <Form
          onSubmit={(event) => {
            event.preventDefault()
            void save(tag)
          }}
        >
          <div className="flex flex-wrap gap-2">
            {offered.map((item) => (
              <Button
                key={item}
                type="button"
                size="sm"
                variant={same(item, tag.trim()) ? 'primary' : 'outline'}
                aria-pressed={same(item, tag.trim())}
                onClick={() => setTag(item)}
              >
                {item}
              </Button>
            ))}
          </div>
          <Field>
            <FieldLabel>Tag</FieldLabel>
            <Input
              value={tag}
              maxLength={40}
              placeholder="Or type your own"
              onChange={(event) => setTag(event.target.value)}
            />
          </Field>
          <ErrorMessage message={action.error} />
          <DialogFooter>
            {app.tag && (
              <Button
                type="button"
                variant="outline"
                disabled={!!action.busy}
                onClick={() => void save('')}
              >
                Remove tag
              </Button>
            )}
            <Button variant="primary" disabled={!!action.busy}>
              Save
            </Button>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  )
}

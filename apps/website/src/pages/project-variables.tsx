import {
  parseEnvironment,
  type AnyVariableType,
} from '@kloud/protocol/environment'
import type { VariableType } from '@kloud/protocol/platform'
import { Clipboard, Plus } from 'lucide-react'
import { useState } from 'react'
import { api } from '../api'
import { ErrorMessage, useLive } from '../components'
import { SettingRow } from '../components/setting-row'
import { Badge } from '../components/ui/badge'
import { Card, TableCard } from '../components/ui/card'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import {
  Button,
  Checkbox,
  Input,
  savedMask,
  Textarea,
} from '../components/ui/controls'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../components/ui/dialog'
import {
  Field,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '../components/ui/field'
import { Form } from '../components/ui/form'
import { SearchSelect } from '../components/ui/search-select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table'
import { typeNames } from '../environment-editor'
import { Nothing, Section } from '../page'
import { useAction } from '../use-action'

interface SharedVariable {
  name: string
  /** Null for one that the list hides. */
  value: string | null
  secret: boolean
  /** Null is automatic. */
  type: VariableType | null
  /** `own` if the app sets the same name itself. */
  apps: { slug: string; name: string; own: boolean }[]
}
interface ProjectApp {
  slug: string
  name: string
  /** Not for uploaded files, which read no variables. */
  usable: boolean
}
interface SharedList {
  variables: SharedVariable[]
  apps: ProjectApp[]
}

/** Values that several apps of a project need, set in one place. */
export function ProjectVariables({
  project,
  name,
}: {
  project: string
  name: string
}) {
  const [turn, setTurn] = useState(0)
  const { data, error } = useLive<SharedList>(
    `/projects/${project}/variables`,
    turn,
  )
  const [changing, setChanging] = useState<SharedVariable>(),
    [open, setOpen] = useState<'add' | 'paste'>()
  const close = () => {
    setOpen(undefined)
    setChanging(undefined)
  }
  const shared = {
    project,
    apps: data?.apps.filter((app) => app.usable) ?? [],
    onClose: close,
    onSaved: () => setTurn((n) => n + 1),
  }
  return (
    <>
      <Section
        title={`Shared with the apps of ${name}`}
        description="Set something once and choose which apps get it. An app can still use a value of its own."
        action={
          data && (
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => setOpen('paste')}>
                <Clipboard aria-hidden="true" />
                Paste a .env file
              </Button>
              <Button variant="primary" onClick={() => setOpen('add')}>
                <Plus aria-hidden="true" />
                Add variable
              </Button>
            </div>
          )
        }
      >
        <ErrorMessage message={error} />
        {data &&
          (data.variables.length ? (
            <VariableTable variables={data.variables} onChange={setChanging} />
          ) : (
            <Nothing title="Nothing is shared in this project yet" />
          ))}
      </Section>
      {!!data?.variables.length && (
        <Card>
          <div>
            <p className="font-semibold">
              Changing one of these deploys nothing by itself
            </p>
            <p className="mt-0.5 text-[13px] leading-normal text-muted-foreground">
              Each app that gets it shows that it has changes which are not
              live, and you deploy them when it suits you.
            </p>
          </div>
        </Card>
      )}
      {(open === 'add' || changing) && (
        <VariableDialog
          {...shared}
          variable={changing}
          taken={data?.variables.map((item) => item.name) ?? []}
        />
      )}
      {open === 'paste' && (
        <PasteDialog
          {...shared}
          taken={data?.variables.map((item) => item.name) ?? []}
        />
      )}
    </>
  )
}

function VariableTable({
  variables,
  onChange,
}: {
  variables: SharedVariable[]
  onChange: (variable: SharedVariable) => void
}) {
  return (
    <TableCard>
      {/* On a phone everything about one variable is below its name. */}
      <Table className="table-fixed max-desk:block">
        <TableHeader className="max-desk:hidden">
          <TableRow>
            <TableHead className="w-[24%]">Name</TableHead>
            <TableHead className="w-[26%]">Value</TableHead>
            <TableHead>Apps that get it</TableHead>
            <TableHead className="w-[104px]">
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody className="max-desk:block">
          {variables.map((variable) => (
            <TableRow
              key={variable.name}
              className="max-desk:grid max-desk:grid-cols-[minmax(0,1fr)_auto] max-desk:items-center max-desk:gap-y-1.5 max-desk:px-4 max-desk:py-3 max-desk:[&>td]:p-0!"
            >
              <TableCell className="font-mono text-[13px] break-all whitespace-normal">
                {variable.name}
              </TableCell>
              <TableCell className="text-muted-foreground max-desk:col-span-2 max-desk:row-start-2">
                {variable.value === null ? (
                  <span aria-label="Hidden value" role="img">
                    ••••••••
                  </span>
                ) : (
                  <span
                    className="block truncate font-mono text-[13px]"
                    title={variable.value}
                  >
                    {variable.value || 'Empty'}
                  </span>
                )}
              </TableCell>
              <TableCell className="whitespace-normal max-desk:col-span-2 max-desk:row-start-3">
                <div className="flex flex-wrap gap-1.5">
                  {variable.apps.map((app) => (
                    <Badge
                      key={app.slug}
                      variant="outline"
                      className={
                        app.own
                          ? 'border-warning-border bg-warning-surface text-status-warning'
                          : 'text-muted-foreground'
                      }
                    >
                      {app.name}
                      {app.own && ', uses its own'}
                    </Badge>
                  ))}
                  {!variable.apps.length && (
                    <span className="text-[13px] text-dim">No app yet</span>
                  )}
                </div>
              </TableCell>
              <TableCell className="text-right max-desk:col-start-2 max-desk:row-start-1">
                <Button
                  size="sm"
                  aria-label={`Change ${variable.name}`}
                  onClick={() => onChange(variable)}
                >
                  Change
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableCard>
  )
}

interface DialogProps {
  project: string
  apps: ProjectApp[]
  /** Names that are shared already. */
  taken: string[]
  onClose: () => void
  onSaved: () => void
}

function AppChoice({
  apps,
  chosen,
  onChange,
}: {
  apps: ProjectApp[]
  chosen: string[]
  onChange: (chosen: string[]) => void
}) {
  const all = apps.length > 0 && apps.every((app) => chosen.includes(app.slug))
  return (
    <FieldSet className="gap-2.5">
      <FieldLegend variant="label" className="mb-0">
        Apps that get it
      </FieldLegend>
      {apps.length ? (
        <>
          <div className="grid max-h-52 gap-x-4 gap-y-2.5 overflow-y-auto p-1 sm:grid-cols-2">
            {apps.map((app) => (
              <Field
                key={app.slug}
                orientation="horizontal"
                className="items-center gap-2.5"
              >
                <Checkbox
                  checked={chosen.includes(app.slug)}
                  onCheckedChange={(on) =>
                    onChange(
                      on === true
                        ? [...chosen, app.slug]
                        : chosen.filter((slug) => slug !== app.slug),
                    )
                  }
                />
                <FieldLabel className="min-w-0 font-normal break-words">
                  {app.name}
                </FieldLabel>
              </Field>
            ))}
          </div>
          {apps.length > 2 && (
            <Button
              type="button"
              variant="link"
              className="h-auto self-start p-0 text-[13px]"
              onClick={() => onChange(all ? [] : apps.map((app) => app.slug))}
            >
              {all ? 'Choose none' : 'Choose all of them'}
            </Button>
          )}
        </>
      ) : (
        <p className="text-[13px] text-muted-foreground">
          There is no app in this project that can read variables yet.
        </p>
      )}
    </FieldSet>
  )
}

function VariableDialog({
  project,
  apps,
  taken,
  variable,
  onClose,
  onSaved,
}: DialogProps & {
  /** Only when it exists already. */
  variable?: SharedVariable
}) {
  const action = useAction(onSaved)
  const { confirm, confirmationDialog } = useConfirmation()
  const [name, setName] = useState(variable?.name ?? ''),
    [value, setValue] = useState(variable ? (variable.value ?? savedMask) : ''),
    [edited, setEdited] = useState(false),
    [secret, setSecret] = useState(variable?.secret ?? true),
    [type, setType] = useState<AnyVariableType>(variable?.type ?? 'auto'),
    [chosen, setChosen] = useState(
      variable?.apps
        .map((app) => app.slug)
        .filter((slug) => apps.some((app) => app.slug === slug)) ?? [],
    )
  const masked = !!variable && variable.value === null && !edited
  const hidden = secret || masked
  const path = `/projects/${project}/variables`
  const own = variable?.apps.filter((app) => app.own) ?? []
  const problem =
    // Empty clears the last one, which leaving it out would not.
    variable || !name
      ? ''
      : !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)
        ? 'Use letters, digits and underscores, and no digit at the start'
        : taken.includes(name)
          ? 'This name is shared already. Change that one instead.'
          : ''
  async function save() {
    const rest = { secret, type: type === 'auto' ? null : type, apps: chosen }
    const saved = await action.run('save', () =>
      variable
        ? api(`${path}/${variable.name}`, 'PUT', {
            ...rest,
            ...(edited && { value }),
          })
        : api(path, 'POST', { ...rest, variables: [{ name, value }] }),
    )
    if (saved) onClose()
  }
  async function remove() {
    if (
      variable &&
      (await confirm({
        title: `Delete ${variable.name}?`,
        description:
          'The apps that get it keep it until their next deployment.',
        actionLabel: 'Delete',
        variant: 'destructive',
      })) &&
      (await action.run('delete', () =>
        api(`${path}/${variable.name}`, 'DELETE'),
      ))
    )
      onClose()
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        {confirmationDialog}
        <DialogTitle>
          {variable ? `Change ${variable.name}` : 'Add a shared variable'}
        </DialogTitle>
        <DialogDescription>
          Saving deploys nothing. The apps use it from their next deployment or
          restart with new variables.
        </DialogDescription>
        <Form
          onSubmit={(event) => {
            event.preventDefault()
            if (!problem) void save()
          }}
        >
          {!variable && (
            <Field>
              <FieldLabel>Name</FieldLabel>
              <Input
                required
                autoFocus
                maxLength={200}
                placeholder="NAME"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                className="font-mono"
                validationMessage={problem}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
          )}
          <Field>
            <FieldLabel>Value</FieldLabel>
            <Input
              type={hidden ? 'password' : 'text'}
              autoComplete={hidden ? 'new-password' : 'off'}
              placeholder="Empty"
              spellCheck={false}
              className="font-mono"
              value={value}
              saved={
                variable && masked
                  ? async () =>
                      (
                        await api<{ value: string }>(
                          `${path}/${variable.name}/value`,
                        )
                      ).value
                  : undefined
              }
              onChange={(event) => {
                const next = event.target.value
                // Typing behind the mask starts a new value.
                setValue(
                  masked && next.startsWith(savedMask)
                    ? next.slice(savedMask.length)
                    : next,
                )
                setEdited(true)
              }}
            />
          </Field>
          <SettingRow
            title="Hide the value in this list"
            detail="Values are always stored encrypted."
            checked={secret}
            onChange={setSecret}
          />
          <AppChoice apps={apps} chosen={chosen} onChange={setChosen} />
          {!!own.length && (
            <p className="text-[13px] text-status-warning">
              {own.map((app) => app.name).join(', ')}{' '}
              {own.length === 1 ? 'has' : 'have'} a value of{' '}
              {own.length === 1 ? 'its' : 'their'} own for this name, and that
              one is used.
            </p>
          )}
          <Field>
            <FieldLabel>Used for</FieldLabel>
            <SearchSelect
              value={type}
              onChange={(event) =>
                setType(event.target.value as AnyVariableType)
              }
            >
              {Object.entries(typeNames).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </SearchSelect>
            <FieldDescription>
              Automatic is for the running app, and also for the build if the
              Dockerfile asks for it.
            </FieldDescription>
          </Field>
          <ErrorMessage message={action.error} />
          <DialogFooter>
            {variable && (
              <Button
                type="button"
                variant="destructive"
                className="sm:mr-auto"
                disabled={!!action.busy}
                onClick={() => void remove()}
              >
                Delete
              </Button>
            )}
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!!action.busy}>
              {action.busy === 'save' ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  )
}

function PasteDialog({ project, apps, taken, onClose, onSaved }: DialogProps) {
  const action = useAction(onSaved)
  const [text, setText] = useState(''),
    [secret, setSecret] = useState(true),
    [chosen, setChosen] = useState<string[]>([])
  let values: Record<string, string> = {}
  let problem = ''
  try {
    values = parseEnvironment(text)
  } catch (error) {
    problem = error instanceof Error ? error.message : 'Invalid document'
  }
  const names = Object.keys(values)
  const replace = names.filter((name) => taken.includes(name))
  const added = names.length - replace.length
  async function save() {
    if (
      await action.run('save', () =>
        api(`/projects/${project}/variables`, 'POST', {
          variables: Object.entries(values).map(([name, value]) => ({
            name,
            value,
          })),
          replace,
          secret,
          type: null,
          apps: chosen,
        }),
      )
    )
      onClose()
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>Paste a .env file</DialogTitle>
        <DialogDescription>
          Every variable in it is shared with the apps you choose. Nothing that
          is shared already is removed.
        </DialogDescription>
        <Form
          onSubmit={(event) => {
            event.preventDefault()
            if (!problem && names.length) void save()
          }}
        >
          <Field>
            <FieldLabel>Contents of the file</FieldLabel>
            <Textarea
              autoFocus
              wrap="off"
              rows={8}
              spellCheck={false}
              autoCapitalize="none"
              placeholder={'API_URL=https://api.example.com\nLOG_LEVEL=info'}
              className="font-mono text-[13px] md:text-[13px]"
              validationMessage={problem}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          </Field>
          {!problem && !!names.length && (
            <p role="status" className="text-[13px] text-muted-foreground">
              {!!added && `${added} new. `}
              {!!replace.length &&
                `${replace.join(', ')} ${replace.length === 1 ? 'gets' : 'get'} the new value and ${replace.length === 1 ? 'keeps its' : 'keep their'} apps.`}
            </p>
          )}
          <SettingRow
            title="Hide the values in this list"
            detail="For the new ones. Values are always stored encrypted."
            checked={secret}
            onChange={setSecret}
          />
          <AppChoice apps={apps} chosen={chosen} onChange={setChosen} />
          <ErrorMessage message={action.error} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={!!action.busy || !!problem || !names.length}
            >
              {action.busy
                ? 'Saving…'
                : names.length
                  ? `Save ${names.length} ${names.length === 1 ? 'variable' : 'variables'}`
                  : 'Save'}
            </Button>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  )
}

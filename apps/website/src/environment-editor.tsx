import { useConfirmation } from './components/ui/confirmation-dialog'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Eye, EyeOff, Plus, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import {
  parseEnvironment,
  parseTypedEnvironment,
  formatEnvironment,
  type AnyVariableType,
} from '@kloud/protocol/environment'
import type { VariableType } from '@kloud/protocol/platform'
import { api } from './api'
import { ErrorMessage } from './components'
import { CopyButton } from './components/copy-button'
import { SearchField } from './components/search-field'
import { StateMark } from './components/state-mark'
import { ToggleGroup, ToggleGroupItem } from './components/ui/toggle-group'
import { Button, Input, savedMask, Textarea } from './components/ui/controls'
import { SearchSelect } from './components/ui/search-select'
import { Switch } from './components/ui/switch'
import { cn } from '@/lib/utils'

export type VariableTypes = Record<string, VariableType>
export const typeNames: Record<AnyVariableType, string> = {
  auto: 'Automatic',
  runtime: 'Running',
  build: 'Build',
  both: 'Build and running',
  secret: 'Build secret',
  'secret-both': 'Build secret and running',
}
/** BuildKit fills these in by itself. */
const automaticArguments =
  /^(TARGET|BUILD)(PLATFORM|OS|ARCH|VARIANT)$|^BUILDKIT_|^(HTTPS?|FTP|NO|ALL)_PROXY$/i
/** Bundlers put variables with these names into what a visitor downloads. */
const forVisitors = /^(NEXT_PUBLIC_|VITE_)/
const validName = /^[A-Za-z_][A-Za-z0-9_]*$/
const commentsKey = 'kloud-type-comments'
function savedComments() {
  try {
    return localStorage.getItem(commentsKey) !== 'off'
  } catch {
    return true
  }
}
type Row = [key: string, value: string, type: AnyVariableType]
const typed = (types: VariableTypes | undefined, key: string) =>
  types && Object.hasOwn(types, key) ? types[key]! : 'auto'
const toRows = (values: Record<string, string>, types?: VariableTypes): Row[] =>
  Object.entries(values).map(([key, value]) => [key, value, typed(types, key)])
/** Only what a person chose is kept. */
const toTypes = (entries: [string, AnyVariableType][]) =>
  Object.fromEntries(
    entries.filter(([key, type]) => key && type !== 'auto'),
  ) as VariableTypes

/** What happened to a variable since it was saved. */
type Change = 'Added' | 'Changed' | 'Removed'

export function EnvironmentEditor({
  value,
  types,
  builds,
  asked,
  original,
  originalTypes,
  onChange,
  revealUrl,
  onReveal,
  allowPlaintext = false,
}: {
  value: Record<string, string>
  types?: VariableTypes
  /** What Kloud builds. Without it there is no choice of when one is used. */
  builds?: 'dockerfile' | 'compose' | 'static'
  /** What the Dockerfile asks for with ARG, if Kloud has read it. */
  asked?: string[]
  /** What is saved. With it, every row says what changed since. */
  original?: Record<string, string>
  originalTypes?: VariableTypes
  onChange: (value: Record<string, string>, types: VariableTypes) => void
  revealUrl?: string
  onReveal?: (original: Record<string, string>) => void
  /** New, locally entered values do not require revealing saved secrets. */
  allowPlaintext?: boolean
}) {
  const { confirm, confirmationDialog } = useConfirmation()
  const [mode, setMode] = useState<'list' | 'text'>('list')
  const [rows, setRows] = useState(() => toRows(value, types))
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [revealed, setRevealed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [comments, setComments] = useState(savedComments)
  const [find, setFind] = useState('')
  const [filter, setFilter] = useState('all')
  const [adding, setAdding] = useState(false)
  /** The saved values, as long as all of them are shown. */
  const [shown, setShown] = useState<Record<string, string>>()
  const commented = !!builds && comments
  const readable = allowPlaintext || !!revealUrl
  // Text that does not mention a type leaves the variable as it was.
  const before = useRef<VariableTypes>({})
  function read(text: string): [Record<string, string>, VariableTypes] {
    const { values, types: said } = commented
      ? parseTypedEnvironment(text)
      : { values: parseEnvironment(text), types: {} }
    return [
      values,
      toTypes(
        Object.keys(values).map((key) => [
          key,
          Object.hasOwn(said, key) ? said[key]! : typed(before.current, key),
        ]),
      ),
    ]
  }
  function show(values: Record<string, string>, on = commented) {
    before.current = types ?? {}
    setText(formatEnvironment(values, on ? (types ?? {}) : undefined))
    setMode('text')
  }
  useEffect(() => {
    if (mode === 'list')
      setRows((previous) => [
        ...toRows(value, types),
        ...previous.filter(([key]) => !key),
      ])
  }, [value, types])
  function problem(key: string, all = rows) {
    if (!key) return ''
    if (!validName.test(key))
      return 'Use letters, digits, and underscores; start with a letter or underscore.'
    return all.filter(([other]) => other === key).length > 1
      ? 'This name is there twice.'
      : ''
  }
  function update(next: Row[]) {
    setRows(next)
    setError('')
    if (next.some(([key]) => problem(key, next))) return
    onChange(
      Object.fromEntries(
        next.filter(([key]) => key).map(([key, v]) => [key, v]),
      ),
      toTypes(next.map(([key, , type]) => [key, type])),
    )
  }
  const change = (index: number, patch: Partial<Record<0 | 1 | 2, string>>) =>
    update(
      rows.map((row, i) =>
        i === index ? (Object.assign([...row], patch) as Row) : row,
      ),
    )
  function add(key = '') {
    setFind('')
    setFilter('all')
    setAdding(true)
    if (key) update([...rows, [key, '', 'auto']])
    else setRows([...rows, ['', '', 'auto']])
  }
  async function savedValues() {
    return parseEnvironment((await api<{ text: string }>(revealUrl!)).text)
  }
  async function savedValue(key: string) {
    const values = await savedValues()
    if (!Object.hasOwn(values, key))
      throw new Error('No value is saved under this name yet.')
    return values[key]!
  }
  const masked = Object.values(value).includes(savedMask)
  /** The draft, with what is saved in place of every mask. */
  const unmask = (from: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(value).map(([key, v]) => [
        key,
        v === savedMask && Object.hasOwn(from, key) ? from[key]! : v,
      ]),
    )
  async function toggleShown() {
    if (shown) {
      setShown(undefined)
      return
    }
    setError('')
    setBusy(true)
    try {
      setShown(masked && revealUrl ? await savedValues() : {})
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to show the values')
    } finally {
      setBusy(false)
    }
  }
  async function openText() {
    setError('')
    if (!allowPlaintext && !revealed) {
      if (!revealUrl) return
      if (
        !(await confirm({
          title: 'Reveal service variables?',
          description:
            'Load the complete plaintext variables into this editor?',
          actionLabel: 'Reveal variables',
        }))
      )
        return
      setBusy(true)
      try {
        const saved = await savedValues()
        // Preserve unsaved additions, deletions and edits of the list.
        const next = unmask(saved)
        onChange(next, types ?? {})
        onReveal?.(saved)
        setRevealed(true)
        show(next)
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Unable to reveal variables')
      } finally {
        setBusy(false)
      }
    } else {
      show(value)
    }
  }
  function openList() {
    try {
      const [next, nextTypes] = read(text)
      onChange(next, nextTypes)
      setRows(toRows(next, nextTypes))
      setError('')
      setMode('list')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Invalid document')
    }
  }
  const changed = ([key, v, type]: Row): Change | undefined =>
    !original || !key
      ? undefined
      : !Object.hasOwn(original, key)
        ? 'Added'
        : original[key] !== v || typed(originalTypes, key) !== type
          ? 'Changed'
          : undefined
  const words = find.trim().toLowerCase()
  const fits = (row: Row, what: Change | undefined) =>
    row[0].toLowerCase().includes(words) &&
    (filter === 'all' ||
      (filter === 'changed' ? !!what : !['auto', 'runtime'].includes(row[2])))
  const names = new Set(rows.map(([key]) => key))
  const list = [
    ...rows
      .map((row, index) => ({ row, index, what: changed(row) }))
      // What still needs a person stays, or saving would leave it out.
      .filter(({ row, what }) => !row[0] || problem(row[0]) || fits(row, what)),
    ...Object.entries(original ?? {})
      .filter(([key]) => !names.has(key))
      .map(([key, v]) => ({
        row: [key, v, typed(originalTypes, key)] as Row,
        index: -1,
        what: 'Removed' as const,
      }))
      .filter(({ row, what }) => fits(row, what)),
  ]
  const missing = (builds === 'dockerfile' ? (asked ?? []) : []).filter(
    (key) => !names.has(key) && !automaticArguments.test(key),
  )
  const columns = builds
    ? '@2xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)_minmax(0,4fr)_4.25rem]'
    : '@2xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)_4.25rem]'
  const lines = text.split('\n').length
  return (
    <div className="@container flex min-w-0 flex-col gap-3.5">
      {confirmationDialog}
      <div className="flex flex-wrap items-center gap-2.5">
        <ToggleGroup
          type="single"
          value={mode}
          aria-label="How to edit the variables"
          onValueChange={(next) => {
            if (!next || next === mode) return
            if (next === 'text') void openText()
            else openList()
          }}
        >
          <ToggleGroupItem value="list" disabled={busy}>
            List
          </ToggleGroupItem>
          <ToggleGroupItem value="text" disabled={busy || !readable}>
            .env file
          </ToggleGroupItem>
        </ToggleGroup>
        {mode === 'list' && rows.length > 3 && (
          <>
            <SearchField
              label="Find a variable"
              className="flex-[1_1_180px] sm:max-w-[300px]"
              value={find}
              onChange={(event) => setFind(event.target.value)}
            />
            {(original || builds) && (
              <SearchSelect
                aria-label="Which variables to show"
                className="h-9 w-44"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              >
                <option value="all">All variables</option>
                {original && <option value="changed">Only changed</option>}
                {builds && <option value="build">Used by the build</option>}
              </SearchSelect>
            )}
          </>
        )}
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          {readable && !!Object.keys(value).length && (
            <>
              {mode === 'list' && (
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() => void toggleShown()}
                >
                  {shown ? (
                    <EyeOff aria-hidden="true" />
                  ) : (
                    <Eye aria-hidden="true" />
                  )}
                  {shown ? 'Hide values' : 'Show values'}
                </Button>
              )}
              <CopyButton
                variant="secondary"
                label="Copy all variables"
                text={async () =>
                  formatEnvironment(
                    masked && revealUrl ? unmask(await savedValues()) : value,
                    commented ? (types ?? {}) : undefined,
                  )
                }
                onError={setError}
              >
                Copy as .env
              </CopyButton>
            </>
          )}
          {mode === 'list' && (
            <Button type="button" onClick={() => add()}>
              <Plus aria-hidden="true" />
              Add variable
            </Button>
          )}
        </div>
      </div>
      {!readable && (
        <p className="text-[13px] text-muted-foreground">
          The .env file needs the separate permission to reveal service secrets,
          and saved settings. You can still change variables in the list.
        </p>
      )}
      {mode === 'list' && <ErrorMessage message={error} />}
      {mode === 'text' ? (
        <div className="flex flex-wrap items-start gap-5">
          <div
            className={cn(
              'flex min-w-0 flex-[999_1_min(460px,100%)] overflow-hidden rounded-xl border bg-muted focus-within:border-ring',
              error ? 'border-status-danger' : 'border-border',
            )}
          >
            <pre
              aria-hidden="true"
              className="m-0 shrink-0 border-r border-border py-3.5 pr-2.5 pl-3.5 text-right font-mono text-[13px] leading-[22px] text-dim select-none"
            >
              {Array.from({ length: lines }, (_, i) => i + 1).join('\n')}
            </pre>
            <Textarea
              aria-label="Complete .env file"
              placeholder="Paste your existing .env here"
              validationMessage={error}
              wrap="off"
              value={text}
              spellCheck={false}
              className="resize-none overflow-y-hidden rounded-none border-0 bg-transparent p-3.5 font-mono text-[13px] leading-[22px] whitespace-pre focus-visible:ring-0 md:text-[13px]"
              style={{ height: Math.max(18, lines + 1) * 22 + 28 }}
              onChange={(e) => {
                setText(e.target.value)
                try {
                  onChange(...read(e.target.value))
                  setError('')
                } catch (e) {
                  setError(e instanceof Error ? e.message : 'Invalid document')
                }
              }}
            />
          </div>
          <div className="flex min-w-0 flex-[1_1_260px] flex-col gap-3 text-[13px] leading-normal text-muted-foreground">
            <div role="status">
              {error ? (
                <>
                  <StateMark
                    state="failed"
                    label={error}
                    className="whitespace-normal"
                  />
                  <p className="mt-1">
                    Nothing is changed until this line can be read.
                  </p>
                </>
              ) : (
                <StateMark
                  state="done"
                  label={`${Object.keys(value).length} ${Object.keys(value).length === 1 ? 'variable' : 'variables'} read`}
                />
              )}
            </div>
            <p>
              Paste a whole file here.
              {original &&
                ' A name that you leave out is removed, and you see that before you save.'}{' '}
              Dollar signs are ordinary characters. A value in double quotes may
              span lines and use \n, \t, \" and \\.
            </p>
            {builds && (
              <>
                <Field orientation="horizontal" className="items-start">
                  <Switch
                    checked={comments}
                    disabled={!!error}
                    onCheckedChange={(on) => {
                      setComments(on)
                      show(value, on)
                      try {
                        localStorage.setItem(commentsKey, on ? 'on' : 'off')
                      } catch {}
                    }}
                  />
                  <div className="flex min-w-0 flex-col gap-1">
                    <FieldLabel>Type comments</FieldLabel>
                    <FieldDescription>
                      {comments
                        ? 'A comment above a variable says what it is for, also in another app you paste it into. You can use automatic, runtime, build or build secret, and add runtime to the last two.'
                        : 'Comments are ignored. Variables keep the type they have, and new ones are automatic.'}
                    </FieldDescription>
                  </div>
                </Field>
                {comments && (
                  <pre className="m-0 overflow-x-auto rounded-md border border-border px-3 py-2.5 font-mono text-[12.5px] leading-relaxed">
                    {
                      '# kloud: build, runtime\nNEXT_PUBLIC_API_URL=…\n# kloud: build secret\nNPM_TOKEN=…'
                    }
                  </pre>
                )}
              </>
            )}
          </div>
        </div>
      ) : list.length ? (
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <div
            aria-hidden="true"
            className={cn(
              'hidden gap-2.5 border-b border-border px-4 py-2.5 text-[12.5px] font-medium text-dim @2xl:grid',
              columns,
            )}
          >
            <span>Name</span>
            <span>Value</span>
            {builds && <span>Used for</span>}
          </div>
          <ul className="m-0 list-none divide-y divide-border p-0">
            {list.map(({ row, index, what }) => {
              const [key, v, type] = row
              const gone = index < 0
              const visitors =
                !gone && !!builds && type !== 'runtime' && forVisitors.test(key)
              return (
                <li
                  key={gone ? `gone ${key}` : index}
                  className={cn(
                    'grid items-start gap-2.5 px-4 py-2',
                    columns,
                    what && 'bg-selected',
                  )}
                >
                  <Field className="min-w-0 gap-1">
                    {gone ? (
                      <code className="py-2 text-[13px] break-all text-muted-foreground line-through">
                        {key}
                      </code>
                    ) : (
                      <Input
                        aria-label="Variable name"
                        placeholder="NAME"
                        autoFocus={adding && !key}
                        autoComplete="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        className="font-mono text-[13px] md:text-[13px]"
                        required={!!v}
                        validationMessage={problem(key)}
                        value={key}
                        onChange={(e) => change(index, { 0: e.target.value })}
                      />
                    )}
                    {(what || visitors) && (
                      <p className="text-[12.5px] text-muted-foreground">
                        {what && (
                          <span
                            className={
                              gone ? 'text-status-danger' : 'text-primary'
                            }
                          >
                            {what}
                          </span>
                        )}
                        {what && visitors && '. '}
                        {visitors && 'Visitors can read this one'}
                      </p>
                    )}
                  </Field>
                  {gone ? (
                    <p className="py-2 text-[13px] text-muted-foreground @max-2xl:hidden">
                      Gone after you save
                    </p>
                  ) : (
                    <Field className="min-w-0">
                      <Input
                        key={shown ? 'shown' : 'hidden'}
                        aria-label="Value"
                        type={shown ? 'text' : 'password'}
                        placeholder="Empty"
                        autoComplete={shown ? 'off' : 'new-password'}
                        spellCheck={false}
                        className="font-mono text-[13px] md:text-[13px]"
                        value={
                          shown && v === savedMask && Object.hasOwn(shown, key)
                            ? shown[key]
                            : v
                        }
                        {...(!shown && {
                          saved:
                            revealUrl && v === savedMask
                              ? () => savedValue(key)
                              : undefined,
                        })}
                        onChange={(e) => change(index, { 1: e.target.value })}
                      />
                    </Field>
                  )}
                  {builds &&
                    (gone ? (
                      <span className="@max-2xl:hidden" />
                    ) : (
                      <Field className="min-w-0">
                        <SearchSelect
                          aria-label="Used for"
                          value={
                            builds === 'static' && type === 'auto'
                              ? 'runtime'
                              : type
                          }
                          onChange={(e) => change(index, { 2: e.target.value })}
                        >
                          {Object.entries(typeNames)
                            // Kloud's own Dockerfile for a site asks for nothing.
                            .filter(
                              ([id]) => builds !== 'static' || id !== 'auto',
                            )
                            .map(([id, name]) => (
                              <option key={id} value={id}>
                                {id === 'auto' && asked && key
                                  ? `${name}: ${asked.includes(key) ? 'build and running' : 'running'}`
                                  : name}
                              </option>
                            ))}
                        </SearchSelect>
                      </Field>
                    ))}
                  <div className="flex min-h-[38px] items-center justify-end">
                    {gone ? (
                      <Button
                        type="button"
                        variant="link"
                        className="h-[38px] text-[13px]"
                        aria-label={`Keep ${key}`}
                        onClick={() => update([...rows, row])}
                      >
                        Keep it
                      </Button>
                    ) : (
                      <>
                        {(v !== savedMask || revealUrl) && (
                          <CopyButton
                            size="icon-sm"
                            label={`Copy the value of ${key || 'this variable'}`}
                            text={v === savedMask ? () => savedValue(key) : v}
                            onError={setError}
                          />
                        )}
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Remove ${key || 'this variable'}`}
                          title="Remove"
                          onClick={() =>
                            update(rows.filter((_, i) => i !== index))
                          }
                        >
                          <Trash2 aria-hidden="true" />
                        </Button>
                      </>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      ) : (
        <p className="rounded-xl border border-dashed border-dashed px-6 py-7 text-center text-[13px] text-muted-foreground">
          {rows.length ? 'No variable matches this.' : 'No variables yet.'}
        </p>
      )}
      {mode === 'list' && !!missing.length && (
        <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
          <span>
            The Dockerfile also asks for{' '}
            {missing.length === 1 ? 'this, without' : 'these, without'} a value
            here:
          </span>
          {missing.map((key) => (
            <Button
              key={key}
              type="button"
              size="sm"
              className="font-mono"
              aria-label={`Add ${key}`}
              onClick={() => add(key)}
            >
              <Plus aria-hidden="true" />
              {key}
            </Button>
          ))}
        </div>
      )}
      {builds && (
        <BuildHelp
          builds={builds}
          types={Object.values(types ?? {})}
          automatic={Object.keys(value).filter(
            (key) => typed(types, key) === 'auto',
          )}
          asked={asked}
        />
      )}
    </div>
  )
}

/** What a person still has to do so that their build finds these values. */
function BuildHelp({
  builds,
  types,
  automatic,
  asked,
}: {
  builds: 'dockerfile' | 'compose' | 'static'
  types: VariableType[]
  automatic: string[]
  asked?: string[]
}) {
  const site = builds === 'static'
  if (!types.length && (site || !automatic.length)) return null
  const found = automatic.filter((key) => asked?.includes(key))
  const code = 'rounded-sm bg-muted px-1 py-0.5 font-mono text-xs break-words'
  return (
    <div className="flex max-w-[72ch] flex-col gap-2 text-[13px] text-muted-foreground">
      {!site && !!automatic.length && (
        <p>
          <strong className="font-medium text-foreground">Automatic:</strong>{' '}
          your app gets it while it runs, and the build gets it too if your
          Dockerfile has a line such as <code className={code}>ARG NAME</code>{' '}
          for it.{' '}
          {found.length
            ? `Found for ${found.join(', ')}. Values the build gets can end up in the image, so choose Running to keep one out.`
            : asked
              ? 'Your Dockerfile asks for none of these.'
              : 'Kloud looks for that with every deployment.'}
        </p>
      )}
      {types.some((type) => type === 'build' || type === 'both') && (
        <p>
          <strong className="font-medium text-foreground">Build:</strong>{' '}
          {builds === 'static' ? (
            'your build command can read these.'
          ) : (
            <>
              your Dockerfile needs a line such as{' '}
              <code className={code}>ARG NAME</code> after FROM for each of
              these.
              {builds === 'compose' &&
                ' Every service that is built gets them, and your Compose file can use them as ${NAME} under build.'}
            </>
          )}{' '}
          They can end up in the image, or in the browser if the name starts
          with NEXT_PUBLIC_ or VITE_, so use Build secret for passwords.
        </p>
      )}
      {types.some((type) => type === 'secret' || type === 'secret-both') && (
        <p>
          <strong className="font-medium text-foreground">Build secret:</strong>{' '}
          {builds === 'static' ? (
            <>
              only one named npmrc is used here, to sign in to private npm
              packages.
            </>
          ) : (
            <>
              stays out of the image. A step that needs it starts with{' '}
              <code className={code}>RUN --mount=type=secret,id=NAME</code> and
              finds it in <code className={code}>/run/secrets/NAME</code>.
            </>
          )}
        </p>
      )}
      <p>
        A changed build value needs a new deployment. A restart is not enough.
      </p>
    </div>
  )
}

import { useConfirmation } from './components/ui/confirmation-dialog'
import {
  FieldDescription,
  FieldGroup,
  Field,
  FieldLabel,
} from '@/components/ui/field'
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
import { ToggleGroup, ToggleGroupItem } from './components/ui/toggle-group'
import { Button, Input, savedMask, Textarea } from './components/ui/controls'
import { SearchSelect } from './components/ui/search-select'
import { Switch } from './components/ui/switch'

export type VariableTypes = Record<string, VariableType>
const typeNames: Record<AnyVariableType, string> = {
  auto: 'Automatic',
  runtime: 'Runtime',
  build: 'Build',
  both: 'Build and runtime',
  secret: 'Build secret',
  'secret-both': 'Build secret and runtime',
}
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

export function EnvironmentEditor({
  value,
  types,
  builds,
  asked,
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
  onChange: (value: Record<string, string>, types: VariableTypes) => void
  revealUrl?: string
  onReveal?: (original: Record<string, string>) => void
  /** New, locally entered values do not require revealing saved secrets. */
  allowPlaintext?: boolean
}) {
  const { confirm, confirmationDialog } = useConfirmation()
  const [mode, setMode] = useState<'normal' | 'developer'>('normal')
  const [rows, setRows] = useState(() => toRows(value, types))
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [revealed, setRevealed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [comments, setComments] = useState(savedComments)
  const commented = !!builds && comments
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
    setMode('developer')
  }
  useEffect(() => {
    if (mode === 'normal')
      setRows((previous) => [
        ...toRows(value, types),
        ...previous.filter(([key]) => !key),
      ])
  }, [value, types])
  function update(next: Row[]) {
    setRows(next)
    const names = next.map(([key]) => key).filter(Boolean)
    if (new Set(names).size !== names.length) {
      setError('Variable names must be unique.')
      return
    }
    if (names.some((key) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))) {
      setError(
        'Use letters, digits, and underscores; start with a letter or underscore.',
      )
      return
    }
    setError('')
    onChange(
      Object.fromEntries(
        next.filter(([key]) => key).map(([key, v]) => [key, v]),
      ),
      toTypes(next.map(([key, , type]) => [key, type])),
    )
  }
  async function savedValue(key: string) {
    const { text } = await api<{ text: string }>(revealUrl!)
    const values = parseEnvironment(text)
    if (!Object.hasOwn(values, key))
      throw new Error('No value is saved under this name yet.')
    return values[key]!
  }
  async function developer() {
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
        const result = await api<{ text: string }>(revealUrl)
        const original = parseEnvironment(result.text)
        // Preserve unsaved additions, deletions and edits in normal mode.
        const next = Object.fromEntries(
          Object.entries(value).map(([key, v]) => [
            key,
            v === '********' && Object.hasOwn(original, key)
              ? original[key]!
              : v,
          ]),
        )
        onChange(next, types ?? {})
        onReveal?.(original)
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
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {confirmationDialog}
      <ToggleGroup
        type="single"
        value={mode}
        spacing={2}
        aria-label="Environment editor mode"
        onValueChange={(value) => {
          if (!value || value === mode) return
          if (value === 'developer') {
            void developer()
            return
          }
          try {
            const [next, nextTypes] = read(text)
            onChange(next, nextTypes)
            setRows(toRows(next, nextTypes))
            setError('')
            setMode('normal')
          } catch (e) {
            setError(e instanceof Error ? e.message : 'Invalid document')
          }
        }}
      >
        <ToggleGroupItem value="normal" disabled={busy}>
          Normal
        </ToggleGroupItem>
        <ToggleGroupItem
          value="developer"
          disabled={busy || (!allowPlaintext && !revealUrl)}
        >
          Developer .env
        </ToggleGroupItem>
      </ToggleGroup>
      {!allowPlaintext && !revealUrl && (
        <p className="text-xs text-muted-foreground">
          Full developer mode requires a saved draft and the separate Reveal
          service secrets permission. Masked editing remains available.
        </p>
      )}
      <ErrorMessage message={error} />
      {mode === 'developer' ? (
        <>
          {builds && (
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
                    ? 'A comment such as "# kloud: build, runtime" above a variable sets its type, also in another app you paste it into. You can use automatic, runtime, build or build secret, and add runtime to the last two.'
                    : 'Comments are ignored. Variables keep the type they have, and new ones are automatic.'}
                </FieldDescription>
              </div>
            </Field>
          )}
          <Field>
            <FieldLabel>Complete .env document</FieldLabel>
            <Textarea
              placeholder="Paste your existing .env here"
              validationMessage={error}
              rows={16}
              value={text}
              spellCheck={false}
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
            <span className="text-xs text-muted-foreground">
              {allowPlaintext
                ? 'Paste your complete .env to import its variables. '
                : 'Omitted keys are deleted after review. '}
              Dollar signs are literal. Double quotes support escaped newlines,
              tabs, quotes and backslashes; quoted values may span lines.
            </span>
          </Field>
        </>
      ) : (
        <>
          {rows.map(([key, v, type], index) => (
            <FieldGroup
              key={index}
              className={
                builds
                  ? 'grid min-w-0 gap-3 max-lg:border-b max-lg:border-border max-lg:pb-4 sm:grid-cols-2 sm:items-end lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_16rem_auto]'
                  : 'grid min-w-0 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end'
              }
            >
              <Field className="min-w-0 flex-1">
                <FieldLabel>Variable name</FieldLabel>
                <Input
                  required
                  pattern="[A-Za-z_][A-Za-z0-9_]*"
                  validationMessage={error}
                  value={key}
                  onChange={(e) =>
                    update(
                      rows.map((row, i) =>
                        i === index ? [e.target.value, row[1], row[2]] : row,
                      ),
                    )
                  }
                />
              </Field>
              <Field className="min-w-0 flex-1">
                <FieldLabel>Value</FieldLabel>
                <Input
                  type="password"
                  autoComplete="new-password"
                  value={v}
                  saved={
                    revealUrl && v === savedMask
                      ? () => savedValue(key)
                      : undefined
                  }
                  onChange={(e) =>
                    update(
                      rows.map((row, i) =>
                        i === index ? [row[0], e.target.value, row[2]] : row,
                      ),
                    )
                  }
                />
              </Field>
              {builds && (
                <Field className="min-w-0">
                  <FieldLabel>Used for</FieldLabel>
                  <SearchSelect
                    value={
                      builds === 'static' && type === 'auto' ? 'runtime' : type
                    }
                    onChange={(e) =>
                      update(
                        rows.map((row, i) =>
                          i === index
                            ? [
                                row[0],
                                row[1],
                                e.target.value as AnyVariableType,
                              ]
                            : row,
                        ),
                      )
                    }
                  >
                    {Object.entries(typeNames)
                      // Kloud's own Dockerfile for a site asks for nothing.
                      .filter(([id]) => builds !== 'static' || id !== 'auto')
                      .map(([id, name]) => (
                        <option key={id} value={id}>
                          {id === 'auto' && asked && key
                            ? `${name}: ${asked.includes(key) ? 'build and runtime' : 'runtime'}`
                            : name}
                        </option>
                      ))}
                  </SearchSelect>
                </Field>
              )}
              <Button
                type="button"
                className="justify-self-start"
                onClick={() => update(rows.filter((_, i) => i !== index))}
              >
                Remove
              </Button>
            </FieldGroup>
          ))}
          <Button
            type="button"
            className="self-start"
            onClick={() => setRows([...rows, ['', '', 'auto']])}
          >
            Add variable
          </Button>
        </>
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
            ? `Found for ${found.join(', ')}. Values the build gets can end up in the image, so choose Runtime to keep one out.`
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

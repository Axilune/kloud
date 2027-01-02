import { useEffect, useRef, type FormEvent, type ReactNode } from 'react'
import { ErrorMessage } from '../components'
import { CopyButton } from '../components/copy-button'
import { Button, Checkbox, Input, Textarea } from '../components/ui/controls'
import {
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '../components/ui/field'
import { SearchSelect } from '../components/ui/search-select'
import { keyProblems, readPrivateKey } from '../private-key'
import { projectName, type FieldText, type ProjectChoice } from './types'

/** One step in the window. The buttons stay in view while the rest scrolls. */
export function Step({
  title,
  description,
  error,
  buttons,
  onSubmit,
  children,
}: {
  title: string
  description?: ReactNode
  error?: string
  buttons: ReactNode
  onSubmit?: () => void
  children?: ReactNode
}) {
  const top = useRef<HTMLFormElement>(null)
  const problem = useRef<HTMLDivElement>(null)
  useEffect(() => top.current?.focus({ preventScroll: true }), [])
  useEffect(() => {
    if (error) problem.current?.scrollIntoView({ block: 'nearest' })
  }, [error])
  return (
    <form
      ref={top}
      tabIndex={-1}
      noValidate
      autoComplete="off"
      className="flex min-h-0 flex-col outline-none"
      onSubmit={(event: FormEvent) => {
        event.preventDefault()
        event.stopPropagation()
        onSubmit?.()
      }}
    >
      <div className="flex flex-col gap-2 px-6 pt-6 pr-14 pb-4">
        <DialogTitle className="leading-snug break-words">{title}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
      </div>
      {(children || error) && (
        <div className="flex min-h-0 flex-col gap-5 overflow-y-auto px-6 py-1 pb-5">
          {children}
          <div ref={problem} className="empty:hidden">
            {error && <ErrorMessage message={error} />}
          </div>
        </div>
      )}
      <DialogFooter className="flex-row flex-wrap justify-end border-t border-border px-6 py-4">
        {buttons}
      </DialogFooter>
    </form>
  )
}

export function TextField({
  text,
  value,
  error = '',
  onChange,
  saved,
  children,
}: {
  text: FieldText
  value: string
  /** Fetches the saved secret. */
  saved?: () => Promise<string>
  error?: string
  onChange: (value: string) => void
  children?: ReactNode
}) {
  const shared = {
    value,
    validationMessage: error,
    placeholder: text.placeholder,
    spellCheck: false,
  }
  return (
    <Field>
      <FieldLabel>{text.label}</FieldLabel>
      {text.options ? (
        <SearchSelect
          value={value}
          onChange={(event) => onChange(event.target.value)}
        >
          {text.options.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </SearchSelect>
      ) : text.area ? (
        <Textarea
          {...shared}
          rows={6}
          autoComplete="off"
          className="min-h-36 font-mono text-xs md:text-xs"
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <Input
          {...shared}
          type={text.secret ? 'password' : 'text'}
          saved={saved}
          autoComplete={text.secret ? 'new-password' : 'off'}
          autoCapitalize="off"
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {children}
      {text.help && !error && !children && (
        <FieldDescription className="text-[13px]">{text.help}</FieldDescription>
      )}
    </Field>
  )
}

/** What a pasted private key is, or what is wrong with it. */
export function KeyReport({
  value,
  onCreate,
}: {
  value: string
  /** Offered where a key that cannot be used could be a new one instead. */
  onCreate?: () => void
}) {
  const read = readPrivateKey(value)
  if (!read) return null
  if ('problem' in read) {
    const [title, help] = keyProblems[read.problem]
    return (
      <div role="alert" className="flex flex-col gap-1 text-[13px]">
        <p className="font-semibold text-status-danger">{title}</p>
        <p className="text-muted-foreground">{help}</p>
        {onCreate && ['pass', 'ppk', 'type'].includes(read.problem) && (
          <Button
            variant="link"
            className="self-start"
            type="button"
            onClick={onCreate}
          >
            Create a new key instead
          </Button>
        )}
      </div>
    )
  }
  return <PublicKeyCard publicKey={read.key.full} {...read.key} />
}

export function PublicKeyCard({
  publicKey,
  fingerprint,
  comment,
}: {
  publicKey: string
  fingerprint?: string
  comment?: string
}) {
  const [type, body = ''] = publicKey.split(' ')
  return (
    <div className="flex flex-col gap-2.5 rounded-md border border-border bg-card p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[13px] font-semibold">Public key</span>
        <CopyButton
          size="sm"
          variant="secondary"
          text={publicKey}
          label="Copy public key"
        >
          Copy public key
        </CopyButton>
      </div>
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-[13px]">
        <dt className="text-dim">Key</dt>
        <dd className="m-0 font-mono text-xs leading-5 break-all">
          {type} {body.slice(0, 12)}…{body.slice(-16)}
        </dd>
        {comment && (
          <>
            <dt className="text-dim">Comment</dt>
            <dd className="m-0 break-all">{comment}</dd>
          </>
        )}
        {fingerprint && (
          <>
            <dt className="text-dim">Fingerprint</dt>
            <dd className="m-0 font-mono text-xs leading-5 break-all">
              {fingerprint}
            </dd>
          </>
        )}
      </dl>
    </div>
  )
}

export type WhoValue = { who: 'me' | 'projects' | 'all'; projects: string[] }
export function WhoFields({
  value,
  projects,
  domains = false,
  canShareAll,
  error = '',
  onChange,
}: {
  value: WhoValue
  projects: ProjectChoice[]
  domains?: boolean
  canShareAll: boolean
  error?: string
  onChange: (value: WhoValue) => void
}) {
  const help = {
    me: 'Nobody else can use it, even in projects you share.',
    projects: domains
      ? 'People who manage these projects can point the domains at their apps. They never see the token.'
      : 'Anyone who can deploy in these projects can use it. They never see the token or key.',
    all: domains
      ? 'People who manage a project can point the domains at their apps. Friends in their own space cannot.'
      : 'Anyone who can deploy in one of your projects can use it. Friends in their own space cannot.',
  }[value.who]
  return (
    <>
      <Field>
        <FieldLabel>Who can use it</FieldLabel>
        <SearchSelect
          value={value.who}
          onChange={(event) =>
            onChange({ ...value, who: event.target.value as WhoValue['who'] })
          }
        >
          {!domains && <option value="me">Only me</option>}
          <option value="projects">Chosen projects</option>
          {canShareAll && (
            <option value="all">All projects, also new ones</option>
          )}
        </SearchSelect>
        <FieldDescription className="text-[13px]">{help}</FieldDescription>
      </Field>
      {value.who === 'projects' && (
        <CheckList
          label="Projects"
          error={error}
          empty="There are no projects yet."
          items={projects.map((item) => ({
            id: item.slug,
            label: projectName(item),
            detail: item.standalone ? 'A single app' : undefined,
          }))}
          value={value.projects}
          onChange={(next) => onChange({ ...value, projects: next })}
        />
      )}
    </>
  )
}

export function CheckList({
  label,
  items,
  value,
  error,
  empty,
  onChange,
}: {
  label: string
  items: { id: string; label: string; detail?: string }[]
  value: string[]
  error?: string
  empty: string
  onChange: (value: string[]) => void
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-2">
      <div className="max-h-60 divide-y divide-border overflow-y-auto rounded-md border border-border">
        {items.map((item) => (
          <Field
            key={item.id}
            orientation="horizontal"
            className="px-3 py-2.5 pointer-coarse:min-h-11"
          >
            <Checkbox
              checked={value.includes(item.id)}
              aria-invalid={error ? true : undefined}
              onCheckedChange={(checked) =>
                onChange(
                  checked === true
                    ? [...value, item.id]
                    : value.filter((id) => id !== item.id),
                )
              }
            />
            <FieldLabel className="min-w-0 break-words">
              {item.label}
              {item.detail && (
                <span className="font-normal text-dim">{item.detail}</span>
              )}
            </FieldLabel>
          </Field>
        ))}
        {!items.length && (
          <p className="px-3 py-2.5 text-[13px] text-muted-foreground">
            {empty}
          </p>
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

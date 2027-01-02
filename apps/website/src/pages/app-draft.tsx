import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { environmentChanges } from '@kloud/protocol/environment'
import {
  buildVariables,
  platformConfigSchema,
  type PlatformConfig,
  type VariableType,
} from '@kloud/protocol/platform'
import { api } from '../api'
import { ErrorMessage } from '../components'
import type { useConfirmation } from '../components/ui/confirmation-dialog'
import { Button } from '../components/ui/controls'
import { FieldSet } from '../components/ui/field'
import { Form } from '../components/ui/form'
import { describeChanges, draftChanges } from '../draft-changes'
import { UnsavedBar } from '../page'
import { newConfig } from '../service-configuration'
import { useAction } from '../use-action'
import { cn } from '@/lib/utils'

export interface VariableRestart {
  /** Whether the saved variables only need a restart. */
  possible: boolean
  /** Variables that the running version was built with. */
  used: string[]
  /** Names that the build asks for. Null if that is not known. */
  fixed: string[] | null
}
/** One that the app gets from its project. */
export interface SharedName {
  name: string
  /** Null is automatic. */
  type: VariableType | null
}
/** Those of the project that the build uses, unless the app sets its own. */
const sharedBuild = (
  config: PlatformConfig,
  shared: SharedName[],
  fixed: string[] | null,
) => {
  const reach = shared.filter(
    ({ name }) => !Object.hasOwn(config.runtime.environment, name),
  )
  return buildVariables(
    {
      source: config.source,
      runtime: {
        ...config.runtime,
        environment: Object.fromEntries(reach.map(({ name }) => [name, ''])),
      },
      variable_types: Object.fromEntries(
        reach.flatMap(({ name, type }) => (type ? [[name, type]] : [])),
      ),
    },
    fixed,
  )
}
const form = 'app-draft'

/**
 * The saved settings, and what the person changed in them since. The same draft
 * is behind every tab with settings, so they are saved together.
 */
export function useDraft({
  base,
  revisions,
  can,
  restart,
  shared = [],
  confirm,
  onSaved,
}: {
  base: string
  /** Of the newest first, once they are known. */
  revisions?: { id: string }[]
  can: boolean
  /** For variables, which can be used without a new build. */
  restart?: VariableRestart | null
  /** What the project shares with this app. */
  shared?: SharedName[]
  confirm: ReturnType<typeof useConfirmation>['confirm']
  onSaved: () => void
}) {
  const latest = revisions?.[0]?.id
  const [config, setValue] = useState<PlatformConfig>(),
    [saved, setSaved] = useState<PlatformConfig>(),
    [loaded, setLoaded] = useState<string>(),
    [original, setOriginal] = useState<Record<string, string>>({}),
    [plaintext, setPlaintext] = useState(false),
    [version, setVersion] = useState(0),
    [message, setMessage] = useState(''),
    [loadError, setLoadError] = useState('')
  const { busy, error, setError, run } = useAction(onSaved)
  const start = (value: PlatformConfig) => {
    setValue(value)
    setSaved(value)
    setOriginal(value.runtime.environment)
    setPlaintext(false)
    // Fields that keep what was typed start again.
    setVersion((n) => n + 1)
  }
  useEffect(() => {
    if (!can || !revisions || loaded === (latest ?? 'new')) return
    if (!latest) {
      start(newConfig())
      setLoaded('new')
      return
    }
    let cancelled = false
    void api<PlatformConfig>(`${base}/configuration/${latest}`)
      .then((value) => {
        if (cancelled) return
        start(value)
        setLoaded(latest)
      })
      .catch((e) => !cancelled && setLoadError(e.message))
    return () => {
      cancelled = true
    }
  }, [can, base, latest, !!revisions, loaded])

  const changes = draftChanges(saved, config, original)
  // Names in the draft that a build uses, when nothing else was changed.
  const built =
    restart &&
    config &&
    changes.length &&
    changes.every((item) => item.variable)
      ? [
          ...new Set([
            ...restart.used,
            ...buildVariables(config, restart.fixed),
            ...sharedBuild(config, shared, restart.fixed),
          ]),
        ]
      : undefined

  async function submit(event: FormEvent<HTMLFormElement>) {
    // A dialog inside this form bubbles its own submit to here.
    if (event.target !== event.currentTarget) return
    event.preventDefault()
    if (!changes.length || !config) return
    const submitter = (event.nativeEvent as SubmitEvent)
      .submitter as HTMLButtonElement | null
    const way = submitter?.value || 'save'
    const restarts = way === 'restart'
    setMessage('')
    const parsed = platformConfigSchema.safeParse(config)
    const done = await run(way, async () => {
      if (!parsed.success)
        throw new Error(
          parsed.error.issues
            .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
            .join('; '),
        )
      const { removed } = environmentChanges(
        original,
        parsed.data.runtime.environment,
      )
      if (
        removed.length &&
        !(await confirm({
          title: 'Remove these variables?',
          description: `${removed.join(', ')} will be gone from the next deployment on.`,
          actionLabel: 'Remove and save',
          variant: 'destructive',
        }))
      )
        throw new Error('Nothing was saved.')
      const { id } = await api<{ id: string }>(`${base}/configuration`, 'PUT', {
        config: parsed.data,
        previous: latest,
        confirmed_removals: removed,
        plaintext_environment: plaintext,
      })
      // Saved from here on, also if the deployment cannot start.
      setSaved(config)
      setOriginal(config.runtime.environment)
      if (way !== 'save')
        try {
          await api(`${base}/deploy`, 'POST', {
            revision: id,
            request_key: crypto.randomUUID(),
            ...(restarts && { restart: true }),
          })
        } catch (e) {
          onSaved()
          throw new Error(
            `The changes were saved, but not deployed: ${(e as Error).message}`,
          )
        }
    })
    if (done)
      setMessage(
        restarts
          ? 'The app restarts with the new variables.'
          : way === 'deploy'
            ? 'The new version is being deployed.'
            : 'It is used from the next deployment on.',
      )
  }
  return {
    config,
    saved,
    original,
    version,
    error: loadError,
    changes,
    built,
    /** Only known if a restart can be enough for some variables. */
    buildKnown: !!restart?.fixed,
    busy,
    problem: error,
    message,
    submit,
    clear: () => {
      setMessage('')
      setError('')
    },
    discard: () => {
      if (saved) start(saved)
      setError('')
    },
    setConfig: (value: PlatformConfig) => {
      setValue(value)
      setMessage('')
    },
    reveal: (values: Record<string, string>) => {
      setOriginal(values)
      setPlaintext(true)
    },
  }
}
export type Draft = ReturnType<typeof useDraft>

/** What is in here is saved with the buttons of the `DraftBar`. */
export function DraftForm({
  draft,
  children,
}: {
  draft: Draft
  children: ReactNode
}) {
  return (
    <Form
      id={form}
      onSubmit={(event) => void draft.submit(event)}
      onReset={(event) => {
        if (event.target === event.currentTarget) draft.discard()
      }}
    >
      <FieldSet
        key={draft.version}
        disabled={!!draft.busy}
        className="flex min-w-0 flex-col gap-[30px]"
      >
        {children}
      </FieldSet>
    </Form>
  )
}

const marks = { added: 'Added', changed: 'Changed', removed: 'Removed' }
/** Saving keeps the running version, so deploying is offered beside it. */
export function DraftBar({ draft }: { draft: Draft }) {
  const [reviewing, setReviewing] = useState(false)
  const { changes, built, busy, message, problem } = draft
  const count = changes.length
  useEffect(() => {
    if (!count) setReviewing(false)
  }, [count])
  if (!count && (message || problem))
    return (
      <UnsavedBar
        label="Saved changes"
        title="Saved"
        detail={problem || message}
      >
        <Button onClick={draft.clear}>Close</Button>
      </UnsavedBar>
    )
  if (!count) return null
  return (
    <UnsavedBar
      title={`${count} ${count === 1 ? 'change' : 'changes'} not saved`}
      detail={
        <>
          {describeChanges(changes)}. Saving does not touch the running app.
          {!!built?.length && draft.buildKnown && (
            <>
              {' '}
              {built.join(', ')} {built.length === 1 ? 'is' : 'are'} used while
              building, so changes need a deployment.
            </>
          )}
        </>
      }
      changes={
        (reviewing || problem) && (
          <>
            <ErrorMessage message={problem} />
            {reviewing && (
              <ul
                aria-label="What changed"
                className="m-0 flex max-h-[40vh] list-none flex-col gap-1.5 overflow-y-auto p-0 text-[13px]"
              >
                {changes.map((change) => (
                  <li
                    key={`${change.name} ${change.variable}`}
                    className="flex flex-wrap gap-x-3"
                  >
                    <span
                      className={cn(
                        'w-[68px] shrink-0',
                        change.kind === 'added'
                          ? 'text-status-success'
                          : change.kind === 'removed'
                            ? 'text-status-danger'
                            : 'text-primary',
                      )}
                    >
                      {marks[change.kind]}
                    </span>
                    <span
                      className={cn(
                        'min-w-0 break-all',
                        change.variable && 'font-mono text-[12.5px]',
                      )}
                    >
                      {change.name}
                    </span>
                    {change.detail && (
                      <span className="text-muted-foreground">
                        {change.detail}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </>
        )
      }
    >
      <Button
        variant="ghost"
        aria-expanded={reviewing}
        onClick={() => setReviewing(!reviewing)}
      >
        {reviewing ? 'Hide details' : 'Review'}
      </Button>
      <Button type="reset" form={form} variant="ghost" disabled={!!busy}>
        Discard
      </Button>
      <Button form={form} value="save" disabled={!!busy}>
        {busy === 'save' ? 'Saving…' : 'Save for later'}
      </Button>
      {built && !built.length && (
        <Button form={form} value="restart" disabled={!!busy}>
          {busy === 'restart' ? 'Saving…' : 'Save and restart'}
        </Button>
      )}
      <Button form={form} value="deploy" variant="primary" disabled={!!busy}>
        {busy === 'deploy' ? 'Saving…' : 'Save and deploy'}
      </Button>
    </UnsavedBar>
  )
}

import { Link } from '@tanstack/react-router'
import { GitCommitHorizontal } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { useLive } from '../components'
import { CommitMenu } from '../components/commit-menu'
import { SearchField } from '../components/search-field'
import { runState, StateMark } from '../components/state-mark'
import { Card, TableCard } from '../components/ui/card'
import { Button, Input } from '../components/ui/controls'
import { DialogFooter } from '../components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '../components/ui/field'
import { Form } from '../components/ui/form'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table'
import { ToggleGroup, ToggleGroupItem } from '../components/ui/toggle-group'
import { DeploySteps, shownSteps, type RunStep } from '../deploy-progress'
import { startedBy, type Deployment } from '../deployments'
import { hookState, useHook } from '../git-webhook'
import { Nothing, Section } from '../page'
import { ago, duration } from '../workspace'
import { Modal } from './database-backups'

export interface Run {
  id: string
  revision: string
  status: string
  commit: string | null
  commit_url?: string | null
  created: string
  started: string | null
  finished: string | null
  log: string
  artifacts: Record<string, string> | null
  steps: RunStep[]
  reason: string | null
  cancellable: boolean
  cancelling: boolean
}
/** What the history of all apps knows about these deployments, by their id. */
export type RunNotes = Map<string, Deployment>

export const working = (run: Run) => ['queued', 'running'].includes(run.status)

/** The commit messages, and who started what. */
export function useRunNotes(project: string, slug: string | null) {
  const { data } = useLive<{ deployments: Deployment[] }>(
    slug &&
      `/deployments?${new URLSearchParams({ project, service: slug, limit: '60' })}`,
  )
  return useMemo<RunNotes>(
    () => new Map(data?.deployments.map((item) => [item.id, item])),
    [data],
  )
}
const byWhom = (note?: Deployment) => {
  if (!note) return ''
  const who = startedBy(note)
  return who === 'A push' ? 'from a push' : `by ${who}`
}
/** The message of the commit, or else how the deployment began. */
export function runTitle(note?: Deployment) {
  if (!note) return 'Deployment'
  if (note.message) return note.message
  const who = startedBy(note)
  return who === 'A push' ? 'A push' : `Deployed by ${who}`
}
/** The commit, and who or what started it. */
export function RunOrigin({
  run,
  note,
  children,
}: {
  run: Run
  note?: Deployment
  children?: ReactNode
}) {
  return (
    <>
      {run.commit ? (
        <CommitMenu commit={run.commit} url={run.commit_url} />
      ) : (
        <span className="font-mono text-[12.5px]">
          {run.revision.slice(0, 7)}
        </span>
      )}{' '}
      {note?.message && byWhom(note)}
      {children}
    </>
  )
}

/** One deployment with its log, which has its own page. */
export function RunLink({ id, ...props }: { id: string; children: string }) {
  return (
    <Link
      {...props}
      to="/deployments/$deploymentId"
      params={{ deploymentId: id }}
    />
  )
}
export function DeployCard({
  run,
  note,
  replaces,
  busy,
  onCancel,
}: {
  run: Run
  note?: Deployment
  replaces: boolean
  busy: boolean
  onCancel?: () => void
}) {
  const active = shownSteps(run.steps).find((step) => step.state === 'active')
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 aria-live="polite">
            {run.cancelling ? 'Cancelling' : (active?.title ?? 'Deploying')}
          </h2>
          <p className="mt-1 text-[13px] text-muted-foreground">
            {run.commit && (
              <CommitMenu
                commit={run.commit}
                url={run.commit_url}
                className="mr-1 text-foreground"
              />
            )}
            {note?.message && <span>{note.message}. </span>}
            {run.cancelling
              ? 'The server stops it and cleans up.'
              : replaces &&
                'The current version is replaced once the new one is ready.'}
          </p>
        </div>
        <div className="flex gap-2">
          <Button asChild size="sm">
            <RunLink id={run.id}>Watch log</RunLink>
          </Button>
          {onCancel && (
            <Button
              size="sm"
              variant="destructive"
              disabled={busy}
              onClick={onCancel}
            >
              Cancel
            </Button>
          )}
        </div>
      </div>
      <DeploySteps steps={run.steps} />
    </Card>
  )
}

/** How it ended. One that was replaced later worked just as well. */
function resultOf(run: Run, live?: string) {
  if (run.cancelling)
    return { state: 'deploying' as const, label: 'Cancelling' }
  if (run.status === 'succeeded' && run.id !== live)
    return { state: 'done' as const, label: 'Worked' }
  if (
    run.status === 'failed' &&
    run.steps?.some((step) => step.name === 'build' && step.state === 'failed')
  )
    return { state: 'failed' as const, label: 'Build failed' }
  return runState(run.status)
}
const midnight = (daysAgo: number) => {
  const day = new Date()
  day.setHours(0, 0, 0, 0)
  day.setDate(day.getDate() - daysAgo)
  return day.getTime()
}
/** The time of today and yesterday, and only the day of anything older. */
const when = (value: string) =>
  Date.parse(value) >= midnight(1)
    ? new Date(value).toLocaleTimeString(undefined, {
        hour: '2-digit',
        minute: '2-digit',
      })
    : new Date(value).toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'short',
      })
export function RunTable({
  runs,
  notes,
  live,
  busy,
  brief,
  onRollBack,
}: {
  runs: Run[]
  notes: RunNotes
  live?: string
  busy: boolean
  /** For a page where this is not the main thing. */
  brief?: boolean
  onRollBack?: (run: Run) => void
}) {
  return (
    <TableCard>
      <Table className="sm:table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead className="sm:w-[42%]">What changed</TableHead>
            <TableHead className="sm:w-[17%]">Result</TableHead>
            <TableHead className="w-[16%] max-sm:hidden">When</TableHead>
            {!brief && (
              <TableHead className="w-[11%] max-sm:hidden">Took</TableHead>
            )}
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {runs.map((run) => {
            const result = resultOf(run, live)
            const note = notes.get(run.id)
            const back =
              run.status === 'succeeded' && run.id !== live && run.artifacts
            return (
              <TableRow key={run.id}>
                <TableCell className="whitespace-normal">
                  <div className="line-clamp-2 font-semibold break-words">
                    {runTitle(note)}
                  </div>
                  <div className="text-[12.5px] text-muted-foreground">
                    <RunOrigin run={run} note={note}>
                      <span className="sm:hidden">, {ago(run.created)}</span>
                    </RunOrigin>
                  </div>
                </TableCell>
                <TableCell className="whitespace-normal">
                  <StateMark state={result.state} label={result.label} />
                </TableCell>
                <TableCell className="text-[13px] text-muted-foreground max-sm:hidden">
                  <time
                    dateTime={run.created}
                    title={new Date(run.created).toLocaleString()}
                  >
                    {brief ? ago(run.created) : when(run.created)}
                  </time>
                </TableCell>
                {!brief && (
                  <TableCell className="text-[13px] whitespace-normal text-muted-foreground max-sm:hidden">
                    {working(run)
                      ? run.started
                        ? `${duration(run.started, Date.now())} so far`
                        : ''
                      : duration(run.started, run.finished)}
                  </TableCell>
                )}
                <TableCell className="whitespace-normal">
                  {run.status === 'skipped' ? (
                    <span
                      title={run.reason ?? undefined}
                      className="block text-right text-[13px] text-muted-foreground max-sm:hidden"
                    >
                      Nothing changed in its folders
                    </span>
                  ) : (
                    <div className="flex flex-wrap justify-end gap-1">
                      {back && onRollBack && (
                        <Button
                          size="sm"
                          variant={brief ? 'ghost' : 'secondary'}
                          disabled={busy}
                          onClick={() => onRollBack(run)}
                        >
                          Go back to it
                        </Button>
                      )}
                      {!(brief && back && onRollBack) && (
                        <Button
                          asChild
                          size="sm"
                          variant={
                            brief || (back && onRollBack)
                              ? 'ghost'
                              : 'secondary'
                          }
                        >
                          <RunLink id={run.id}>
                            {working(run) ? 'Watch' : 'Log'}
                          </RunLink>
                        </Button>
                      )}
                    </div>
                  )}
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </TableCard>
  )
}

const filters = {
  all: () => true,
  worked: (run: Run) => run.status === 'succeeded',
  failed: (run: Run) => ['failed', 'cancelled'].includes(run.status),
  skipped: (run: Run) => run.status === 'skipped',
}
/** Everything that was deployed, with the newest first. */
export function RunHistory({
  project,
  slug,
  runs,
  notes,
  live,
  busy,
  pushes,
  onRollBack,
  onDeployCommit,
}: {
  project: string
  slug: string
  runs: Run[]
  notes: RunNotes
  live?: string
  busy: boolean
  /** Of an app that can deploy pushes by itself. */
  pushes?: { branch: string; paths?: string[] }
  onRollBack?: (run: Run) => void
  /** Resolves to whether the deployment was accepted. */
  onDeployCommit?: (commit: string) => Promise<boolean>
}) {
  const [find, setFind] = useState(''),
    [filter, setFilter] = useState<keyof typeof filters>('all'),
    [choosing, setChoosing] = useState(false)
  const wanted = find.trim().toLowerCase()
  const shown = runs.filter((run) => {
    const note = notes.get(run.id)
    return (
      filters[filter](run) &&
      [run.commit, run.revision, runTitle(note), byWhom(note)].some((item) =>
        item?.toLowerCase().includes(wanted),
      )
    )
  })
  const [today, yesterday] = [midnight(0), midnight(1)]
  const at = (run: Run) => Date.parse(run.created)
  const days = [
    { title: 'Today', runs: shown.filter((run) => at(run) >= today) },
    {
      title: 'Yesterday',
      runs: shown.filter((run) => at(run) < today && at(run) >= yesterday),
    },
    { title: 'Earlier', runs: shown.filter((run) => at(run) < yesterday) },
  ].filter((day) => day.runs.length)
  const skipped = runs.filter(
    (run) => filters.skipped(run) && at(run) > Date.now() - 7 * 86400000,
  ).length
  return (
    <>
      {pushes && (
        <NextPush project={project} slug={slug} skipped={skipped} {...pushes} />
      )}
      <div className="flex flex-wrap items-center gap-2.5">
        <SearchField
          label="Find a commit or person"
          value={find}
          onChange={(event) => setFind(event.target.value)}
        />
        <ToggleGroup
          type="single"
          aria-label="Which deployments to show"
          value={filter}
          onValueChange={(value) =>
            value && setFilter(value as keyof typeof filters)
          }
        >
          <ToggleGroupItem value="all">All</ToggleGroupItem>
          <ToggleGroupItem value="worked">Worked</ToggleGroupItem>
          <ToggleGroupItem value="failed">Failed</ToggleGroupItem>
          <ToggleGroupItem value="skipped">Skipped</ToggleGroupItem>
        </ToggleGroup>
        {pushes && onDeployCommit && (
          <Button className="sm:ml-auto" onClick={() => setChoosing(true)}>
            <GitCommitHorizontal aria-hidden="true" />
            Deploy another commit
          </Button>
        )}
      </div>
      {days.map((day) => (
        <Section key={day.title} title={day.title}>
          <RunTable
            runs={day.runs}
            notes={notes}
            live={live}
            busy={busy}
            onRollBack={onRollBack}
          />
        </Section>
      ))}
      {!days.length && <Nothing title="No deployment matches that" />}
      {choosing && pushes && onDeployCommit && (
        <CommitDialog
          branch={pushes.branch}
          busy={busy}
          onClose={() => setChoosing(false)}
          onDeploy={onDeployCommit}
        />
      )}
    </>
  )
}
/** What happens with the next push, and where to change that. */
function NextPush({
  project,
  slug,
  branch,
  paths,
  skipped,
}: {
  project: string
  slug: string
  branch: string
  paths?: string[]
  skipped: number
}) {
  const { data } = useHook(project, slug)
  if (!data) return null
  const { state, detail } = hookState(data)
  const on = state === 'running' || state === 'deploying'
  return (
    <Card className="flex-row flex-wrap items-center gap-x-[18px] gap-y-3 px-[18px] py-3.5">
      <div className="min-w-0 flex-[1_1_300px]">
        <StateMark
          state={on ? 'new' : state}
          label={
            on
              ? `The next push to ${branch} is deployed by itself`
              : state === 'stopped'
                ? 'New pushes are not deployed by themselves'
                : 'Pushes do not arrive'
          }
          className="text-sm font-semibold whitespace-normal text-foreground"
        />
        <p className="mt-[3px] ml-[18px] text-[13px] leading-normal text-muted-foreground">
          {!on
            ? detail
            : paths?.length
              ? `Only when something changed in ${paths.join(', ')}.`
              : 'Whatever changed in it.'}
          {on &&
            !!skipped &&
            ` ${skipped} ${skipped === 1 ? 'push was' : 'pushes were'} skipped in the last 7 days because nothing there changed.`}
        </p>
      </div>
      <Button asChild size="sm">
        <Link to="." search={{ tab: 'settings' }}>
          Change this
        </Link>
      </Button>
    </Card>
  )
}
function CommitDialog({
  branch,
  busy,
  onClose,
  onDeploy,
}: {
  branch: string
  busy: boolean
  onClose: () => void
  onDeploy: (commit: string) => Promise<boolean>
}) {
  const [commit, setCommit] = useState('')
  return (
    <Modal
      title="Deploy another commit"
      description={`It has to be on ${branch}. The settings stay as they are now.`}
      onClose={onClose}
    >
      <Form
        onSubmit={(event) => {
          event.preventDefault()
          void onDeploy(commit).then(onClose)
        }}
      >
        <Field>
          <FieldLabel>Commit</FieldLabel>
          <Input
            required
            autoFocus
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
            pattern="[a-f0-9]{40}"
            title="All 40 characters of the commit id"
            value={commit}
            onChange={(event) => setCommit(event.target.value.trim())}
          />
          <FieldDescription>
            The full id, with 40 characters. Your Git server can copy it.
          </FieldDescription>
        </Field>
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy}>
            Deploy this commit
          </Button>
        </DialogFooter>
      </Form>
    </Modal>
  )
}

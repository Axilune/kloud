import { useRef, useState, type DragEvent } from 'react'
import { File as FileIcon, Folder, Rocket, Trash2, Upload } from 'lucide-react'
import { siteLimits } from '@kloud/protocol'
import {
  platformConfigSchema,
  type PlatformConfig,
} from '@kloud/protocol/platform'
import { api } from './api'
import { bytes, ErrorMessage, usePolling } from './components'
import { useConfirmation } from './components/ui/confirmation-dialog'
import { Button, Input } from './components/ui/controls'
import { Badge } from './components/ui/badge'
import { Card, TableCard } from './components/ui/card'
import { SearchField } from './components/search-field'
import { SettingRow } from './components/setting-row'
import { Columns, Nothing, Section } from './page'
import { cn } from '@/lib/utils'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './components/ui/table'
import { HostField, type Host } from './service-configuration'
import { readDropped, readFolder, readZip, type SiteEntry } from './site-upload'

interface SiteFileRow {
  path: string
  size: number
  updated: string
}
export function SiteFiles({
  project,
  service,
  config,
  previous,
  hosts,
  published,
  onChange,
  onPublished,
}: {
  project: string
  service: string
  config: PlatformConfig
  previous?: string
  hosts: Host[]
  /** When the live site was made. Files that are newer are not in it. */
  published?: string
  onChange: (config: PlatformConfig) => void
  onPublished: () => void
}) {
  const base = `/projects/${project}/services/${service}`
  const { confirm, confirmationDialog } = useConfirmation()
  const [refresh, setRefresh] = useState(0),
    [error, setError] = useState(''),
    [progress, setProgress] = useState('')
  const { data, error: loadError } = usePolling<{ files: SiteFileRow[] }>(
    `${base}/files`,
    refresh,
  )
  const files = useRef<HTMLInputElement>(null),
    folder = useRef<HTMLInputElement>(null)
  const spa = config.source.type === 'static' && config.source.spa
  const [singlePage, setSinglePage] = useState<boolean>()
  const fallback = singlePage ?? spa
  const total = data?.files.reduce((sum, file) => sum + file.size, 0) ?? 0
  async function run(action: () => Promise<void>) {
    setError('')
    try {
      await action()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The request failed')
    } finally {
      setProgress('')
      setRefresh((n) => n + 1)
    }
  }
  const upload = (read: () => Promise<SiteEntry[]>) =>
    run(async () => {
      setProgress('Reading files…')
      const entries = await read()
      if (!entries.length) throw new Error('There are no files to upload.')
      const large = entries.find(
        (entry) => entry.content.size > siteLimits.fileBytes,
      )
      if (large)
        throw new Error(
          `${large.path} is larger than ${bytes(siteLimits.fileBytes)}.`,
        )
      let next = 0,
        done = 0
      const worker = async () => {
        while (next < entries.length) {
          const entry = entries[next++]!
          await api(
            `${base}/files/content?path=${encodeURIComponent(entry.path)}`,
            'PUT',
            entry.content,
          )
          setProgress(`Uploaded ${++done} of ${entries.length} files`)
        }
      }
      await Promise.all(Array.from({ length: 4 }, worker))
    })
  const remove = (paths?: string[], folder?: string) =>
    run(async () => {
      if (
        !(await confirm({
          title: folder
            ? 'Delete this folder?'
            : paths
              ? 'Delete this file?'
              : 'Delete all files?',
          description: `${folder ? `${folder}, with ${paths!.length} ${paths!.length === 1 ? 'file' : 'files'} in it,` : paths ? paths.join(', ') : 'Every uploaded file'} will be removed. The live site changes only when you publish again.`,
          actionLabel: 'Delete',
          variant: 'destructive',
        }))
      )
        return
      await api(
        `${base}/files/delete`,
        'POST',
        paths ? { paths } : { all: true },
      )
    })
  const publish = () =>
    run(async () => {
      if (!config.connector_id) throw new Error('Choose a deployment host.')
      setProgress('Publishing…')
      const release = await api<{ id: string }>(
        `${base}/files/release`,
        'POST',
        {},
      )
      const parsed = platformConfigSchema.safeParse({
        ...config,
        source: { type: 'static', release: release.id, spa: fallback },
      })
      if (!parsed.success)
        throw new Error(
          parsed.error.issues
            .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
            .join('; '),
        )
      const revision = await api<{ id: string }>(
        `${base}/configuration`,
        'PUT',
        { config: parsed.data, previous },
      )
      await api(`${base}/deploy`, 'POST', {
        revision: revision.id,
        request_key: crypto.randomUUID(),
      })
      onPublished()
    })
  const pick = (input: HTMLInputElement) => {
    const chosen = [...(input.files ?? [])]
    input.value = ''
    return chosen
  }
  const busy = !!progress
  const [find, setFind] = useState(''),
    [open, setOpen] = useState<string[]>([]),
    [over, setOver] = useState(false)
  const all = data?.files ?? []
  const isNew = (file: SiteFileRow) =>
    !published || Date.parse(file.updated) > Date.parse(published)
  const changed = all.filter(isNew)
  const wanted = find.trim().toLowerCase()
  const rows = siteRows(all, wanted, open)
  /** One ZIP file is unpacked, and anything else is uploaded as it is. */
  const add = (chosen: File[]) =>
    chosen.length === 1 && /\.zip$/i.test(chosen[0]!.name)
      ? upload(() => readZip(chosen[0]!, siteLimits.totalBytes))
      : upload(async () =>
          chosen.map((file) => ({ path: file.name, content: file })),
        )
  function drop(event: DragEvent) {
    event.preventDefault()
    setOver(false)
    if (busy) return
    // Both have to be read now, the browser empties them after this event.
    const entries = [...event.dataTransfer.items].flatMap(
      (item) => item.webkitGetAsEntry?.() ?? [],
    )
    const plain = [...event.dataTransfer.files]
    if (!entries.some((entry) => entry.isDirectory)) return void add(plain)
    void upload(() => readDropped(entries))
  }
  return (
    <Columns
      side={
        <>
          <Section title="Ready to publish">
            <Card>
              <div>
                <div className="text-[22px] font-semibold">
                  {!published
                    ? `${all.length} ${all.length === 1 ? 'file' : 'files'}`
                    : changed.length
                      ? `${changed.length} ${changed.length === 1 ? 'file' : 'files'} changed`
                      : 'No new files'}
                </div>
                <p className="mt-1 text-[13px] text-muted-foreground">
                  {published && 'Since the site was last published. '}
                  {bytes(total)} in total.
                  {published && ' Files that you deleted are not counted.'}
                </p>
              </div>
              <HostField config={config} hosts={hosts} onChange={onChange} />
              <Button
                type="button"
                variant="primary"
                disabled={busy || !all.length}
                onClick={() => void publish()}
              >
                <Rocket aria-hidden="true" />
                Publish
              </Button>
              <p className="text-[13px] text-muted-foreground">
                The site listens on port 80. Add a domain to reach it.
              </p>
            </Card>
          </Section>
          <Section title="Addresses without a file">
            <Card>
              <SettingRow
                title="Open index.html instead"
                detail="For single-page apps, where the site itself decides what an address shows. Used from the next time you publish."
                checked={fallback}
                disabled={busy}
                onChange={setSinglePage}
              />
            </Card>
          </Section>
        </>
      }
    >
      {confirmationDialog}
      <ErrorMessage message={error || loadError} />
      <div
        onDragOver={(event) => {
          event.preventDefault()
          setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={drop}
        className={cn(
          'flex flex-col items-center gap-1.5 rounded-xl border border-dashed border-control px-5 py-[30px] text-center text-muted-foreground',
          over && 'border-primary bg-selected',
        )}
      >
        <Upload className="size-6" aria-hidden="true" />
        <p className="font-semibold text-foreground">
          Drop files, a folder or a ZIP here
        </p>
        <p className="text-[13px]">
          With an index.html at the top level. Visitors see nothing until you
          publish.
        </p>
        <Input
          ref={files}
          type="file"
          multiple
          className="hidden"
          aria-label="Site files to upload"
          onChange={(e) => {
            const chosen = pick(e.currentTarget)
            if (chosen.length) void add(chosen)
          }}
        />
        <Input
          ref={folder}
          type="file"
          className="hidden"
          aria-label="Site folder to upload"
          {...{ webkitdirectory: '' }}
          onChange={(e) => {
            const chosen = pick(e.currentTarget)
            void upload(() => readFolder(chosen))
          }}
        />
        <div className="mt-2 flex flex-wrap justify-center gap-2.5">
          <Button
            type="button"
            disabled={busy}
            onClick={() => files.current?.click()}
          >
            Choose files
          </Button>
          <Button
            type="button"
            disabled={busy}
            onClick={() => folder.current?.click()}
          >
            Choose a folder
          </Button>
        </div>
        <p role="status" className="text-[13px]">
          {progress}
        </p>
      </div>
      <Section
        title="Files"
        action={
          !!all.length && (
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => void remove()}
            >
              Delete all
            </Button>
          )
        }
      >
        {!!all.length && (
          <SearchField
            label="Find a file"
            value={find}
            onChange={(event) => setFind(event.target.value)}
          />
        )}
        {!all.length ? (
          data && <Nothing title="No files uploaded yet" />
        ) : !rows.length ? (
          <Nothing title="No file matches that" />
        ) : (
          <TableCard>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Size</TableHead>
                  <TableHead className="max-sm:hidden">
                    Compared with the live site
                  </TableHead>
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => {
                  const fresh = row.files.filter(isNew).length
                  const shown = open.includes(row.path)
                  return (
                    <TableRow key={row.path}>
                      <TableCell className="break-all whitespace-normal">
                        <span
                          className="flex items-center gap-2.5 font-mono text-[12.5px]"
                          style={{ paddingLeft: row.depth * 20 }}
                        >
                          {row.folder ? (
                            <>
                              <Folder
                                className="size-4 shrink-0 text-muted-foreground"
                                aria-hidden="true"
                              />
                              <Button
                                type="button"
                                variant="link"
                                aria-expanded={shown}
                                className="justify-start text-left text-[12.5px] whitespace-normal text-foreground"
                                onClick={() =>
                                  setOpen(
                                    shown
                                      ? open.filter((item) => item !== row.path)
                                      : [...open, row.path],
                                  )
                                }
                              >
                                {row.name}
                              </Button>
                            </>
                          ) : (
                            <>
                              <FileIcon
                                className="size-4 shrink-0 text-muted-foreground"
                                aria-hidden="true"
                              />
                              {row.name}
                            </>
                          )}
                        </span>
                      </TableCell>
                      <TableCell className="text-[13px] text-muted-foreground">
                        {row.folder
                          ? `${row.files.length} ${row.files.length === 1 ? 'file' : 'files'}`
                          : bytes(row.files[0]!.size)}
                      </TableCell>
                      <TableCell className="text-[13px] text-muted-foreground max-sm:hidden">
                        {!published ? (
                          'Not published yet'
                        ) : fresh ? (
                          <Badge variant="secondary" className="text-primary">
                            {row.folder ? `${fresh} changed` : 'Changed'}
                          </Badge>
                        ) : (
                          'Same'
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          disabled={busy}
                          aria-label={`Delete ${row.path}`}
                          onClick={() =>
                            void remove(
                              row.files.map((file) => file.path),
                              row.folder ? row.path : undefined,
                            )
                          }
                        >
                          <Trash2 aria-hidden="true" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </TableCard>
        )}
      </Section>
    </Columns>
  )
}

interface FileRow {
  name: string
  path: string
  depth: number
  folder: boolean
  files: SiteFileRow[]
}
/** Folders first, with what is in the open ones right below them. */
function siteRows(files: SiteFileRow[], wanted: string, open: string[]) {
  if (wanted)
    return files
      .filter((file) => file.path.toLowerCase().includes(wanted))
      .map<FileRow>((file) => ({
        name: file.path,
        path: file.path,
        depth: 0,
        folder: false,
        files: [file],
      }))
  const inside = (items: SiteFileRow[], prefix: string, depth: number) => {
    const folders = new Map<string, SiteFileRow[]>(),
      here: FileRow[] = []
    for (const file of items) {
      const [name, ...rest] = file.path.slice(prefix.length).split('/')
      if (rest.length) folders.set(name!, [...(folders.get(name!) ?? []), file])
      else
        here.push({
          name: name!,
          path: file.path,
          depth,
          folder: false,
          files: [file],
        })
    }
    const rows: FileRow[] = []
    for (const [name, found] of folders) {
      const path = prefix + name
      rows.push({ name, path, depth, folder: true, files: found })
      if (open.includes(path))
        rows.push(...inside(found, `${path}/`, depth + 1))
    }
    return [...rows, ...here]
  }
  return inside(files, '', 0)
}

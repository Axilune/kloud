import { useRef, useState } from 'react'
import { FileArchive, FolderUp, Rocket, Trash2, Upload } from 'lucide-react'
import { siteLimits } from '@kloud/protocol'
import {
  platformConfigSchema,
  type PlatformConfig,
} from '@kloud/protocol/platform'
import { api } from './api'
import { bytes, ErrorMessage, usePolling } from './components'
import { useConfirmation } from './components/ui/confirmation-dialog'
import { Button, Checkbox, Input } from './components/ui/controls'
import { Card, CardContent, CardHeader, CardTitle } from './components/ui/card'
import { Field, FieldLabel } from './components/ui/field'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './components/ui/table'
import { HostField, type Host } from './service-configuration'
import { readFolder, readZip, type SiteEntry } from './site-upload'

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
  onChange,
  onPublished,
}: {
  project: string
  service: string
  config: PlatformConfig
  previous?: string
  hosts: Host[]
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
    folder = useRef<HTMLInputElement>(null),
    archive = useRef<HTMLInputElement>(null)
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
  const remove = (paths?: string[]) =>
    run(async () => {
      if (
        !(await confirm({
          title: paths ? 'Delete this file?' : 'Delete all files?',
          description: `${paths ? paths.join(', ') : 'Every uploaded file'} will be removed. The live site changes only when you publish again.`,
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
  return (
    <div className="flex flex-col gap-4">
      {confirmationDialog}
      <Card className="flex flex-col gap-4">
        <CardHeader>
          <CardTitle asChild>
            <h2 className="font-semibold">Site files</h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            Upload files, a folder or a ZIP file with an index.html at the top
            level. Uploading does not change the live site until you publish.
          </p>
          <Input
            ref={files}
            type="file"
            multiple
            className="hidden"
            aria-label="Site files to upload"
            onChange={(e) => {
              const chosen = pick(e.currentTarget)
              void upload(async () =>
                chosen.map((file) => ({ path: file.name, content: file })),
              )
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
          <Input
            ref={archive}
            type="file"
            accept=".zip"
            className="hidden"
            aria-label="Site ZIP file to upload"
            onChange={(e) => {
              const chosen = pick(e.currentTarget)[0]
              if (chosen)
                void upload(() => readZip(chosen, siteLimits.totalBytes))
            }}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={busy}
              onClick={() => files.current?.click()}
            >
              <Upload data-icon="inline-start" />
              Upload files
            </Button>
            <Button
              type="button"
              disabled={busy}
              onClick={() => folder.current?.click()}
            >
              <FolderUp data-icon="inline-start" />
              Upload folder
            </Button>
            <Button
              type="button"
              disabled={busy}
              onClick={() => archive.current?.click()}
            >
              <FileArchive data-icon="inline-start" />
              Upload ZIP
            </Button>
            {!!data?.files.length && (
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => void remove()}
              >
                <Trash2 data-icon="inline-start" />
                Delete all
              </Button>
            )}
          </div>
          {progress && (
            <p role="status" className="text-sm text-muted-foreground">
              {progress}
            </p>
          )}
          <ErrorMessage message={error || loadError} />
          {data && !data.files.length && (
            <p className="text-sm text-muted-foreground">
              No files uploaded yet.
            </p>
          )}
          {!!data?.files.length && (
            <>
              <p className="text-xs text-muted-foreground">
                {data.files.length} files · {bytes(total)}
              </p>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Path</TableHead>
                    <TableHead>Size</TableHead>
                    <TableHead>Updated</TableHead>
                    <TableHead>
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.files.map((file) => (
                    <TableRow key={file.path}>
                      <TableCell className="break-all">{file.path}</TableCell>
                      <TableCell>{bytes(file.size)}</TableCell>
                      <TableCell>
                        {new Date(file.updated).toLocaleString()}
                      </TableCell>
                      <TableCell>
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          disabled={busy}
                          aria-label={`Delete ${file.path}`}
                          onClick={() => void remove([file.path])}
                        >
                          <Trash2 />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </>
          )}
        </CardContent>
      </Card>
      <Card className="flex flex-col gap-4">
        <CardHeader>
          <CardTitle asChild>
            <h2 className="font-semibold">Publish</h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <HostField config={config} hosts={hosts} onChange={onChange} />
          <Field orientation="horizontal">
            <Checkbox
              checked={fallback}
              onCheckedChange={(value) => setSinglePage(value === true)}
            />
            <FieldLabel>
              Single-page app: serve index.html for unknown paths
            </FieldLabel>
          </Field>
          <p className="text-xs text-muted-foreground">
            The site listens on container port 80. After publishing, add a
            domain to reach it, or publish a port under Configuration.
          </p>
          <Button
            type="button"
            variant="primary"
            disabled={busy || !data?.files.length}
            onClick={() => void publish()}
          >
            <Rocket data-icon="inline-start" />
            Publish site
          </Button>
        </CardContent>
      </Card>
    </div>
  )
}

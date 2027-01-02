import { Copy, ExternalLink, Link2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { copyText } from '../copy-text'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'

const names: Record<string, string> = {
  'github.com': 'GitHub',
  'gitlab.com': 'GitLab',
  'codeberg.org': 'Codeberg',
  'bitbucket.org': 'Bitbucket',
}

/** The short id of a commit, with a menu to open or copy it. */
export function CommitMenu({
  commit,
  url,
  className,
}: {
  commit: string
  /** Unknown for a Git server without a website that Kloud knows. */
  url?: string | null
  className?: string
}) {
  const [note, setNote] = useState('')
  useEffect(() => {
    if (!note) return
    const timer = setTimeout(() => setNote(''), 2000)
    return () => clearTimeout(timer)
  }, [note])
  const copy = (text: string) =>
    void copyText(text).then(
      () => setNote('Copied'),
      () => setNote('Blocked'),
    )
  const short = commit.slice(0, 7)
  const host = url ? new URL(url).hostname : ''
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Commit ${short}`}
        title={
          note === 'Blocked' ? 'The browser did not allow copying.' : undefined
        }
        className={cn(
          // Above a link that covers the whole row.
          'relative z-10 -mx-1 inline-flex min-h-6 min-w-[calc(7ch+8px)] shrink-0 cursor-pointer items-center rounded px-1 font-mono text-[12.5px] underline decoration-dotted underline-offset-4 outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-[state=open]:bg-accent data-[state=open]:text-accent-foreground pointer-coarse:min-h-8',
          className,
        )}
      >
        {note || short}
      </DropdownMenuTrigger>
      <span className="sr-only" role="status">
        {note}
      </span>
      <DropdownMenuContent align="start" className="max-w-[calc(100vw-16px)]">
        {url && (
          <>
            <DropdownMenuItem asChild className="pointer-coarse:min-h-11">
              <a href={url} target="_blank" rel="noreferrer">
                <ExternalLink aria-hidden="true" />
                <span className="truncate">Open on {names[host] ?? host}</span>
              </a>
            </DropdownMenuItem>
            <DropdownMenuItem
              className="pointer-coarse:min-h-11"
              onSelect={() => copy(url)}
            >
              <Link2 aria-hidden="true" />
              Copy link
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuItem
          className="pointer-coarse:min-h-11"
          onSelect={() => copy(commit)}
        >
          <Copy aria-hidden="true" />
          Copy commit ID
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

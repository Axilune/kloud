import { Check, Copy } from 'lucide-react'
import { useEffect, useState, type ComponentProps } from 'react'
import { Button } from './ui/controls'

/** `text` can also be looked up at the moment someone copies it. */
export function CopyButton({
  text,
  label,
  children,
  onError,
  ...props
}: Omit<ComponentProps<typeof Button>, 'onClick' | 'onError'> & {
  text: string | (() => Promise<string>)
  label: string
  onError?: (message: string) => void
}) {
  const [done, setDone] = useState(false)
  useEffect(() => {
    if (!done) return
    const timer = setTimeout(() => setDone(false), 2000)
    return () => clearTimeout(timer)
  }, [done])
  return (
    <Button
      type="button"
      variant="ghost"
      size={children ? 'default' : 'icon'}
      title={done ? 'Copied' : label}
      aria-label={children ? undefined : done ? 'Copied' : label}
      {...props}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(
            typeof text === 'string' ? text : await text(),
          )
          setDone(true)
        } catch (e) {
          onError?.(
            e instanceof Error && e.name !== 'NotAllowedError'
              ? e.message
              : 'The browser did not allow copying.',
          )
        }
      }}
    >
      {done ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      {children && (done ? 'Copied' : children)}
    </Button>
  )
}

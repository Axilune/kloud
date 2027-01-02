import { Search } from 'lucide-react'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'
import { Input } from './ui/controls'

/** Narrows down the list below it. `label` is also what it shows when empty. */
export function SearchField({
  label,
  className,
  ...props
}: Omit<ComponentProps<typeof Input>, 'type' | 'saved'> & { label: string }) {
  return (
    <div
      className={cn('relative min-w-0 flex-[1_1_220px] sm:max-w-80', className)}
    >
      <Search
        className="pointer-events-none absolute top-1/2 left-[11px] size-[15px] -translate-y-1/2 text-dim"
        aria-hidden="true"
      />
      <Input
        type="search"
        aria-label={label}
        placeholder={label}
        {...props}
        className="h-9 pl-[34px]"
      />
    </div>
  )
}

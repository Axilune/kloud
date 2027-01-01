import { type ComponentProps } from 'react'
import { FieldGroup } from './field'
import { cn } from '@/lib/utils'

/** Native submission semantics with the shared shadcn field layout. */
export function Form({
  children,
  className,
  layout = 'vertical',
  ...props
}: ComponentProps<'form'> & { layout?: 'vertical' | 'inline' }) {
  return (
    <form className="min-w-0" {...props}>
      <FieldGroup
        className={cn(
          layout === 'inline'
            ? 'flex-row flex-wrap items-end gap-4 max-[720px]:flex-col max-[720px]:items-stretch max-[720px]:[&>[data-slot=field]]:basis-auto'
            : undefined,
          className,
        )}
      >
        {children}
      </FieldGroup>
    </form>
  )
}

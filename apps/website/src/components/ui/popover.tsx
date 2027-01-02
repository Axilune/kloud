import * as Primitive from '@radix-ui/react-popover'
import { cn } from '@/lib/utils'
import type { ComponentProps } from 'react'

export const Popover = Primitive.Root
export const PopoverTrigger = Primitive.Trigger
export function PopoverContent({
  className,
  align = 'start',
  sideOffset = 6,
  ...props
}: ComponentProps<typeof Primitive.Content>) {
  return (
    <Primitive.Portal>
      <Primitive.Content
        align={align}
        sideOffset={sideOffset}
        className={cn(
          'z-50 w-[var(--radix-popover-trigger-width)] max-w-[calc(100vw-2rem)] overflow-hidden rounded-lg border border-control bg-card text-foreground shadow-menu outline-none',
          className,
        )}
        {...props}
      />
    </Primitive.Portal>
  )
}

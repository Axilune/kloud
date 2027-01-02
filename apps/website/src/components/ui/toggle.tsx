import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'
import { Toggle as TogglePrimitive } from 'radix-ui'

const toggleVariants = cva(
  "inline-flex items-center justify-center gap-[7px] rounded-sm text-[13px] font-medium text-muted-foreground whitespace-nowrap transition-[color,box-shadow] outline-none hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 data-[state=on]:bg-accent data-[state=on]:text-accent-foreground  [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        choice:
          'h-auto justify-start whitespace-normal rounded-lg border border-border bg-card px-3.5 py-3 text-card-foreground hover:bg-hover hover:text-card-foreground data-[state=on]:border-primary data-[state=on]:bg-selected',
        default: 'bg-transparent',
        outline: 'bg-transparent',
      },
      size: {
        default: 'h-7 px-[11px] pointer-coarse:h-10',
        sm: 'h-7 px-2',
        lg: 'h-9 px-3.5',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

function Toggle({
  className,
  variant,
  size,
  ...props
}: React.ComponentProps<typeof TogglePrimitive.Root> &
  VariantProps<typeof toggleVariants>) {
  return (
    <TogglePrimitive.Root
      data-slot="toggle"
      className={cn(toggleVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Toggle, toggleVariants }

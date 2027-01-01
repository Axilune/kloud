import { Switch as Primitive } from 'radix-ui'
import { useContext, type ComponentProps } from 'react'
import { cn } from '@/lib/utils'
import { DisabledFieldContext, FieldContext } from './field-control'

export function Switch({
  className,
  ...props
}: ComponentProps<typeof Primitive.Root>) {
  const field = useContext(FieldContext)
  const disabled = useContext(DisabledFieldContext) || props.disabled
  return (
    <Primitive.Root
      id={props.id ?? field?.id}
      data-slot="switch"
      className={cn(
        'inline-flex h-6 w-[42px] shrink-0 items-center rounded-full border border-transparent bg-control p-0.5 transition-colors disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-primary',
        className,
      )}
      {...props}
      disabled={disabled}
    >
      <Primitive.Thumb className="size-[18px] rounded-full bg-foreground transition-transform data-[state=checked]:translate-x-[18px] data-[state=checked]:bg-primary-foreground" />
    </Primitive.Root>
  )
}

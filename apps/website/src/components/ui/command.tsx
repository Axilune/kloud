import { Command as Primitive } from 'cmdk'
import { Search } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { ComponentProps } from 'react'

export function Command({
  className,
  ...props
}: ComponentProps<typeof Primitive>) {
  return (
    <Primitive
      className={cn(
        'flex flex-col overflow-hidden rounded-lg bg-card outline-none text-foreground',
        className,
      )}
      {...props}
    />
  )
}
export function CommandInput({
  className,
  ...props
}: ComponentProps<typeof Primitive.Input>) {
  return (
    <div className="flex items-center gap-2.5 border-b border-border px-[13px]">
      <Search
        className="size-4 shrink-0 text-muted-foreground"
        aria-hidden="true"
      />
      <Primitive.Input
        className={cn(
          'h-10 pointer-coarse:h-11 min-w-0 w-full bg-transparent text-base md:text-sm outline-none placeholder:text-muted-foreground',
          className,
        )}
        {...props}
      />
    </div>
  )
}
export function CommandList(props: ComponentProps<typeof Primitive.List>) {
  return (
    <Primitive.List
      className="max-h-[min(20rem,45dvh)] overflow-y-auto p-[5px]"
      {...props}
    />
  )
}
export function CommandEmpty(props: ComponentProps<typeof Primitive.Empty>) {
  return (
    <Primitive.Empty
      className="px-3 py-6 text-center text-sm text-muted-foreground"
      {...props}
    />
  )
}
export function CommandItem({
  className,
  ...props
}: ComponentProps<typeof Primitive.Item>) {
  return (
    <Primitive.Item
      className={cn(
        'flex cursor-pointer items-center min-h-[34px] gap-2.5 rounded-[7px] px-[9px] py-[5px] text-sm outline-none data-[selected=true]:bg-secondary data-[disabled=true]:cursor-not-allowed data-[disabled=true]:opacity-50',
        className,
      )}
      {...props}
    />
  )
}

export function CommandGroup({
  className,
  ...props
}: ComponentProps<typeof Primitive.Group>) {
  return (
    <Primitive.Group
      className={cn(
        'overflow-hidden [&_[cmdk-group-heading]]:px-[9px] [&_[cmdk-group-heading]]:pt-[9px] [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[12.5px] [&_[cmdk-group-heading]]:text-dim',
        className,
      )}
      {...props}
    />
  )
}

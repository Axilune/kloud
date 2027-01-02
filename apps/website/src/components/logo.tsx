import appIcon from '../brand/kloud-app-icon.svg'
import compact from '../brand/kloud-compact-on-dark.svg'
import full from '../brand/kloud-full-on-dark.svg'
import { cn } from '@/lib/utils'

const files = { full, compact, icon: appIcon }

/**
 * The logo of Axilune Kloud, for a dark background. `full` introduces the
 * product, `compact` is for inside it. See docs/BRAND.md. The cloud loses its
 * poles below 32 px, so do not make the logo smaller than that.
 */
export function Logo({
  variant = 'full',
  className,
}: {
  variant?: keyof typeof files
  className?: string
}) {
  return (
    <img
      src={files[variant]}
      alt="Axilune Kloud"
      className={cn('h-8 w-auto max-w-full shrink-0', className)}
    />
  )
}

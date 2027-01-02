import type { ReactNode } from 'react'
import { Logo } from './logo'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from './ui/card'

/** The page around signing in and accepting an invitation, outside the shell. */
export function AuthPage({
  title,
  description,
  children,
}: {
  title: string
  description?: string
  children: ReactNode
}) {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-8 bg-background px-4 py-10 text-foreground">
      <Logo />
      <Card className="w-full max-w-[400px] gap-6 p-6 sm:p-8">
        <CardHeader className="text-center">
          <CardTitle asChild className="text-xl text-balance">
            <h1>{title}</h1>
          </CardTitle>
          {description && (
            <CardDescription className="text-pretty">
              {description}
            </CardDescription>
          )}
        </CardHeader>
        <CardContent>{children}</CardContent>
      </Card>
    </main>
  )
}

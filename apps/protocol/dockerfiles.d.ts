export type DockerfileFramework = 'next' | 'svelte' | 'vite' | 'node'
export type PackageManager = 'pnpm' | 'npm'
export const dockerfileFrameworks: Record<
  DockerfileFramework,
  { label: string; port: number | null }
>
export const packageManagers: PackageManager[]
export function dockerfileArguments(text: string): string[]
export function dockerfileTemplate(options: {
  framework: DockerfileFramework
  manager: PackageManager
  app?: string
}): string
export function dockerfilePrompt(options: {
  repository?: string
  build_file?: string
  context?: string
  app?: string
  framework?: DockerfileFramework | null
  manager?: PackageManager | null
}): string

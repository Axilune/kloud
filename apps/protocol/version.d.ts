export const isRelease: (version: string) => boolean
export function imageTag(build: {
  version: string
  release: boolean
  revision: string | null
}): string | null
export function isNewer(version: string, than: string): boolean

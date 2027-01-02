import type { DeploymentConfig } from '@kloud/protocol'
import { publicGitHosts } from './git-public.js'

/** The website of a Git server, or null when Kloud does not know one. */
function website(raw: string) {
  const url = new URL(raw)
  if (url.protocol === 'https:') return new URL(url.origin)
  // An SSH address does not say whether there is a website, or where.
  const host = url.hostname.replace(/^ssh\.(?=github\.com$)/, '')
  const known = [
    ...publicGitHosts.map((name) => `https://${name}`),
    ...(process.env.GIT_PROVIDER_ORIGINS ?? '').split(','),
  ].find((value) => {
    const origin = value.trim()
    return (
      origin.startsWith('https://') &&
      URL.canParse(origin) &&
      new URL(origin).hostname === host
    )
  })
  return known ? new URL(new URL(known.trim()).origin) : null
}

/** The page of a commit. It never holds a name or token from an address. */
export function commitUrl(
  config: Pick<DeploymentConfig, 'repository' | 'provider_url'> | undefined,
  commit: string | null,
) {
  if (!config || !commit || !/^[a-f0-9]{40,64}$/.test(commit)) return null
  const raw = config.provider_url ?? 'https://github.com'
  const site = URL.canParse(raw) ? website(raw) : null
  if (!site) return null
  const path =
    site.hostname === 'gitlab.com'
      ? '-/commit'
      : site.hostname === 'bitbucket.org'
        ? 'commits'
        : 'commit'
  return `${site.origin}/${config.repository}/${path}/${commit}`
}

/** The same for a saved configuration, which may come from elsewhere. */
export const sourceCommitUrl = (source: any, commit: string | null) =>
  source?.type === 'github' ? commitUrl(source.config, commit) : null

import { readFileSync } from 'node:fs'
import { isRelease } from '@kloud/protocol/version'

const declared = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version as string
const built = (process.env.KLOUD_BUILD_VERSION ?? '').replace(/^v(?=\d)/, '')
const revision = process.env.KLOUD_BUILD_REVISION ?? ''

/** What this dashboard is. Only images of a release carry its number. */
export const running = {
  version: isRelease(built) ? built : declared,
  release: isRelease(built),
  revision: /^[a-f0-9]{7,64}$/.test(revision) ? revision : null,
}

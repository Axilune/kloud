import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, writeFile, readFile, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

const dockerScript = new URL(
  '../../../scripts/kloud-update.sh',
  import.meta.url,
).pathname
const pm2Script = new URL(
  '../../../scripts/update-connector-pm2.sh',
  import.meta.url,
).pathname

test('Docker updater starts a container of its own for a newer release only', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kloud-update-'))
  const log = join(directory, 'calls')
  const start = (...args: string[]) =>
    execFileSync('/bin/sh', [dockerScript, 'start', ...args], {
      stdio: 'pipe',
      env: {
        ...process.env,
        PATH: directory + ':' + process.env.PATH,
        TEST_LOG: log,
        KLOUD_UPDATE_PROJECT: 'existing-project',
      },
    })
  try {
    await writeFile(
      join(directory, 'docker'),
      `#!/bin/sh
printf '%s\\n' "$*" >> "$TEST_LOG"
case "$*" in
  ps*) echo connector-id ;;
  *working_dir*) echo /opt/connector ;;
  *config_files*) echo /opt/connector/compose.connector.yaml ;;
  *Config.Image*) echo ghcr.io/axilune/kloud-connector:0.1.0 ;;
  'inspect --type container'*) exit 1 ;;
esac
`,
      { mode: 0o755 },
    )
    for (const wrong of ['0.0.9', 'latest', '0.2.0;id', '../0.2.0'])
      assert.throws(() => start(wrong), wrong)
    assert.ok(!(await readFile(log, 'utf8')).includes('run --detach'))
    start('0.2.0')
    const calls = await readFile(log, 'utf8')
    assert.match(
      calls,
      /run --detach --init --name kloud-update-connector-existing-project --label kloud.internal=true/,
    )
    assert.match(calls, /type=bind,src=\/opt\/connector,dst=\/opt\/connector /)
    assert.match(calls, /KLOUD_UPDATE_TO=0.2.0/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('PM2 updater retries failed builds and restarts only after locked installation and compilation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kloud-update-'))
  const bin = join(directory, 'bin'),
    log = join(directory, 'calls')
  await mkdir(bin)
  await mkdir(join(directory, 'apps/connector'), { recursive: true })
  await writeFile(
    join(directory, 'apps/connector/package.json'),
    '{"version":"1.2.3"}',
  )
  const revision = 'a'.repeat(40)
  try {
    await writeFile(
      join(bin, 'git'),
      `#!/bin/sh\nprintf '%s\\n' "git $*" >> "$TEST_LOG"\ncase "$1" in symbolic-ref) echo main;; rev-parse) echo ${revision};; status) :;; esac\n`,
      { mode: 0o755 },
    )
    await writeFile(join(bin, 'flock'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    await writeFile(
      join(bin, 'pnpm'),
      '#!/bin/sh\nprintf "%s\\n" "pnpm $*" >> "$TEST_LOG"\nif [ "${TEST_BUILD_FAILURE:-}" = true ] && [ "$1" = --filter ]; then exit 1; fi\n',
      { mode: 0o755 },
    )
    await writeFile(
      join(bin, 'pm2'),
      '#!/bin/sh\nprintf "%s\\n" "pm2 $* revision=$CONNECTOR_REVISION version=$CONNECTOR_VERSION" >> "$TEST_LOG"\n',
      { mode: 0o755 },
    )
    const env = {
      ...process.env,
      PATH: bin + ':' + process.env.PATH,
      TEST_LOG: log,
      KLOUD_UPDATE_DIRECTORY: directory,
      KLOUD_UPDATE_PM2_NAME: 'connector',
      CONNECTOR_REVISION: 'b'.repeat(40),
    }
    assert.throws(() =>
      execFileSync('/bin/sh', [pm2Script], {
        env: { ...env, TEST_BUILD_FAILURE: 'true' },
      }),
    )
    assert.ok(!(await readFile(log, 'utf8')).includes('pm2 restart'))
    await writeFile(log, '')
    execFileSync('/bin/sh', [pm2Script], { env })
    const calls = await readFile(log, 'utf8')
    assert.match(calls, /git merge --ff-only FETCH_HEAD/)
    assert.match(calls, /pnpm install --frozen-lockfile/)
    assert.match(calls, /pnpm --filter @kloud\/connector exec tsc/)
    assert.match(
      calls,
      new RegExp(
        `pm2 restart connector --update-env revision=${revision} version=1.2.3`,
      ),
    )
    await writeFile(log, '')
    execFileSync('/bin/sh', [pm2Script], {
      env: { ...env, CONNECTOR_REVISION: revision },
    })
    assert.ok(!(await readFile(log, 'utf8')).includes('pnpm install'))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

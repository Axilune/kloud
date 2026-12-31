import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readConfig } from './config.js'
import { executeServiceRun } from './platform.js'
import { executeDeployment } from './deployments.js'
import { removeApp } from './guest.js'

// Changes the firewall of the Docker host, so it runs on a throwaway one.
// GUEST_LAN is an address with a web server on port 80 outside that host.
test(
  'the containers of a shared space cannot reach the server or its other apps',
  { skip: !process.env.GUEST_LAN, timeout: 600000 },
  async () => {
    const lan = process.env.GUEST_LAN!
    const docker = (...args: string[]) =>
      execFileSync('docker', args, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim()
    const inspect = (name: string, format: string) =>
      docker('inspect', '--format', format, name)
    const api = createServer((request, response) => {
      request.resume()
      response.setHeader('content-type', 'application/json')
      response.end('{"applied":true,"ok":true}')
    })
    await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve))
    const root = await mkdtemp(join(tmpdir(), 'kloud-guest-test-'))
    const config = readConfig({
      ...process.env,
      DEPLOYMENTS_DIR: root,
      API_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
    })
    const signal = AbortSignal.timeout(580000)
    const project = 'friend-0a1b2c3d4e'
    const deployment = {
      strategy: 'stop-first',
      allowDowntime: true,
      compatibilityReviewed: false,
      readiness: { timeoutSeconds: 60 },
      stopGraceSeconds: 5,
    }
    const job = (service: string, source: object, runtime = {}): any => ({
      id: randomUUID(),
      revision: randomUUID(),
      project,
      service,
      guest: { memory_mb: 256, cpus: 1, ports: { from: 26000, to: 26010 } },
      config: { connector_id: randomUUID(), source, runtime, deployment },
    })
    const reaches = (container: string, url: string) => {
      try {
        docker('exec', container, 'wget', '-q', '-T', '4', '-O', '-', url)
        return true
      } catch {
        return false
      }
    }
    try {
      docker('network', 'create', 'ownernet')
      docker(
        'run',
        '-d',
        '--name',
        'owner-db',
        '--network',
        'ownernet',
        '-p',
        '8080:80',
        'nginx:alpine',
      )
      docker(
        'run',
        '-d',
        '--name',
        'owner-host',
        '--network',
        'host',
        'nginx:alpine',
        'sh',
        '-c',
        "sed -i 's/80;/9000;/' /etc/nginx/conf.d/default.conf && exec nginx -g 'daemon off;'",
      )
      docker('run', '-d', '--name', 'owner-app', 'nginx:alpine')
      const ownerDb = inspect(
        'owner-db',
        '{{.NetworkSettings.Networks.ownernet.IPAddress}}',
      )
      const gateway = inspect(
        'owner-app',
        '{{.NetworkSettings.Networks.bridge.Gateway}}',
      )
      const targets = {
        'another container': `http://${ownerDb}/`,
        'a published port': `http://${gateway}:8080/`,
        'a program on the server': `http://${gateway}:9000/`,
        'the network of the server': `http://${lan}/`,
      }
      // The targets do answer, so a refusal below comes from the rules.
      for (const name of [
        'a published port',
        'a program on the server',
        'the network of the server',
      ] as const)
        assert.equal(
          reaches('owner-app', targets[name]),
          true,
          `owner: ${name}`,
        )

      const app = `kloud-${project}-web`
      await executeServiceRun(
        job(
          'web',
          { type: 'image', image: 'nginx:alpine' },
          {
            ports: [{ host: 26000, container: 80 }],
            volumes: [{ source: 'data', target: '/data' }],
          },
        ),
        config,
        signal,
      )
      const check = (container: string) => {
        for (const [name, url] of Object.entries(targets))
          assert.equal(reaches(container, url), false, `${container}: ${name}`)
        const own = inspect(
          container,
          '{{range .NetworkSettings.Networks}}{{.Gateway}} {{end}}',
        ).split(' ')[0]
        for (const port of [8080, 9000])
          assert.equal(
            reaches(container, `http://${own}:${port}/`),
            false,
            `${container}: gateway ${port}`,
          )
        assert.equal(
          reaches(container, 'http://example.com/'),
          true,
          `${container}: internet`,
        )
      }
      check(app)
      // Visitors still get in, and the owner is not limited.
      assert.equal(reaches('owner-app', `http://${gateway}:26000/`), true)
      assert.equal(
        inspect(app, '{{.HostConfig.Memory}}'),
        String(256 * 1024 * 1024),
      )
      assert.equal(
        inspect(app, '{{(index .Mounts 0).Name}}'),
        `kloud-${project}_data`,
      )

      // A second deployment replaces the first with the same limits.
      await executeServiceRun(
        job(
          'web',
          { type: 'image', image: 'nginx:alpine' },
          { ports: [{ host: 26001, container: 80 }] },
        ),
        config,
        signal,
      )
      check(app)

      const compose = (content: string) =>
        executeServiceRun(
          job('stack', { type: 'compose', content }),
          config,
          signal,
        )
      await compose(`
services:
  web: { image: "nginx:alpine", environment: { PRICE: "$$5" }, ports: ["26002:80"], depends_on: [api] }
  api: { image: "nginx:alpine", volumes: ["files:/files"] }
volumes: { files: {} }`)
      const web = `kloud-${project}-stack-web-1`
      check(web)
      assert.equal(reaches(web, 'http://api/'), true)
      assert.equal(docker('exec', web, 'printenv', 'PRICE'), '$5')
      assert.equal(
        inspect(web, '{{.HostConfig.Memory}}'),
        String(128 * 1024 * 1024),
      )

      docker('tag', 'nginx:alpine', 'owner-private:latest')
      for (const content of [
        'services: { web: { image: "nginx:alpine", env_file: ["/proc/self/environ"] } }',
        'include: ["/etc/hostname"]\nservices: { web: { image: "nginx:alpine" } }',
        'services: { web: { extends: { file: "/etc/hostname", service: x } } }',
        'services: { web: { image: "nginx:alpine", volumes: ["/:/host"] } }',
        'services: { web: { image: "nginx:alpine", network_mode: host } }',
        'services: { web: { image: "owner-private:latest", pull_policy: never } }',
      ])
        await assert.rejects(compose(content), Error, content)
      // The refused files left the running version alone.
      assert.equal(
        inspect(`kloud-${project}-stack-web-1`, '{{.State.Running}}'),
        'true',
      )

      // Commands in a Dockerfile have the same limits.
      const checkout = join(root, 'checkout')
      await mkdir(checkout)
      await writeFile(
        join(checkout, 'Dockerfile'),
        `FROM nginx:alpine
RUN ! wget -q -T 4 -O - http://${lan}/ && ! wget -q -T 4 -O - http://${inspect('owner-db', '{{.NetworkSettings.Networks.ownernet.IPAddress}}')}/ && wget -q -T 10 -O - http://example.com/ >/dev/null`,
      )
      const built = job('built', { type: 'image', image: 'unused' })
      const progress = async () => ({ applied: true })
      const deploy = () =>
        executeDeployment(
          {
            id: built.id,
            deployment_id: randomUUID(),
            project,
            application: 'built',
            commit: 'a'.repeat(40),
            config: {
              connector_id: built.config.connector_id,
              container_name: `kloud-${project}-built`,
              managed: true,
              kind: 'dockerfile',
              repository: 'a/b',
              branch: 'main',
              build_file: 'Dockerfile',
              context: '.',
              service: 'app',
              enabled: true,
            },
          },
          config,
          signal,
          (text) => process.env.GUEST_LOG && process.stdout.write(text),
          {
            environment: {},
            ports: [],
            volumes: [],
            networks: [`kloud-guest-${project}`],
            restart: 'no',
          },
          {
            policy: deployment as any,
            job: built,
            progress,
            httpProbe: async () => true,
          },
          undefined,
          undefined,
          checkout,
        )
      await deploy()
      assert.equal(reaches(`kloud-${project}-built`, `http://${lan}/`), false)
      // An image can bring labels that Kloud trusts.
      await writeFile(
        join(checkout, 'Dockerfile'),
        'FROM nginx:alpine\nLABEL kloud.dashboard=true',
      )
      await assert.rejects(deploy(), /reserved/)

      await removeApp(config, project, 'web')
      assert.throws(() => inspect(`kloud-${project}-web`, '{{.Id}}'))
      assert.equal(inspect('owner-db', '{{.State.Running}}'), 'true')
    } finally {
      api.close()
      await rm(root, { recursive: true, force: true })
    }
  },
)

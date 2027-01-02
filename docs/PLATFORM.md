# Service deployment platform

Services is the default project workspace. Containers remains the runtime inventory.
Create a service from a registry image, a connected Git repository (Dockerfile, Compose
or static site), uploaded static files, or a pasted image-only Compose definition. Configure its host, review, and save a draft
or deploy explicitly. Existing application URLs and legacy Git deployment settings
remain supported.

## Enable features

Apply all migrations with `pnpm --filter @kloud/api migrate`. They add encrypted
configuration revisions, provider/registry connections, durable release state,
database recovery, connector address metadata and optional service listeners.
Set `PLATFORM_ENCRYPTION_KEY` on the API to 32 random bytes represented as 64 hex
characters. Keep this key stable and back it up separately from PostgreSQL. Losing
it makes saved revisions unusable. Existing DNS encryption uses its separate key.

`compose.connector.yaml` turns the first four on. Other installations opt in per connector:

- `DEPLOYMENTS_ENABLED=true`: Git, image, and Compose deployment workers.
- `RUNTIME_ENABLED=true`: inspection, logs, start/stop/restart, and shell sessions.
- `PROXY_ENABLED=true`: managed per-host NGINX and certificate reconciliation.
- `DATABASES_ENABLED=true`: databases and their backups; see [databases](DATABASES.md).
- `FORWARDING_ENABLED=true`: opt-in host-local listeners; requires approved binds and reviewed host networking ([network setup](PRIVATE_CONNECTIVITY.md)).

Outside that Compose file all default to disabled. Updated connectors advertise capabilities over their existing
authenticated WebSocket. Older connectors continue sending inventory. Run the API as
a single instance for runtime RPC; the operation broker is process-local. Inventory
and queued deployments remain database-backed.

For deployments or proxy management, mount `DEPLOYMENTS_DIR` at the **same absolute
path on the Docker host and inside the connector**. The standalone
`compose.connector.yaml` already includes this mount; configure its path and
feature flags in `.env`. The full development stack uses `compose.deployments.yaml`.
The directory must be writable by the connector user. Keep its permissions private.
The connector requires the Docker CLI and Compose plugin. The packaged image includes
both. The API never receives a Docker socket.

## Configuration and deployments

Configuration drafts are immutable encrypted revisions. Environment values, registry
passwords, and pasted Compose content are masked on reads. Saving an unchanged masked
value preserves it from the specified previous revision. To change Compose content,
replace the masked definition with the complete file.

Single-container settings expose environment, named volumes, ports, networks, restart
policy, CPU/memory limits, and health checks. Networks must already exist. Compose
owns stack runtime settings. Pasted Compose requires image references; repository
builds use connected Git Compose. Private base, Compose and runtime image pulls use
isolated registry credentials or reusable scoped connections. Each variable is for the
build, for running or for both, or a build secret; see [repository and credential
setup](REPOSITORIES.md). Both variable editors share one encrypted draft
and require explicit review for deletions ([variable grammar and permissions](VARIABLES.md)).

## Static sites

A static site is served by NGINX in its own container on port 80, with a health check.

- **Uploaded files** stay in the Axilune Kloud database, up to 25 MiB per file, 5,000 files and
  250 MiB per site. Uploading or deleting changes only the working files. **Publish site**
  freezes them as a release, saves a configuration and deploys it. The newest 10 releases
  are kept. Rolling back uses the image kept on the server.
- **Git** publishes a folder of the repository. An optional build command runs first, in
  the application root, inside the same isolated builder as Dockerfiles, with Node.js 24,
  npm, pnpm and yarn available. Use a Dockerfile for other toolchains.

Paths starting with a dot are never served, except `.well-known`. Unknown paths return
`404.html` when it exists, or `index.html` when single-page app is selected. The connector
must advertise `static-v1`; older connectors have to be updated first.

New services replace the running version with a short interruption. Blue/green is a choice
under Deployment policy, because it needs a health check and no published host ports.

Manual Git deployments use the newest commit of the branch, or an exact commit SHA. Legacy
sources without a saved connection always need the SHA. Saving a draft does not
activate or change automatic deployments; explicitly deploying selects its revision
for subsequent signed pushes. Signed pushes use the existing webhook endpoint and
enqueue the active encrypted revision. Existing
Git webhook URLs and secret rotation continue working. New Git sources show their
webhook URL and one-time secret rotation in the Source tab.

Both deployment queues serialize on the connector. Request keys deduplicate submitted
deployment requests. Runs are FIFO by receipt sequence and retain exact commits and
configuration revisions. Uncertain serving state pauses that app for reconciliation;
ambiguous host commands are not repeated as new deployments. Successful image and Compose runs retain image references; Git runs retain
build artifacts. Rollback reuses the selected revision and retained artifacts. It does
not restore data. Do not prune retained images/checkouts that you intend to roll back to.

New drafts default to readiness-gated blue/green and existing drafts require
compatibility review. Candidate startup failure preserves the serving release;
confirmed managed proxy cutover precedes retirement. Selective Compose candidates
keep unchanged dependencies in place. Stop-first/restart actions require explicit
downtime authority. See [rollout support limits and reconciliation](ROLLOUTS.md). Named volumes survive redeployment and rollback.
Removing a service removes metadata/history/routes but leaves containers and volumes.
Removal is blocked during a running deployment.

## Permissions and runtime operations

Service create and deploy remain separate permissions. Creators receive existing
read/update/delete permissions, not deployment authority. A creator without deployment
permission can create metadata but needs an administrator to configure/deploy it.

Runtime inspection, logs, lifecycle, and shell access enforce the existing container
configuration/logs/lifecycle/terminal grants independently of service read access.
Administrators inherit these permissions. Read access alone never enables operations.
Runtime permissions are checked again before returning remote output. Stale hosts reject
operations. Internal dashboard containers cannot be operated.

Logs stream over authenticated SSE from a bounded 200-line tail. Terminal sessions use
Docker exec with a PTY, `/bin/sh`, and an xterm emulator, including terminal resizing.
Closing the dialog or losing the connector connection closes terminal attachments; inactive sessions expire
after 30 seconds. Commands already launched inside a container may outlive their client.

## Managed NGINX

Use a dedicated host or free ports 80/443 before enabling the proxy. Existing Coolify,
Dokploy, or other proxies must release those ports during your manual cutover. Route
targets must belong to the service. NGINX joins the Docker network named in the route, or
the first network the container uses, alongside its default bridge network. It starts when
the first route is added.

The connector polls desired routes every five seconds, resolves container endpoints,
renders a candidate, validates with `nginx -t`, atomically activates it, reloads gracefully,
and checks a private revision endpoint. Failure restores the previous configuration.
The UI reports desired/applied revisions and reconciliation errors. It does not edit DNS;
use Cloud DNS separately with its existing permissions.

HTTPS uses Certbot webroot HTTP-01 challenges. Public DNS must resolve to the proxy and
port 80 must be reachable. Certificate material persists in the proxy directory. Renewal
runs every twelve hours and reloads NGINX. Each domain is handled on its own, so one that
fails does not hold up the others, and the page of the domain shows the reason. Names below a
[wildcard domain](WILDCARD_DOMAINS.md) share a certificate instead. A domain can point to a service on another server over the
[private network](PRIVATE_CONNECTIVITY.md). Optional generic host-local TCP/UDP listeners are separate from
HTTP routing; public PostgreSQL stays blocked pending verified native TLS/renewal. Proxy images are configurable via `PROXY_NGINX_IMAGE`
and `PROXY_CERTBOT_IMAGE`; pin tested image digests for production.

The routing controller is new and opt-in. Validate on a non-production host before
cutover. Real public ACME issuance/renewal needs an externally reachable domain and is
not covered by local tests. No comparative NGINX/Traefik throughput claim is made.

### Your own certificate

Choose **Certificate** next to a domain to upload one that you bought: the certificate, its
chain and the private key. Kloud checks that they belong together and cover the domain,
stores the key encrypted and never shows it again. Kloud cannot renew it, so upload the
next one before it expires. Removing it brings back the automatic one.

### Post-quantum protection

Someone can record encrypted traffic today and decrypt it once quantum computers are able
to. Kloud protects the key exchange against that where it controls both ends:

- **HTTPS of your apps**: NGINX prefers the hybrid `X25519MLKEM768`. Browsers that do not
  know it use X25519, without this protection.
- **Private network**: WireGuard has no post-quantum handshake. Servers agree on an extra
  preshared key for each pair with ML-KEM. New VPN devices get one in their configuration;
  add devices from before this feature again. These keys are not replaced periodically.
- **Connectors to the dashboard**: protected when the HTTPS proxy in front of your
  dashboard supports the same exchange. **Servers** shows whether it does.

Certificates still use classical signatures, including paid ones, because browsers accept
no others yet. This does not protect against someone who already has a quantum computer
and impersonates a server during a connection.

## Tags

Inside a project, give each app or database a tag such as `Services` or `Databases`. The
project lists everything with the same tag together. Tags do not affect deployments.

## Metrics

**Metrics** shows memory, processor, disk and network of every server, and which apps use the
most. Kloud keeps a value per minute for a day and averages of 15 minutes for longer. People
in a space only see the apps of that space.

## Validation

`pnpm test`, `pnpm typecheck`, and `pnpm build` cover the workspace. Set
`TEST_DATABASE_URL` to an isolated PostgreSQL database for API integration tests.
Set `E2E_DATABASE_URL` to a migrated isolated database for Playwright.

Run `RUN_PLATFORM_DOCKER=1 pnpm --filter @kloud/connector exec tsx --test src/platform.live.test.ts`
with Docker available for image/Compose replacement, rollback, volume retention,
and NGINX graceful reload checks under HTTP and WebSocket traffic. These use isolated
container/network names and ephemeral published ports; they do not modify running
production services. Existing opt-in Git build tests use `RUN_DEPLOYMENT_DOCKER=1`.

## Memory limits, storage and containers that stopped

**Memory.** The memory line of an app or database is green. It turns red above a limit that someone sets on its page, or close to the hard limit from its configuration. Without either it stays green. The limit only changes the color, it never stops anything.

**Storage.** Kloud measures every volume about once an hour, less often when that takes long. Volumes show on the page of the app or database, and under Storage on the page of a server. Home warns when one volume uses more than 20% of its server's disk. Each server has its own percentage.

**Live logs.** A server follows the log of a container while someone has it open, and sends each new line once, in the order in which Docker kept it. It goes on after a restart of the container. The page keeps the last 2000 lines. A server whose connector is from before this is asked for its last 200 lines every 1.5 seconds instead, and only new lines are added; a container that writes more than that in between loses lines there until the connector is updated. `KLOUD_LIVE_LOGS=1 pnpm --filter @kloud/connector exec tsx --test src/container-logs.live.test.ts` tries this with real Docker.

**Containers that stopped.** Docker deletes a log together with its container. The connector therefore keeps the last 64 KB that each container of Kloud writes, and sends it when the container stops, with the exit code, the time and whether it ran out of memory. It shows in the Logs tab, also after a deployment removed or replaced the container. Kloud keeps the last 20 for each app, for 14 days, encrypted, and only for people who may read its live log. They are not part of Kloud's own backup. What a container wrote while the connector itself was off is only kept if the container still exists when it is back.

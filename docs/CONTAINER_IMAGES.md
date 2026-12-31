# Published container images

The **Publish container images** GitHub Actions workflow builds and pushes these
images to GitHub Container Registry (GHCR), using the repository's owner in
lowercase and the Kloud image names:

| Image | Purpose |
| --- | --- |
| `ghcr.io/owner/kloud-connector` | Host connector |
| `ghcr.io/owner/kloud-build-helper` | Isolated deployment helper |
| `ghcr.io/owner/kloud-api` | API and database migration CLI |
| `ghcr.io/owner/kloud-website` | Website and API proxy |

For example, repository `Danny/kloud` publishes
`ghcr.io/danny/kloud-connector:latest`.
All images support `linux/amd64` and `linux/arm64`.

## Publish automatically

Push this repository, including `.github/workflows/publish-images.yml`, to GitHub.
Enable Actions if disabled. No additional publishing secrets are needed: the
workflow uses the built-in `GITHUB_TOKEN` with `packages: write` permission.
Organization policies must allow Actions and package creation.

- Pushes to the default branch publish `latest` and `sha-<full-commit-sha>` tags.
- Version tags such as `v1.2.3` publish `1.2.3`, `1.2`, and the commit tag.
  Prereleases such as `v1.2.3-rc.1` publish their full version without moving `1.2`.
- **Actions > Publish container images > Run workflow** publishes the selected
  ref's commit tag; it also updates `latest` when running on the default branch.

`latest` tracks the default branch. Use a full version, commit tag, or image digest
when you want to pin a server to a specific build. Published tags and digests appear
in each build job's summary and on the repository's Packages page.

Packages are initially private. For anonymous pulls, change each package's
visibility to public in its package settings. For private pulls, give the server's
GitHub user access to the package and authenticate using a classic personal access
token with `read:packages` (authorize organization SSO if required):

```sh
docker login ghcr.io -u YOUR_GITHUB_USERNAME
```

Enter the token at the password prompt. See GitHub's
[container registry documentation](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)
for package permissions and authentication.

## Run the connector on a separate Linux server

Download `compose.connector.yaml` and `.env.connector.example` (save the latter as
`.env`) into your chosen directory, such as `~/kloud` or
`~/docker-compose-files/kloud`. No checkout, updater script, or feature overlays
are needed. Requires Linux Docker Engine and Docker Compose 2.23.1 or newer.

The dashboard shows ready-to-paste commands when you create a connector; see
[installation](INSTALL.md). To do it by hand, create a token in
**Administration > Connectors**, then edit `.env`:

```dotenv
API_URL=https://dashboard.example.com/api/
CONNECTOR_TOKEN=replace-with-your-connector-token
```

Run Compose from the folder that holds both files, because automatic updates return to
it. When you start Compose from elsewhere, set `KLOUD_UPDATE_DIRECTORY` to the output of
`pwd -P` in that folder. Do not put `~` in `.env`. Restrict access with `chmod 600 .env`. The embedded updater requires anonymously
pullable images; host `docker login` credentials are not inherited by the updater.
Private images need a custom updater with registry credentials; see
[connector updates](CONNECTOR_UPDATES.md).

Start the connector:

```sh
docker compose -f compose.connector.yaml up -d
docker compose -f compose.connector.yaml logs -f connector
```

For an existing installation, preserve its project name from `docker compose ls`
by adding `-p YOUR_EXISTING_PROJECT` to each command. The updater automatically
uses the same project name. Remove old overlay filenames from
`KLOUD_UPDATE_COMPOSE_FILES`, or remove that setting to use `compose.connector.yaml`.
Automatic image updates run every 15 minutes by default. Existing saved dashboard
policies and explicit `CONNECTOR_AUTO_UPDATE=false` settings are preserved.

## Capabilities through .env

The same Compose file includes the mounts for every connector capability:

| Capability | Configuration |
| --- | --- |
| Docker inventory | `DOCKER_ENABLED=true` (default) |
| Container operations | `RUNTIME_ENABLED=true` (default) |
| Builds and deployments | `DEPLOYMENTS_ENABLED=true` (default), writable `DEPLOYMENTS_DIR` |
| Managed HTTP proxy | `PROXY_ENABLED=true` (default), writable `DEPLOYMENTS_DIR` |
| PM2 | `PM2_ENABLED=true`, absolute `PM2_HOME`, host daemon's `PM2_UID` / `PM2_GID` |
| PM2 file logs outside its home | Absolute `PM2_LOGS_DIR` containing those logs |
| Host SSH terminal | `HOST_TERMINAL_ENABLED=true` and the `HOST_SSH_*` settings |
| Managed PostgreSQL and backups | `DATABASES_ENABLED=true` (default), writable backup/staging directories |
| Public TCP/UDP forwarding | `FORWARDING_ENABLED=true`, `CONNECTOR_NETWORK_MODE=host`, approved `FORWARDING_BIND_ADDRESSES` |

Features without a default stay off until enabled in `.env`. An existing `.env` keeps its own values. Configured PM2 directories
and SSH keys are mounted read-only. An unset PM2 directory uses an empty named
volume, and an unset SSH key uses `/dev/null`; basic Docker inventory does not
require PM2 or SSH setup. Set paths as absolute Linux host paths. Configure a
common parent with `PM2_LOGS_DIR` if PM2 file logs span several directories.
Use the narrowest common parent, rather than mounting the entire host filesystem.

The connector runs as root by default. Access to the Docker socket already allows full
control of the host, so this adds no access and needs no prepared folders. Setting
`PM2_UID` and `PM2_GID` changes that user for the entire connector, and then
`DOCKER_GID` must be the output of `stat -c '%g' /var/run/docker.sock`. Make storage and
SSH key permissions match by preparing the directories first (adjust paths and IDs):

```sh
sudo install -d -o 1000 -g 1000 \
  /var/lib/kloud/deployments \
  /var/lib/kloud/backups \
  /var/lib/kloud/database-staging
```

These bind mounts are included even when the associated feature is disabled.
For existing recovery installations, `KLOUD_BACKUP_DIRECTORY` remains supported
as a separate host source for the `BACKUP_DISK_ROOT` mount.
Docker creates missing storage directories as root; a non-root connector still needs
write access to them. Deployment paths are identical on
the host and in the container so runtime Compose bind mounts resolve correctly.
The image has a default working directory of `/app`; do not use relative storage
paths. SSH keys must exist and be readable by the connector user. For bridged
networking use `HOST_SSH_HOST=host.docker.internal`; with host networking use
`HOST_SSH_HOST=127.0.0.1` to reach the host's SSH daemon.

Host networking is required for dynamic forwarding and does not configure host
firewall rules. Choose an unused `HEALTH_PORT` when using host networking; it
binds on loopback. See [PM2](PM2.md), [host terminal](HOST_TERMINAL.md),
[deployments](DEPLOYMENTS.md), [recovery](POSTGRESQL_RECOVERY.md), and
[network setup](PRIVATE_CONNECTIVITY.md) for capability-specific host requirements.
Application deployment helper images must match the connector's build protocol.

## Apply configuration or rotate a token

All `.env` settings are passed to the connector. Explicit Compose settings take
precedence for paths translated into the container, the Compose project name,
and the embedded update command. After editing `.env`, recreate the connector:

```sh
docker compose -f compose.connector.yaml up -d --force-recreate connector
```

`docker compose restart` does not apply environment or mount changes. Add the
same `-p` option for existing installations.

To replace a credential, choose **Rotate token** on the connector's card or
overview, copy the new token into `.env`, and recreate the connector. The old
token is invalidated immediately. Identity and resource assignments remain.
**Delete connector** permanently invalidates its token and removes it from the
dashboard; host workloads continue running.

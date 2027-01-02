# Published container images

The **Publish images** GitHub Actions workflow builds and pushes these
images to GitHub Container Registry (GHCR), using the repository's owner in
lowercase and the Axilune Kloud image names:

| Image                              | Purpose                        |
| ---------------------------------- | ------------------------------ |
| `ghcr.io/owner/kloud-connector`    | Host connector                 |
| `ghcr.io/owner/kloud-build-helper` | Isolated deployment helper     |
| `ghcr.io/owner/kloud-api`          | API and database migration CLI |
| `ghcr.io/owner/kloud-website`      | Website and API proxy          |

For example, repository `Danny/kloud` publishes
`ghcr.io/danny/kloud-connector:0.1.0`.
All images support `linux/amd64` and `linux/arm64`.

## Publish a release

Push a commit with exactly this title to the default branch, with your number:

```sh
git commit --allow-empty -m "ci: build and release v0.1.0"
git push
```

The commit can be empty or contain changes. It has to be the newest one in the push,
because that is the source that is released. The workflow builds all images with that
number and runs the type check and all tests. Only if everything passes, it points `latest`
at the images and creates the release with its notes on GitHub. Running installations find
it within an hour, so publish only what should reach them. Edit the notes on GitHub any
time. No additional secrets are needed.

The number has to be higher than every earlier release. A title that is almost right, such
as `ci: build and release v0.1`, makes the workflow fail instead of releasing nothing
unnoticed. If a release fails on the way, run the failed jobs again on GitHub, or push a
fix and then a new commit with the same title. A number is used up only once its release
exists.

To release without a commit, open **Actions > Publish images > Run workflow** on GitHub and
enter a version such as `0.1.0`.

Every push to the default branch publishes `edge` and `sha-<full-commit-sha>`, which nobody
receives by themselves.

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

Restrict access with `chmod 600 .env`. The embedded updater requires anonymously
pullable images; host `docker login` credentials are not inherited by the updater.
Private images need a custom updater with registry credentials; see
[connector updates](CONNECTOR_UPDATES.md).

Start the connector:

```sh
docker compose -f compose.connector.yaml up -d
docker compose -f compose.connector.yaml logs -f connector
```

For an existing installation, preserve its project name from `docker compose ls`
by adding `-p YOUR_EXISTING_PROJECT` to each command. The updater uses the same one.
Every server installs the release that the dashboard runs; see
[versions and updates](CONNECTOR_UPDATES.md).

## Capabilities through .env

The same Compose file includes the mounts for every connector capability:

| Capability                     | Configuration                                                                                  |
| ------------------------------ | ---------------------------------------------------------------------------------------------- |
| Docker inventory               | `DOCKER_ENABLED=true` (default)                                                                |
| Container operations           | `RUNTIME_ENABLED=true` (default)                                                               |
| Builds and deployments         | `DEPLOYMENTS_ENABLED=true` (default), writable `DEPLOYMENTS_DIR`                               |
| Managed HTTP proxy             | `PROXY_ENABLED=true` (default), writable `DEPLOYMENTS_DIR`                                     |
| PM2                            | `PM2_ENABLED=true`, absolute `PM2_HOME`, host daemon's `PM2_UID` / `PM2_GID`                   |
| PM2 file logs outside its home | Absolute `PM2_LOGS_DIR` containing those logs                                                  |
| Host SSH terminal              | `HOST_TERMINAL_ENABLED=true` and the `HOST_SSH_*` settings                                     |
| Managed PostgreSQL and backups | `DATABASES_ENABLED=true` (default), writable backup/staging directories                        |
| Public TCP/UDP forwarding      | `FORWARDING_ENABLED=true`, `CONNECTOR_NETWORK_MODE=host`, approved `FORWARDING_BIND_ADDRESSES` |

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
[deployments](DEPLOYMENTS.md), [databases](DATABASES.md), and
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

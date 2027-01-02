# Install Axilune Kloud

Kloud is two Compose files. The dashboard runs once. The connector runs on every
server you want to deploy to, and one of those can be the dashboard's own server.

You need Linux with Docker Engine and Docker Compose 2.23.1 or newer. The images must
be pullable by the server; see [published images](CONTAINER_IMAGES.md) if yours are private.

## 1. Dashboard

Put `compose.dashboard.yaml` in an empty folder. On a server, create a `.env` file
next to it with the address you will open in the browser, without a trailing slash:

```dotenv
PUBLIC_ORIGIN=https://kloud.example.com
```

```sh
docker compose -f compose.dashboard.yaml up -d
```

Open the address (`http://localhost:8080` when you set nothing) and create the
administrator account. The database password and encryption keys are generated on the
first start and kept in the `secrets` volume.

**Back up the `secrets` volume together with `postgres-data`.** Without the keys, saved
credentials and service configurations cannot be read. `docker compose down -v` deletes both.

The dashboard listens on port 8080 without TLS. Put a reverse proxy with HTTPS in front
of it before using it over the internet, and forward WebSocket upgrades. GitHub and
Forgejo webhooks also need `PUBLIC_ORIGIN` to be reachable from outside.

| Optional setting       | Meaning                                                                   |
| ---------------------- | ------------------------------------------------------------------------- |
| `KLOUD_LISTEN`         | Port or `address:port` to listen on, default `8080`                       |
| `KLOUD_VERSION`        | The release to run. Updates change it                                     |
| `ALLOWED_ORIGINS`      | Extra browser addresses, comma-separated                                  |
| `GIT_PROVIDER_ORIGINS` | Forgejo, Gitea or private Git server addresses you trust, comma-separated |
| `SMTP_*`               | Email delivery, see [account security](AUTHENTICATION.md)                 |

Before you rely on it, set up [a daily backup of Kloud](KLOUD_BACKUP.md) and keep its recovery
code somewhere else.

Kloud installs new releases by itself, and goes back if one does not start. Turn that off
under **Manage Kloud > Versions and updates**; see [updates](CONNECTOR_UPDATES.md).
Run only one copy of the API.

`compose.yaml` still builds everything from source for development. It uses a
different database volume and different keys, so do not swap one file for the other
on an existing installation. To move, keep using `compose.yaml` or migrate the database
and copy your existing keys into the `secrets` volume first.

### Keep the dashboard off the internet

To open the dashboard only over the private network, let it listen where just the server
itself can reach it:

```dotenv
KLOUD_LISTEN=172.17.0.1:8080
PUBLIC_ORIGIN=http://172.17.0.1:8080
```

`172.17.0.1` is Docker's usual address for the server; check it with `ip addr show docker0`.
For the first setup, open an SSH tunnel with `ssh -L 8080:172.17.0.1:8080 you@server`, and
add `ALLOWED_ORIGINS=http://localhost:8080`. Install the connector on this server with
`API_URL=http://172.17.0.1:8080/api/`, add it to the private network with its public
address, choose **Share the dashboard**, and add your devices.

Connectors on other servers and webhooks from GitHub or Forgejo need to reach the dashboard
too. If you use those, keep a public HTTPS address for it.

## 2. Connector

In **Administration / Connectors**, create a connector. The dashboard shows commands to
paste on the new server. They download `compose.connector.yaml` from your dashboard,
write a `.env` with `API_URL` and `CONNECTOR_TOKEN`, and start it.

Deployments, container controls, databases and the HTTP proxy are on by
default. The proxy takes ports 80 and 443 only after the first domain is added to that
server. Set `DEPLOYMENTS_ENABLED`, `RUNTIME_ENABLED`, `DATABASES_ENABLED` or
`PROXY_ENABLED` to `false` in `.env` to turn one off.

The connector controls Docker on its server, which is equivalent to root access there.
Install it only for a dashboard you trust, and keep its `.env` private.
It installs the release that the dashboard runs; set
`CONNECTOR_AUTO_UPDATE=false` to stop that. More options are in
[container setup](CONTAINER_IMAGES.md).

## 3. Deploy something

Create a project and choose **Create service**:

- **Static site**: upload files, a folder or a ZIP file with an `index.html`.
- **Git repository**: Kloud lists the Compose files, Dockerfiles and static sites it finds,
  and offers a ready-made Dockerfile when there is none.
- **Docker image** or **Docker Compose**: use a published image or paste a stack.

Discord bots and other workers are ordinary services without a domain or port.
Then add a domain under **Domains**, after pointing its DNS record at that server.

## 4. Connect servers privately (optional)

Open **Administration / Private network** and add your servers. Domains can then reach
services on another server, and storage at home can receive backups without being open to
the internet. See [private connectivity](PRIVATE_CONNECTIVITY.md).

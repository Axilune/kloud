# Versions and automatic updates

**Manage Kloud > Versions and updates** shows what the dashboard runs, what every server
runs, and what changed in newer releases. Releases are numbered, such as `0.1.0`, and are
listed on [GitHub](https://github.com/Axilune/kloud/releases). Axilune Kloud looks there once an
hour. Nothing about your installation is sent.

## What happens

1. The dashboard waits until no deployment, database job or move is running.
2. If [backups of Kloud](KLOUD_BACKUP.md) are set up, it makes one and tests it. If that
   fails, nothing is updated.
3. It asks the `updater` service for the release. The updater downloads it, stops the API,
   copies the database inside PostgreSQL, and starts the new version. The dashboard is away
   for less than a minute on most servers. Apps keep running.
4. If the new version is not healthy within five minutes, the updater brings back the
   database, the Compose file, `.env` and the version from before. The reason is on the
   same page and on Home. Kloud does not try that release again by itself.
5. Each server then installs the release that the dashboard runs, after its own jobs are
   finished, and goes back the same way if it does not start.

An update changes `KLOUD_VERSION` in `.env`, so that starting Kloud by hand later uses the
same version. It also replaces the Compose file with the one of the new release, unless you
changed that file. Then it stays, and you have to add new services to it yourself. The
copy of the database stays as `kloud_before_update` until the next update.

Turn it off for the dashboard on that page, and for a server under **Settings** of the
server. **Update now** and **Check for updates now** still work. A connector that is older
than the dashboard keeps working. Only features it does not know are missing.

## Who can do what

The updater has the Docker socket, so the API does not need it. It has no network, and the
API can only leave a release number for it. Image names, files and the folder come from the
running installation. It refuses anything that is not a number, and older releases. The same
script, `scripts/kloud-update.sh`, runs on servers, where the dashboard can also send only a
release number.

Automatic updates need Linux, and the Compose files inside the project folder. They do not
work with images fixed by digest. The registry has to allow downloads without signing in.

| Setting in `.env`              | Meaning                                                            |
| ------------------------------ | ------------------------------------------------------------------ |
| `KLOUD_VERSION`                | The release that runs. Updates change it                           |
| `KLOUD_RELEASES_URL`           | Dashboard: another list of releases, in the format of GitHub       |
| `KLOUD_UPDATER_IMAGE`          | The Docker CLI image that carries out updates, `docker:29-cli`     |
| `CONNECTOR_AUTO_UPDATE`        | Connector: `false` turns it off, unless the dashboard has a choice |
| `CONNECTOR_UPDATE_INTERVAL_MS` | Connector: how often it checks, 15 minutes by default              |

To see what an update did on a server, run `docker logs kloud-update-connector-PROJECT`, or
`kloud-update-dashboard-PROJECT` for the dashboard. `docker compose ls` shows the project.

`edge` images are built from every change on the default branch. They have no number, and an
installation that uses them does not update by itself.

## PM2 source installations

These follow a branch and not the releases.

Use a dedicated, clean connector checkout owned by the same OS user as the PM2 connector process. Install `git`, `pnpm`, Node.js, PM2, and Linux `flock` in the process PATH. Configure:

```dotenv
CONNECTOR_UPDATE_COMMAND=/opt/kloud-connector/scripts/update-connector-pm2.sh
CONNECTOR_AUTO_UPDATE=true
KLOUD_UPDATE_DIRECTORY=/opt/kloud-connector
KLOUD_UPDATE_PM2_NAME=kloud-connector
KLOUD_UPDATE_BRANCH=main
```

The helper fetches that configured branch, requires a clean matching local branch, fast-forwards without discarding changes, installs locked dependencies, compiles the connector, and restarts the existing PM2 process with its new commit and version in the environment. If there is no new commit it does nothing. Fetch/install/compilation failure prevents the restart, leaving the currently running process in place; inspect and repair the checkout before retrying. Pin the branch to your reviewed release channel. Do not point this updater at a checkout shared by the dashboard development server. Other supervisors can use their own absolute trusted executable implementing the same contract.

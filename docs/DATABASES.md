# Databases and their backups

Axilune Kloud runs PostgreSQL, MySQL, MariaDB, MongoDB, ClickHouse, libSQL, Redis, Valkey and KeyDB. Choose
**New app / Database**. The server needs a connector with `DATABASES_ENABLED=true`, which
`compose.connector.yaml` has by default. Versions are fixed in
`apps/protocol/databases.js`.

Each database gets its own container, volume and generated password. It opens no port. Apps
of the same project on the same server reach it in the network `kloud-db-<project>`; the
**Connect** tab shows the address, which stays hidden until you ask for it.

## Open to the internet

**Connect** can open a port, for everyone or for certain addresses. The password is the only
protection and the connection is not encrypted, so use it for test data. For anything else,
use the [private network](PRIVATE_CONNECTIVITY.md).

## Backups

Under **Backups** of a database you can:

- back up now or on a schedule, completely or only some tables or collections
- keep copies on the disk of the server, in an S3 storage, or both
- download a backup and upload it to another database, up to 2 GB through the dashboard
- restore into this database, another one, or a new one

ClickHouse, PostgreSQL, MySQL, MariaDB, MongoDB and libSQL can back up chosen parts. Redis, Valkey and
KeyDB are always backed up and restored as a whole. Before a restore replaces something,
Kloud shows what it replaces and makes a backup that undoes it.

A backup can go into the same kind of database of the same or a newer version. Redis,
Valkey and KeyDB also accept each other's backups when the file format allows; Kloud says
so before it starts.

Every backup has a checksum that is compared before a restore. Retention never removes more
than the number of backups you want to keep, so a full place refuses new backups instead. A
backup on a disk stays on that server when its [database moves](MOVING.md). You can still
download it there.

Schedules use five cron fields and a time zone. Missed times become one backup. When a server
disappears during a job, its outcome is unknown and later jobs wait until someone checks it.

## Places

Disk backups live below `BACKUP_DISK_ROOT` of the connector, and temporary files below
`BACKUP_STAGING_ROOT`. S3 storages need HTTPS, and PUT, GET, HEAD and DELETE in the chosen
prefix. Test a storage before you rely on it.

## Logs

**Logs** shows what the database prints, as it happens, with its passwords left out. It
needs `read` access, and `RUNTIME_ENABLED=true` on the connector, which
`compose.connector.yaml` has by default. Without it, **Read the database log** asks the
server once.

## Permissions

Project administrators manage databases. Others get `read`, `manage`, `backup`, `restore`,
`destinations` or `reveal` for one database or all of a project. Access to an app gives no
access to its database.

Kloud never deletes a database or its volume, also not with its app. Remove them on the server.

## Tests

`RUN_POSTGRES_DOCKER=1 pnpm --filter @kloud/connector exec tsx --test src/database-jobs.live.test.ts`
creates throwaway databases in Docker and removes them afterwards.

## ClickHouse settings

A ClickHouse has a Settings tab for people who manage it:

- **Query logs** and **server logs** are tables in which ClickHouse writes about itself. Each group stays as ClickHouse does it, is kept for a number of days, or is turned off. Turning a group off keeps what is already there. "Clear" deletes it, and never touches your own tables.
- **Limits** for memory, connections and queries at the same time.
- **Your own configuration** as YAML or XML, used like a file in `config.d`.

ClickHouse restarts for new settings, and the screen says so first. When it does not start with them, Kloud puts the old settings back, restarts it again and shows the reason. Settings are stored encrypted, because your own configuration can hold passwords.

## libSQL

libSQL is SQLite as a server. Apps connect with an address and a token, for example with `@libsql/client`, and Kloud shows both under Connect. The token belongs to that database only and does not expire.

- A backup is a compressed SQL file. You can also upload SQL files made with `sqlite3 app.db .dump` or the file of an SQLite database itself. Close the program that uses that file first, so that nothing is left in a `-wal` file beside it.
- During a restore the database restarts and apps cannot reach it. When the restore fails, everything is as it was before.
- Tables for text search and vector indexes are restored too. Backing up chosen tables leaves out views.
- Programs that insist on `https://` or `libsql://` without `tls=0` need a domain with HTTPS in front, which Kloud does not set up for databases.

## PostgreSQL versions

A new PostgreSQL database runs 18.7 unless you choose 19.0 or 17.12. The server
needs a connector from the same release as the dashboard, or a newer one.

A database that still runs 17.6 misses security updates. Home says so, and its
page has an **Update to 17.12** button:

1. Kloud stops the database and starts 17.12 on the same data. Apps lose their
   connection for a moment.
2. If 17.12 does not start, the old container runs again.
3. Kloud rebuilds the indexes that the PostgreSQL release notes ask for, while
   the database is in use.

Going to another main version, such as from 17 to 18, needs a new database. Make
a backup of the old one and restore it there.

The database of Kloud itself is pinned to a version in the Compose file, and
changes when you use a newer Compose file.

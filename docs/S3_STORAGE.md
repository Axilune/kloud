# S3 storage

Axilune Kloud runs [Silo](https://github.com/pgsty/silo), a community version of MinIO under the
AGPLv3 license, for files that programs store over S3. Choose **New app / S3 storage**. The
server needs a connector with the capability `s3-v1`.

It is a normal app with a pinned image, one volume for the files and a generated password.
Logs, metrics, [moving](MOVING.md), limits and domains work like for every other app. A
deployment stops the old version before it starts the new one, because two of them must never
use the same files. Expect a few seconds without storage.

## Buckets and keys

**Buckets** creates and deletes buckets and shows their size, which Silo counts every few
minutes. A bucket is private until you make it public. Public means that anyone who knows the
address of a file can open it. Nobody can list, add or delete files without a key.

An access key belongs to one program. It reads, or reads and changes, the files in the buckets
you choose. It never creates or deletes buckets and never makes them public. The secret key is
shown once, and Kloud does not keep it. Rules that were set elsewhere, such as in the web
console, stay as they are and are shown as such.

Managing buckets and keys needs the permission to deploy the app. Creating a key also needs the
one to reveal secrets, and deleting a bucket the one to delete the app.

## Connecting

**Connect** shows the address for apps on the same server, which join the network
`kloud-s3-<name>`. In the space of a friend, the apps of a project share a network already.

For everything else, add a domain under **Domains** and choose **Files (S3)**. Public files and
links that expire need it. Programs have to use the path style, `https://s3.example.com/bucket/file`.
Uploads go straight through the proxy without being stored there first. Do not put a
[login](DOMAIN_LOGIN.md) in front of this domain, because programs cannot fill it in.

The web console is not reachable until you add a second domain and choose **Web console**. It
takes the main login, which can do everything.

## Backups

Kloud does not back up the files in buckets. Copy what you cannot lose to another place, for
example with `mc mirror` or the replication in the web console. Deleting the app keeps its
volume, which you find under **Storage**.

The storage can keep [database backups](DATABASES.md#places), for which its domain needs HTTPS.
Choose storage on another server than the database. Kloud warns when both are on the same one.

## Updates

Kloud does not update Silo by itself. When it knows a newer version, **Buckets** shows the image
to enter under **Settings**. Read the
[release notes](https://github.com/pgsty/silo/releases) first, then deploy.

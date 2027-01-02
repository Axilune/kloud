# Back up Axilune Kloud itself

Projects, settings, domains, people and saved passwords are in the database of Kloud. Set up
a daily backup under **Backups / Kloud**. The files and databases of your apps are not in it;
they have [backups of their own](DATABASES.md).

## Keep the recovery code

A backup holds every saved password and the keys of Kloud, so it is encrypted by default. Only the
recovery code opens it. Kloud shows the code once. Put it in a password manager or on paper,
away from the server. Without it a backup cannot be restored, and nobody can recover it.
Older backups need the code they were made with.

You can turn encryption off while setting up, or later with **Encryption**. Those backups
restore without a code, and anyone who gets a file can read every saved password and key in
it. The list marks them as not encrypted. Backups made before keep their encryption.
Turning it on again makes a new code.

## Places and checks

One copy stays on the server of Kloud. Choose at least one more place: another server or an
S3 storage. Kloud restores every backup into a temporary database and counts all rows before
it calls the backup good. Home shows a warning when a backup fails, is late, or has no second
place.

## Restore

Get `compose.dashboard.yaml` and its `.env` as in [the installation](INSTALL.md). Put the
backup file in the same folder and run:

```sh
docker compose -f compose.dashboard.yaml run --rm restore kloud-2027-01-31-02-00-00.backup
```

It asks for the recovery code if the backup is encrypted, and says what to do next. If the address of Kloud stays the same, servers connect by
themselves. Otherwise change `API_URL` in the `.env` of each connector.

On a Kloud that is already in use, add `--replace` after the file name. What was there is
kept in the database server under another name.

Passwords for sending email are in `.env` and not in the backup.

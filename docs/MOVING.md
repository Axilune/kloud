# Move apps and databases

Both moves are in the settings of an app and in the overview of a database. They need
someone who manages the project. Axilune Kloud first shows what changes and what is in the way.

## To another project or space

The container keeps running on the same server, with its settings, storage and history. A
space brings its own limits and network rules, which apply at once. A Compose app that
enters or leaves a space does not answer for a few seconds.

A Git connection that is not shared with the new place stops working for the app. The
person who made the connection can allow an exception while moving: for this app and
repository from now on, or for one deployment. Exceptions are listed under
**Integrations**, where they can be removed.

## To another server

Use this for maintenance, or when a server gets too small. Both servers have to be on.

1. Kloud copies the exact version and its storage while the app runs.
2. An app with storage stops, so that only the last changes have to follow. Afterwards
   Kloud compares every file by size, time, owner and permissions, and checks the sum of
   what was sent. An app without storage skips this step and stays online.
3. It starts on the new server. Kloud waits for its health check, or for a few seconds
   without a restart when it has none.
4. Visitors are led to the new server, and the old copy stops.

If anything fails before step 4, the old one starts again and the new one is removed. The
same happens when Kloud itself restarts during a move.

The old copy stays on its server until you delete it. **Use it again** goes back to the
data of the moment of the move, so everything saved since is missing. To return with the
current data, move it back the normal way.

### Visitors and DNS

When visitors arrive at the old server, they still do. It sends them on over the
[private network](PRIVATE_CONNECTIVITY.md), which both servers need. Nothing changes in
DNS.

To switch the old server off, open **Domains** of the app and choose **Arrive at** the new
server. It gets a copy of the certificate, and both servers work from then on. Change the
DNS record, and choose **DNS has changed** about a day later.

A domain behind a Cloudflare Tunnel changes to a tunnel of the new server by itself. It can
be away for up to a minute. Ports opened directly on the server move too, so whoever uses
them needs the new address.

### What cannot move

- Apps that use folders or devices of the server, or storage outside of it.
- Apps between servers with different processors, such as x86 and ARM.
- Apps that share storage with another app.

An app and its database move one after the other. In between they have no private
connection, unless they use the private network.

This is a planned move. Kloud does not start apps elsewhere by itself when a server fails.

Settings that Kloud wrote into the container of a database, such as the password file of Redis, Valkey and KeyDB or the settings of ClickHouse, move along with it.

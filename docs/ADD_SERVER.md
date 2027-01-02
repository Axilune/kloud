# Add a server

Under **Servers > Connect a server** there are two ways. Both end with the same connector on the server.

## Run a command yourself

Axilune Kloud shows a few commands with a secret for that server. Run them as root. Kloud never sees a login.

A server that has not connected yet has **Remove server** on its card. Its secret then stops working.

## Log in over SSH

Kloud logs in to the server and asks before every step. Only administrators of Kloud itself can do this.

1. **Address:** the dashboard has to reach the SSH port of the server.
2. **Right server:** compare the fingerprint. Nothing secret is sent before you confirm it.
3. **Log in** with a password or a private key. A server that also asks for a code is not supported.
4. **Become root** with `sudo` or `su`, if you did not log in as root.
5. **What is there:** the system, processor, memory, storage, Docker, ports 80 and 443, Coolify or an existing connector, and whether the server reaches Kloud. Choose the folder here. The default is `/data/kloud`, and it holds the settings, builds and backups.
6. **Docker:** only when it is missing or stopped. Kloud can run the installer of Docker on Debian, Ubuntu, Fedora, CentOS and RHEL. On other systems, install it yourself and press **Look again**.
7. **Install:** Kloud shows the commands and asks one last time.
8. **Way in:** whether Kloud may log in again later.

If a connector was left behind by an earlier try, step 5 shows the command that removes it. Next to Dokploy, read [this page](DOKPLOY.md) first.

Every step has **Cancel** and **I'll install it myself**. Cancelling forgets the login, removes the new connector with its files and secret, and lists what stays. Docker stays. A step that is not used for 15 minutes is cancelled too.

### What happens with the login

It stays in the memory of the dashboard until you are done. Passwords go through the encrypted connection to the input of `sudo` or `su`. They are never part of a command, a variable, a file or a log.

### A way in for repairs

The connector does not need SSH. A way in helps when it does not start any more: **Settings > SSH for repairs > Start the connector again** on the page of the server.

- **A key of its own:** Kloud makes an Ed25519 key for this server only, stores it encrypted, and adds the public half for root. If root may not log in over SSH, it adds a user `kloud` with `sudo` and no password. That user is as powerful as root. Kloud tries the key before it keeps it. Replacing or removing it only touches its own line.
- **The login you used:** stored encrypted. It stops working when you change it on the server.

Whoever controls the dashboard, or has both its database and its encryption key, can then log in to the server. If the host key of the server changes, Kloud refuses to connect.

Removing a server from Kloud deletes its key in Kloud. The line in `authorized_keys` then stays and is useless. Use **Remove** under SSH for repairs first to delete it too.

### Post-quantum encryption

The connection uses `mlkem768x25519-sha256` with OpenSSH 9.9 and newer, and the page says so. The key itself is Ed25519: signatures that are safe against quantum computers need OpenSSH 10.6 on both sides.

## Settings

`KLOUD_CONNECTOR_IMAGE` and `KLOUD_BUILD_HELPER_IMAGE` in the `.env` of the dashboard make servers that are added over SSH use images from another registry.

## When updates of a connector fail

Its settings say why, and show commands that bring it to the images of the dashboard. They also
repair a connector from before the images were renamed from `ashmwtech` to `axilune`. They replace
`compose.connector.yaml`, keep the old one as `compose.connector.yaml.old`, and leave the token and
all data alone.

# Spaces for other people

A space lets someone host their own apps on your servers without seeing your projects. People in a space have no role in the rest of Axilune Kloud. They create projects and apps inside the space, and every check that protects projects also protects yours from them.

## Limits

Someone with permission to manage projects creates a space with `POST /spaces` and decides:

- which servers it can use
- how much memory and CPU all its apps and databases share
- which ports it can open, or none
- under which domains it can publish, and whether its people may add domains of their own

A deployment that does not fit is refused with the amount that is left. Memory and CPU count for every app and database, with 512 MB and 1 CPU when nothing is chosen.

## Trusted friends

Choose **Trusted friend** instead of limits for someone who may use as much as they need. Their space has no limits for memory, CPU, ports or domains. You choose which servers it covers, or turn on **All of them, also ones you connect later**. Spaces that were trusted before this choice existed keep every server. You can change this at any time under **People**.

It is still a separate space: they do not see your projects, and the rules below still apply to their containers.

## Managing only some servers

**They also manage these servers** is for someone who owns or pays for a server. It needs a trusted space with chosen servers, and only a Kloud administrator can turn it on, change those servers or add people to such a space.

On the chosen servers they get the containers with their logs and terminal, metrics, storage including deleting unused volumes, addresses, updates, and the terminal of the server if its connector allows that. Apps of others there appear as containers, because a project can also have apps on other servers and use saved connections.

They cannot see other servers or what runs on them, other people, saved connections, the private network or the backups of Kloud. They also cannot remove the server from Kloud, replace its token or give anyone more access.

Whoever manages a server can read everything on it: variables, files and databases of every app there, and visitors' traffic that passes through on its way to another server. Services shared on the private network can be reached from it too. Do not give this for the server that runs the dashboard of Kloud, because it holds the keys to everything else. The form warns when that is the case.

Traffic that only one server forwards, such as a domain whose app runs at home, is accepted only from that server and not from others in the private network. Both servers need a connector of this version for that.

## What containers in a space cannot do

The server enforces these rules when it starts a container, whoever wrote the settings:

- mount folders of the server or the Docker socket, or use privileged mode, extra capabilities, host networking or devices
- reach other apps, the server itself, or private addresses such as your home network and cloud metadata
- join networks or volumes of other projects, or carry labels that Kloud trusts

A Compose file that asks for any of this is refused before it is built. `dokploy-network` is the exception: Kloud gives the app a network of its own instead, so files from Dokploy work as they are.

The internet, DNS, other containers of the same app and visitors through the proxy work normally. Commands in a Dockerfile run under the same network rules. The rules live in a small container named `kloud-guest-guard`, which uses nftables on the server.

A server needs a connector with the `restricted-v1` capability before a space can use it.

## Not limited yet

- Disk space, so one app can fill the disk of the server.
- Volumes stay on the server when an app is deleted.
- Lowering a limit does not stop what already runs. It applies at the next deployment.
- People in a space cannot connect servers or devices of their own.

An app can [move into or out of a space](MOVING.md) while it runs.

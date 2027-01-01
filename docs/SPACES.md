# Spaces for other people

A space lets someone host their own apps on your servers without seeing your projects. People in a space have no role in the rest of Kloud. They create projects and apps inside the space, and every check that protects projects also protects yours from them.

## Limits

Someone with permission to manage projects creates a space with `POST /spaces` and decides:

- which servers it can use
- how much memory and CPU all its apps and databases share
- which ports it can open, or none
- under which domains it can publish, and whether its people may add domains of their own

A deployment that does not fit is refused with the amount that is left. Memory and CPU count for every app and database, with 512 MB and 1 CPU when nothing is chosen.

## Trusted friends

Choose **Trusted friend** instead of limits for someone who may use as much as they need. Their space has no limits for memory, CPU, ports or domains, and covers every server that supports spaces, including ones you connect later. You can change this at any time under **People**.

It is still a separate space: they do not see your projects, and the rules below still apply to their containers.

## What containers in a space cannot do

The server enforces these rules when it starts a container, whoever wrote the settings:

- mount folders of the server or the Docker socket, or use privileged mode, extra capabilities, host networking or devices
- reach other apps, the server itself, or private addresses such as your home network and cloud metadata
- join networks or volumes of other projects, or carry labels that Kloud trusts

The internet, DNS, other containers of the same app and visitors through the proxy work normally. Commands in a Dockerfile run under the same network rules. The rules live in a small container named `kloud-guest-guard`, which uses nftables on the server.

A server needs a connector with the `restricted-v1` capability before a space can use it.

## Not limited yet

- Disk space, so one app can fill the disk of the server.
- Volumes stay on the server when an app is deleted.
- Lowering a limit does not stop what already runs. It applies at the next deployment.
- People in a space cannot connect servers or devices of their own.

An app can [move into or out of a space](MOVING.md) while it runs.

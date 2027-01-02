# Private connectivity and optional public listeners

## Built-in private network

**Administration / Private network** connects servers with WireGuard. Choose **Add to
network** for each one, and how it connects:

- **Other servers connect to it**: fill in its own public address. It needs UDP port 51820
  open in its provider's firewall. At least one server must be like this.
- **It connects to the others**: nothing to open. Choose this for a server at home, or for
  a VPS when everything should go through one main server.

Two servers that only connect to others reach each other through one that is open, which
then forwards their traffic and can read it, so use HTTPS or client-side encryption for
sensitive data.

- **Domains**: visitors arrive at the server that runs the service. If that one only
  connects to the others, turn on **Visitors can reach it from the internet** when its
  ports 80 and 443 are open. Otherwise they arrive at a server that can be reached. You can
  choose another server when adding the domain.
- **Shared services**: publish one address or container, such as storage at home, on a port
  of the private network. Add the Docker network `kloud-mesh` to a service and connect to
  `kloud-mesh:<port>`. S3 backup destinations accept `http://kloud-mesh:<port>`.

- **Tunnels**: give a domain or a TCP/UDP port to something Axilune Kloud did not deploy, such as
  Jellyfin or a Minecraft server at home. Kloud does not change that service.

Only what you list is reachable. Private keys stay on their server. The tunnel runs in its
own `kloud-mesh` container and does not change the host's routes or firewall. It needs a
Linux kernel with WireGuard (5.6 or newer). Set `MESH_ENABLED=false` in a connector's
`.env` to keep that server out.

### Tunnels

Open one under **Public access**. Presets fill in the usual port for Jellyfin and Minecraft.
The service can be a container, a program running directly on the server, such as an app of
PM2, or another device in that server's network.

- **On a public server** visitors go straight to the server that runs the service, and its
  own NGINX answers. Nothing passes through the dashboard or another server.
- **On a server without a public address**, such as one at home, they arrive at a public
  server that is in the private network. The home side only dials out, so nothing is opened
  on the home router.

The server that runs the service joins the private network by itself, without opening a
port, because the same containers carry the traffic within one server.

A program on the server itself may listen on `127.0.0.1` only, and the firewall does not
have to let containers in. A small `kloud-mesh-host` container on the server's own network
passes on the TCP ports you chose, and no others. Such a program sees connections from
`127.0.0.1`, so one that trusts local visitors without a password needs its own login or
the login that Kloud can put in front of a domain. UDP programs must also listen on the
address of the Docker bridge, or on all addresses.

- **Domains** go through NGINX with a free certificate, WebSockets, long streams and
  uploads of any size. Kloud makes the DNS record when the domain is in a connected
  Cloudflare account and no record for the name exists. Otherwise point it at the server
  where visitors arrive. After a failed
  certificate, Kloud waits 15 minutes before trying again. For Jellyfin, add the
  address of the `kloud-mesh` container under **Known proxies**, so it sees who connects.
- **Ports** from 1024 up are opened by a `kloud-ports` container on the public server's
  own network. Allow the port in its firewall. Adding a port does not interrupt others.
  A port that is already in use is reported on the page. Databases are opened in their own **Connect** tab.
- The service sees all visitors of a port under one address, so an IP ban would affect
  everyone. **PROXY protocol** passes on the real address over TCP, for services that
  support it, such as Paper or Velocity. Vanilla Minecraft does not.

Only people who may manage connectors can add tunnels, because a tunnel can reach any
device in that server's network.

### Cloudflare Tunnels

For a website or webhook, such as a Discord bot that receives HTTP requests, visitors can
arrive at Cloudflare instead of at your server. The server then needs no open port and no
public address, and does not have to be in the private network.

1. Connect Cloudflare under **DNS providers** or in the project's **Cloud DNS**. The token
   also needs the permission **Account / Cloudflare Tunnel / Edit**. For connections made
   before this feature existed, choose **Discover zones** once more.
2. For a Kloud service, add a domain and choose **Cloudflare Tunnel** under **Visitors
   connect through**. For anything else, choose it under **Tunnels**.

Kloud creates the tunnel and the DNS record, and never replaces a record that exists.
Removing the domain removes the record. If Cloudflare does not answer at that moment, the
server stops forwarding at once and Kloud retries the rest every minute. Cloudflare
provides HTTPS and can read the traffic. Its free certificate covers `example.com` and
`bot.example.com`, but not `a.b.example.com`. The server must be able to connect out on
port 7844. Set `CLOUDFLARED_IMAGE` in the connector to use another version of its client.

### Your laptop or phone

Under **Your devices**, add a device and scan the code or import the file in the WireGuard
app. It contains the device's private key, is shown once and is not stored by Kloud.
Shared services then answer at the address listed next to them. Other traffic of the
device does not go through Kloud. Removing the device disconnects it.

A device connects through a server with a public address. UDP port 51820 of that server
must be reachable; WireGuard does not answer anyone without a valid key.

**Share the dashboard** gives the dashboard an address inside the network. It needs a
connector on the server that runs the dashboard. Once it works, you can
[stop exposing the dashboard](INSTALL.md#keep-the-dashboard-off-the-internet).

The rest of this page covers a VPN that you run yourself, which Kloud does not manage, and
public listeners.

## Use your own VPN instead

Before cross-host database use, inventory each host's OS, access method, network
interfaces, NAT/firewall rules and overlapping private subnets. Choose and configure
a VPN appropriate to those hosts separately. Preserve management access and an
independent rollback path while changing host networking.

Record each configured private/VPN IP in the connector's **Network addresses**
settings. These values are independent of detected public addresses and DNS target
overrides. Metadata is not proof of reachability and does not change host interfaces.

Validate both directions at the actual workload boundary:

1. Verify the intended private address is reachable between the relevant hosts.
2. Bind database access to the intended private interface and restrict firewall
   access to authorized project clients. Do not open a public listener to make a
   private-connectivity test pass.
3. From an application container on another host, connect using the actual
   database client, private address, database name and app role. Verify an allowed
   query and rejection using incorrect credentials.
4. Verify an unauthorized host/container cannot connect and that a public Internet
   client cannot reach the private database port.
5. Repeat container-to-database checks after reconnecting the VPN and restarting
   the connector. A host ping alone does not validate container routing or database
   authorization. A Docker bridge is local to a host and does not span the VPN.

Kloud-managed PostgreSQL resources start on a project-local Docker network without
published host ports. That default does not expose the resource across a VPN.
Cross-host private database publication and host firewall changes must be configured
and verified separately before claiming the resource is remotely reachable.

## Generic TCP/UDP listeners

Listeners are opt-in and disabled by default. App deployers manage listeners for
assigned services. An empty source list is explicitly **Allow anyone**; a nonempty
list requires matching IPv4/IPv6 CIDRs. Invalid entries reject the complete rule.
TCP and UDP may share a numeric port. Management, VPN and HTTP proxy ports are
reserved. Actual OS binding conflicts are reported as errors.

Run the connector in the host network namespace when enabling this facility.
For a containerized Linux connector, this requires an explicitly reviewed host
network configuration. Ordinary bridged Docker port publication is not sufficient:
it may hide the source address, and dynamically configured ports are not
published automatically. Docker Desktop host networking has separate platform
requirements and is not claimed verified by loopback tests.

Set `FORWARDING_ENABLED=true` and set `FORWARDING_BIND_ADDRESSES` to a
comma-separated administrator-approved list of actual host addresses, or explicit
wildcards (`0.0.0.0` and/or `::`). These settings do not open firewall ports.
The connector advertises forwarding support only when enabled. Configure the
host firewall deliberately; the connector does not replace unrelated firewall,
VPN, SSH or Docker rules.

For the standalone `compose.connector.yaml`, set `CONNECTOR_NETWORK_MODE=host`
in the same `.env`; no additional Compose file is needed. Recreate the connector
after changing this setting. Choose an unused loopback `HEALTH_PORT` on the host.

In a service's **Listeners** tab, select an assigned container, its Docker network
and internal port, an approved public bind address, protocol, port and source
CIDRs. Review the exact mapping and source policy before enabling it. The connector
checks target ownership again and accepts source addresses at the listener socket,
before proxying traffic to the target. TCP sockets and UDP associations are bounded;
changes, removal, authorization loss or backend replacement can end connections.
Loss of API authorization/connectivity closes active listeners until a successful
sync authorizes them again. A removed deploy grant disables listeners owned by that
actor; an authorized manager may review and save them under current authority.

The desired/applied/error status is separate from application health. A listener
may bind successfully while a backend is temporarily unreachable. Failed bindings
and target-validation failures are reported; inspect backend connectivity from an
external allowed client before announcing availability.

## Public PostgreSQL

A database is private until someone with the `manage` permission opens it with
`PUT /projects/:project/databases/:id/public`. No certificate is needed: visitors
sign in with the generated username and random password, which PostgreSQL checks
with SCRAM, so the password itself is never sent. The rest of the connection is
not encrypted. `sources` can limit who may connect.

The server opens the port through a small container next to the database, so the
database itself does not restart. Without a chosen port, Kloud takes the first
free one from 5432, or from the port range of a shared space. On Docker Desktop
and for some IPv6 visitors, Docker hides the real address, so `sources` then
refuses them.

Service port forwarding and tunnels also accept PostgreSQL. A password that you
set yourself there should be long and random.

## Host acceptance checks still required

Before production enablement, exercise real external allowed and denied clients,
IPv4/IPv6 independently where configured, restricted-to-empty and empty-to-restricted
allowlist changes, TCP/UDP same-port listeners, OS conflicts, connector restart,
API/credential revocation, target-container replacement and unrelated firewall rule
preservation. Local socket tests validate proxy/CIDR behavior; they do not establish
correct source-address preservation on a particular host or Docker network.

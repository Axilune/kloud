# Wildcard domains

Point every name below a domain, such as `*.apps.example.com`, at one server once. Apps then get a random name with **Generate domain**, without a new DNS record or certificate.

Add one under **Domains > Wildcard domains**. This needs the permissions for DNS and servers.

## Why the names are unlisted

Every public certificate appears in transparency logs, which bots read to find new sites. All names below a wildcard domain share one certificate, so the logs only show `*.apps.example.com`.

Unlisted is not private. Everyone who has the link can open the site, and a name can become known through links, browser history or DNS servers.

Axilune Kloud never gets a certificate for a single name below a wildcard domain, also when the shared one is missing or has expired. HTTPS then does not work until there is a new one, and Home says so. A server also refuses HTTPS connections that ask for an unknown name or only for its IP address, because the answer would otherwise show the name of one of its sites.

## Certificates

- **Connected with Cloudflare:** Kloud proves that you own the domain with a temporary TXT record and gets the certificate from Let's Encrypt. It renews it when a third of its time is left. This runs in the dashboard, so the Cloudflare token never reaches a server.
- **Any other DNS provider:** upload a certificate for `*.apps.example.com` and replace it before it ends. Home reminds you 14 days before.

The private key is stored encrypted. A server gets it only while it receives visitors for a name below that domain.

`ACME_DIRECTORY` selects another ACME server, for example the staging server of Let's Encrypt for tests.

## Rules

- All names directly below it arrive at the chosen server. The app can run on another server if both are in the private network.
- `a.b.apps.example.com` is not covered by the certificate.
- Your own projects can always use it. A space of somebody else needs **Share**. Sites below one domain can set cookies for each other, so use a separate wildcard domain for people you do not know well.
- It can be removed once no address uses it.

Servers need a connector with the `wildcards-v1` capability.

## Checked

Issuing, renewing and a failed check run against [Pebble](https://github.com/letsencrypt/pebble), the test server of Let's Encrypt (`KLOUD_LIVE_ACME` in `wildcards.integration.test.ts`). The TXT record at a real Cloudflare account and a certificate from the real Let's Encrypt are not covered by tests.

# A login in front of an app

Every domain with HTTPS can ask visitors for a login before anything reaches the app. Turn it on with **Login** next to the domain, on the Domains tab of an app or under **Public access**. It is off by default.

- **Login page:** a page with a form. People stay logged in for 30 days. `/__kloud/logout` logs out.
- **Browser prompt:** basic auth, which also works for scripts. The app does not get the `Authorization` header then, so choose the login page for an app that uses this header itself.

Use one password for everyone, or a username and password for each person. A new password, or removing a login, ends the logins made with it.

## How it works

The server that receives the visitors runs a small container, `kloud-gate`, and NGINX asks it about every request. It keeps working while the dashboard or connector is off. If it does not answer, the domain stays closed. The domain also stays closed until it has a certificate.

- The dashboard stores a scrypt hash of each password, and only that reaches the server.
- The cookie is signed and only valid for that one name. The app never sees it.
- Ten wrong tries from one address, or 500 for one domain, stop further tries for ten minutes. Behind another proxy, all visitors count as one address.
- WebSockets and large uploads work after the login.

## Paths without a login

List paths for webhooks and other programs that cannot log in. Everything below a path is open too. On these paths, NGINX refuses addresses with unusual spellings such as `..` or `%2f`, as the app could read them as another path.

## What it does not cover

- A port that the app opens on the server itself. People reach it there without this login.
- Domains through a Cloudflare Tunnel, as those visitors do not pass NGINX. Use Cloudflare Access for them.

Servers need a connector with the `gate-v1` capability. The dashboard does not give a domain with a login to an older one, and refuses to move it there.

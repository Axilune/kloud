# Repository and registry connections

Repository deployment uses a saved, encrypted connection and an app-specific repository binding. The API resolves source credentials at dispatch; the connector supplies them only to its disposable checkout helper. Source credentials are absent from the build helper, runtime environment, saved checkout URL, and ordinary deployment configuration responses. Revoking a connection or removing/disabling its personal owner blocks future claims while leaving the serving app running.

Set a stable `PLATFORM_ENCRYPTION_KEY` in the API before creating connections, and back it up separately from PostgreSQL. Losing it makes saved source, registry, build, and runtime credentials unreadable. The application still requires one API instance for its process-local runtime broker.

## Integrations

**Integrations** lists every connection that Axilune Kloud uses: GitHub Apps and tokens, Forgejo or Gitea tokens, SSH keys, usernames with a password, and Cloudflare. Choose **Add connection**, pick a type and follow the window. Nothing is saved until the last step, except for a new SSH key, whose public half may already be on your server by then.

- Each connection shows whether it works and when it was last used or tested. When a server stops accepting one, it moves to the top with what happened and how to fix it. Replacing a token or key keeps every app connected.
- **Who can use it** is only you, chosen projects, or all projects, also new ones. Only Kloud administrators can choose the last one, and it does not include the spaces of friends. Cloudflare has no "only me", because domains are used through a project.
- People see their own connections. Administrators with **Manage all Git connections** see all of them, and can rename, test and remove those of others, but not replace their keys or share them.
- Tokens, passwords and private keys are stored encrypted and never returned. A pasted private key is read in the browser to show its public key and fingerprint, and sent to Kloud when you save it.
- An SSH key belongs to one Git server. Kloud remembers the identity of that server. If it changes, Kloud stops using the key until someone compares the old and new fingerprints and accepts the new ones.

In **Administration / Users**, Organization Administrators can grant or remove **Create Git connections** (`git.create`) independently from **Manage all Git connections** (`git.manage`). Non-administrators are denied creation by default, including existing users after migration. Organization Administrators retain all permissions. Managing connections does not itself grant creation permission. Creating a personal connection during service setup also requires deployment access to that service. Creating one in advance requires both Git permissions. Creation permission is checked again when completing GitHub setup, so removing it blocks an in-progress setup.

The person who created a personal connection can share it with projects they belong to; only they can change that list, and never to all projects. Deployers in a shared project can use every repository the connection reaches. Changing broad availability does not revoke existing explicit service repository bindings; remove those separately when access must end. No sharing setting exposes credentials, grants deployment permission, or bypasses provider repository access. Revocation blocks subsequent credential use, including queued builds. Users denied creation can still select authorized prepared or delegated connections in service setup. Repository and branch selection remain in the service's **Source** screen.

## Connect an app

Create the service record, open **Source**, and choose a setup method:

- **GitHub App installation**: choose **Add connection**, then **Create GitHub App**. Confirm the app on GitHub and install it on your personal account or the optional organization. Kloud exchanges the manifest code on the API server, encrypts the credentials, and verifies the installation before saving the connection. No App ID, installation ID, or private key needs to be copied. You can also select an authorized existing installation. Repository and branch selection happen here in service setup after installation. Each saved connection represents one installation.

- **Repository URL + personal access token**: add a PAT connection or select an authorized saved PAT. Enter `https://github.com/owner/repository` and validate access. Kloud requests that repository directly, without requiring a GitHub App, a `/user` lookup, or repository-listing permission. Select its branch after validation. Organization approval and SSO requirements still apply; a PAT does not bypass them.
- **Forgejo / Gitea access token**: enter the HTTPS provider origin, token-owner username and token. The token-owner username is used for HTTPS Git authentication. Enter a repository URL on that origin and select a branch.

Set `PUBLIC_ORIGIN` to the dashboard's externally accessible URL before creating an App. GitHub redirects to that origin, and push webhooks must be reachable there. Allow the GitHub popup and leave the connection setup page open while creating and installing the App. Setup states expire after 15 minutes per step, are bound to the signed-in user, project, and optional service, and cannot be reused after completion. The flow requests read access to repository contents and write access to repository hooks for the existing per-service automatic webhook setup. The manifest registration redirect is `PUBLIC_ORIGIN/api/git/github/manifest`; the installation setup URL is `PUBLIC_ORIGIN/api/git/github/setup`. These routes must reach the API through the dashboard proxy (which removes the `/api` prefix). No user OAuth callback is registered because this flow uses installation credentials rather than user authorization. The legacy `/api/git/github/callback` route remains compatible with pending apps. Public callbacks validate the one-use state and store an encrypted receipt; only the signed-in creator can retrieve it and complete setup. If GitHub removes the popup opener, the dashboard checks that receipt automatically and offers **Continue GitHub installation** when another window is needed.

### Paste a link

`POST /projects/:project/git-link` takes any link to a repository, including one to a branch, folder or file, and answers with how it can be deployed:

- `connection`: one of the connections that this person may use can open it. A connection that can also receive pushes is preferred, so auto-deploy works.
- `public`: everyone can read it, so it deploys without credentials. New pushes do not deploy on their own until an app or token is connected.
- `none`: nothing can open it. Git hosts answer the same way for private and missing repositories, so the message covers both, and `help` explains how to connect an app or create a token.

Connections of other people are never mentioned. Private network addresses are refused unless they are in `GIT_PROVIDER_ORIGINS`, and people without permission to add Git servers can only use github.com, gitlab.com, codeberg.org and bitbucket.org.

For self-hosted providers, an administrator must first set `GIT_PROVIDER_ORIGINS` on the API to a comma-separated list of exact trusted HTTPS origins, for example `https://git.example.com,https://forge.internal.example`. Paths, credentials, query strings and fragments are rejected. This explicit origin authorization also permits deliberately configured private-network providers; Kloud does not automatically trust arbitrary internal addresses. Removing an origin disables subsequent use. The API and checkout helper both need network and TLS access to that origin. Verify API and webhook compatibility with the installed Forgejo/Gitea version.

Personal connections retain their owner and may be reused in projects where that owner currently has access. Removing the owner from one consuming project blocks use in that project without revoking authorized uses in other teams; disabling the owner or revoking the connection blocks all uses. Users with **Manage all Git connections** can manage shared connections across projects; creating them also requires **Create Git connections**. A connection owner or shared-connection manager with deployment access can replace the delegated repository list for a service in **Connection access and revocation**. Delegation does not disclose credentials or grant permission to deploy another service. Removing a repository binding blocks future dispatches, including already queued runs.

Existing manually configured GitHub sources remain supported through compatibility mode. They retain the connector-level source credential model. Migration preserves existing repository/host approvals; only organization administrators may approve new or changed legacy repository/host pairs. App deployers may retain those exact approved sources. Selecting a scoped connection retires the app’s legacy approvals, so removing its connection ID cannot bypass delegation. Administrators can revoke an old repository/host approval through the legacy-source panel or DELETE `/projects/:project/git-connections/legacy/authorization`. Revocation blocks queued claims using that authorization. Prefer scoped connections for new apps.

## Repositories by address or SSH key

Choose **SSH key or repository address** for any Git server, without an App or provider API:

- **SSH**, such as `git@github.com:owner/repo.git`. Leave the key empty and Kloud creates one and shows its public half to register as a deploy key. You can also paste an existing private key without a passphrase. The server's SSH host key is saved when you add the connection. If it changes later, Kloud refuses to connect until you compare the new one under **Integrations**.
- **HTTPS**, such as `https://username:token@github.com/owner/repo.git`. The username and token are removed from the address and stored encrypted. Public repositories need neither.

These repositories are never deployed automatically. Start each deployment yourself. The same connection works for other repositories on that server that the key or token can read.

Servers on a private network must be listed in `GIT_PROVIDER_ORIGINS`, as `https://git.example.com` or `ssh://git.example.com:2222`.

## Repositories without a Dockerfile

When no Dockerfile is found, Kloud offers short ones for Next.js, SvelteKit, Vite and plain Node.js (including Discord bots), each for pnpm or npm. You can:

- **Use it for this service.** The file is saved in Kloud and written into the build. The repository is not changed. A `.dockerignore` from the repository still applies.
- **Commit it** to the selected branch. Kloud adds a new file and never replaces an existing one. The token or key needs write access, and only the owner of the connection can commit with it. With a GitHub App, which only has read access, the button opens GitHub with the file filled in.
- **Copy an AI prompt** for a coding agent, to write one that fits the repository.

SvelteKit needs `@sveltejs/adapter-node`. Nixpacks and Railpack are not supported.

## Choosing what to deploy

After you select a repository, Kloud reads the file list at the newest commit of the branch and offers every Compose file, Dockerfile and static site it finds, up to four folders deep. The first match is selected for you: Compose, then Dockerfile, then static. Choose another, or set **Deploy as** and the paths yourself under **Build settings**. Static generators such as Vite, Astro, Docusaurus, Eleventy and Gatsby get a suggested build command and output folder; review both. Very large repositories may only be searched at the top level. A service can change between types until its first deployment.

## Reproducible build settings

Set these repository-relative POSIX paths separately:

- **Application root** identifies the app for framework/package-manager inspection.
- **Build file** identifies the committed Dockerfile or Compose definition, relative to repository root.
- **Build context** identifies the files Docker may use. A workspace app such as `apps/web` may need context `.` to include root lockfiles and shared packages.

Build paths must remain inside the checked-out repository, including after resolving symlinks. A missing configured build file blocks deployment. Existing prebuilt-image and image-only Compose sources do not require a Dockerfile.

**Check repository** reads selected app/root package metadata and lockfile evidence at the selected branch. pnpm alone is not treated as evidence of Next.js. Review and edit the suggestion and add an appropriate `.dockerignore`. Suggestions are starting points and may require production command, adapter, platform or dependency changes. Workspace suggestions require root context. The build uses the exact commit, plus a Dockerfile saved in Kloud when you chose one.

An automatic variable reaches the build when the Dockerfile has an `ARG` line with its name. Or give a variable the type **Build** or **Build and runtime** in the app's **Variables** tab for public framework inputs such as `NEXT_PUBLIC_*` or `VITE_*`. The Dockerfile must declare the corresponding `ARG`; deploy again to change baked-in values. Compose apps pass these to every service that is built, next to the build arguments in their own file. See [what a variable is used for](VARIABLES.md#what-a-variable-is-used-for).

## Private packages and registries

Add a variable of the type **Build secret** in the **Variables** tab. For npm/pnpm private package configuration, name it `npmrc` and supply the npm configuration as its value. The committed Dockerfile must consume the mount, for example:

```dockerfile
RUN --mount=type=secret,id=npmrc,target=/root/.npmrc pnpm install --frozen-lockfile
```

Secret files exist only in the disposable helper's temporary filesystem and are passed through BuildKit secret mounts. They are not ordinary Docker build arguments. Compose builds receive the same explicit build-secret IDs through a generated build-only secret configuration; the committed Dockerfile must still declare the matching secret mount. Build secrets are not automatically installed as runtime Compose secrets.

Registry credentials support private base images and runtime pulls. Use an app-specific encrypted credential or a reusable personal/shared registry connection. Reusable registry connections also work across projects through authorized app bindings; their setup project does not limit reuse or own the saved credential. Personal owners must retain access to each consuming project. Owner disablement, removal from a consuming project, connection revocation or delegation removal blocks the corresponding subsequent use. Registry passwords are masked on normal reads. Choose one credential source per registry server. The worker uses isolated temporary Docker authentication and never alters the host's ordinary Docker login.

Output redaction covers supplied plaintext credentials and their HTTP Basic representation, including process-output chunk boundaries and dispatch-time encrypted redaction snapshots. Repository Dockerfiles remain trusted deployment code: intentionally transforming or exfiltrating a supplied secret is not prevented by redaction. Do not grant deploy permission to untrusted code authors.

## Push webhooks

Pushes deploy on their own, without adding anything to a repository by hand.

- **GitHub App:** the app itself sends Kloud the pushes of every repository it is installed on. Kloud sets this up when it makes the app. No repository gets a webhook.
- **Token, or a GitHub App that cannot send pushes yet:** Kloud adds a signed webhook to the repository at the next deployment of the app. A webhook that cannot be added never stops the deployment. The reason is shown with the app and under what needs attention, and Kloud tries again at the next deployment.

**Settings / Push deployments** has a switch for each app, **Deploy when something is pushed**. It changes at once. While it is off, Kloud ignores the pushes for that app. Deploying by hand or through the API works either way. The card also shows whether the Git server has reached Kloud.

GitHub must be able to open `PUBLIC_ORIGIN` from the internet. For an address that only works on a private network, such as `localhost` or `192.168.1.5`, Kloud says so. A GitHub App made while that was the case has no webhook.

### GitHub Apps connected before v0.1.2

GitHub has no API to subscribe an existing app to pushes, so its owner does this once. Until then, Kloud uses a webhook in each repository.

1. Deploy one app that uses the GitHub App, or turn its push switch off and on. Kloud then enters its address and secret in the GitHub App, unless the app already calls another address.
2. Open the app on GitHub with the button in **Settings / Push deployments**. Under **Webhook**, turn on **Active** and check that the URL is the one Kloud shows. Save.
3. Under **Permissions & events**, choose **Push** in the list of events. Save. The app needs read access to **Contents**, which apps made by Kloud have.

If you had to enter the URL yourself, repeat the first step so that Kloud sets the secret. From the first push that arrives this way, all repositories of the app use it. A push that arrives from the app and from a repository is deployed once, and Kloud removes its own webhook from a repository at the next deployment. Deleting an app that used a repository webhook leaves that webhook behind; remove it in the settings of the repository.

Kloud creates or updates only the hook whose callback exactly matches this app; unrelated provider hooks remain unchanged. It requests JSON push events, a signing secret, and TLS verification. Insufficient provider permission produces manual instructions instead of silently enabling polling.

For manual setup, add the displayed callback to the provider with JSON content type, push events, and the signing secret from the app webhook panel. Rotate the signing secret explicitly when needed and update the provider to match. If neither the user nor the token can manage hooks, turn off the push switch. Manual deployment remains available; polling is not added. A saved draft alone does not deploy or activate a hook. Pushes only deploy an app that was deployed before, while its switch is on.

Webhooks require a valid signature, matching canonical repository and configured branch. Delivery IDs are deduplicated and queued commits retain their exact configuration revision. GitHub and Forgejo/Gitea signature/event/delivery header variants are recognized for their configured provider. A network or organization-access failure is shown separately from webhook management availability.

### Watch paths

By default every push to the branch deploys. Under **Settings**, **Only when these files change** limits that to the files an app is made of, which helps when one repository holds several apps. Write one folder, file or pattern per line, from the top of the repository:

- `apps/api` or `apps/api/**` is everything below that folder.
- `*` and `?` stay within one folder name, so `*.md` is only the top folder and `**/*.md` is every folder.
- A line that starts with `!` leaves files out, such as `!**/*.md`, and wins over the others. With only such lines, everything else counts.
- Upper and lower case differ. Braces such as `{a,b}` are not supported; write two lines.

The Dockerfile or Compose file of the app always counts. The new paths apply from the next deployment on. Pushes that change nothing on the list are kept in the history as **Skipped**, with the files they changed. Deploying by hand ignores watch paths.

Kloud deploys when the push does not tell for sure what changed: for a new branch, a force push, a push with 1,000 or more commits, one with more commits than the message lists (Forgejo and Gitea list only a few), or one without any changed file. Forgejo and Gitea do not mark force pushes, so those go by the commits they bring. Compose apps can also set files for each service under **Only deploy a service when its files change**. That is checked afterwards, for pushes that pass the watch paths.

## Verification limits

Unit and isolated PostgreSQL tests cover URL validation, JWT signing, ownership/delegation/revocation, direct-PAT access without listing, registry reuse, suggestion evidence, watch-path diff parsing and helper credential isolation. Tests do not substitute for deploying representative private repositories and private registries with real provider credentials. Before declaring the release accepted, exercise multiple App installations, removed installation access, organization SSO failures, installed Forgejo/Gitea versions, private npm/base/runtime images, and secret absence in exported image history and retained artifacts. Public HTTPS/domain verification is documented separately.

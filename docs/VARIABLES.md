# Variable drafts

The normal editor and developer `.env` editor update the same encrypted, versioned
service draft. Saving never deploys or restarts the app. The service shows when its
saved configuration has not been deployed successfully.

## What a variable is used for

Each variable of an app that Axilune Kloud builds has a type, under **Used for**:

| Type                     | While building                      | While running |
| ------------------------ | ----------------------------------- | ------------- |
| Automatic (the default)  | If the Dockerfile asks for it       | Yes           |
| Runtime                  | No                                  | Yes           |
| Build                    | As a build argument                 | No            |
| Build and runtime        | As a build argument                 | Yes           |
| Build secret             | As a secret mount, not in the image | No            |
| Build secret and runtime | As a secret mount, not in the image | Yes           |

- With every deployment, Kloud looks for `ARG NAME` lines in the Dockerfile of that
  commit. An automatic variable with such a name becomes a build argument too. In a
  Compose app this also counts for `${NAME}` under `build.args`, and a value that the
  file sets itself stays. The **Variables** tab and the deployment log name the ones
  that were found. Any other type is your own choice, and Kloud leaves it alone.
  This needs an updated connector.
- A Dockerfile reads a build argument only after an `ARG NAME` line, below the
  `FROM` of the stage that needs it. The deployment log names variables that no
  Dockerfile uses.
- Build arguments can end up in the image and its history, and names starting with
  `NEXT_PUBLIC_` or `VITE_` in the browser. That is also true for automatic ones: choose
  Runtime to keep one out of the build. Use a build secret for passwords:
  `RUN --mount=type=secret,id=NAME ...` finds it in `/run/secrets/NAME`.
- In a Compose app, every service that is built gets the build arguments, and the
  file can use them as `${NAME}` under `build`. This needs an updated connector.
- A changed build value needs a new deployment. See [below](#restarting-with-new-variables).
- Build arguments and build secrets from before this existed are shown here too.

In developer mode, a comment right above a variable says its type, so that a pasted
document brings its types along. Everywhere else these are ordinary comments:

```sh
# kloud: build, runtime
NEXT_PUBLIC_API_URL=https://api.example.com
# kloud: build secret
NPM_TOKEN=...
```

The words are `automatic`, `runtime`, `build`, `build, runtime`, `build secret` and
`build secret, runtime`. A variable without such a comment keeps the type it has, and
a new one is automatic. Other comments mean nothing to Kloud. The **Type comments**
switch turns them off: Kloud then neither writes nor reads them.

## Restarting with new variables

**Save and restart** in the **Variables** tab uses the new values without building again.
The app keeps the version that is running, and starts anew the same way as with a
deployment. After **Only save**, the **Overview** has a button for it too.

It is offered if all of this is true:

- No variable of the app is used while building. That means the types with **Build**, and
  automatic ones that the Dockerfile asked for. If Kloud does not know what it asked for,
  such as after an older deployment, automatic ones count as used. Choose Runtime for them,
  or deploy once.
- Only variables changed since the running version. Anything else needs a deployment.
- In a pasted Compose file, no variable is part of an `image:` line.
- No deployment of the app is waiting or running.

Variables that the project shares with the app count for all of this too.

The plain **Restart** of an app keeps the variables that it was started with.

## Variables shared by a project

The **Variables** tab of a project holds values that several of its apps need. Only
administrators of the project see and change it, and they choose for each variable which
apps get it.

- An app gets them with its next deployment or restart with new variables. Changing one
  deploys nothing. Each app that gets it shows that it has changes which are not live.
- If an app has a variable with the same name, its own value wins.
- They have the same types as the variables of an app, and a Compose file has to pass them
  on in the same way.
- Every deployment keeps the values it got, encrypted. Going back to an earlier version
  brings those back, and not the ones of now.
- Values are stored encrypted. The list hides them, unless **Hide the value in this list**
  is off. Whoever can deploy an app can always read what that app gets.
- An app that moves to another project takes a copy along as variables of its own.
- Sites made of uploaded files read no variables, so they cannot be chosen.

## Editing

Normal editing is available with service deployment/configuration authority. Existing
values appear masked; keeping a mask preserves its saved value, and removing a row
removes the key only after the save review. **Show** fetches one saved value, so a part
of it can be changed, and needs the same permission as developer mode. Developer mode first loads complete
plaintext and requires the separate **Reveal service secrets** permission. Project
and organization administrators can delegate that capability through service grants.
Ordinary app deployment access does not grant reveal. Loading plaintext is explicit;
responses are not cacheable. A literal `********` value in a complete developer
submission remains literal and is not interpreted as a mask.

The save review lists added, changed and removed key names without exposing their
values. Cancel leaves the saved draft unchanged. Concurrent/stale edits return a
conflict and must be reloaded instead of overwriting a newer revision.

## `.env` grammar

- Each assignment is `KEY=value`; keys match `[A-Za-z_][A-Za-z0-9_]*`.
- Blank lines and lines beginning with `#` after indentation are ignored.
- Unquoted values keep literal dollar signs and `#` within a word. Whitespace
  followed by `#` starts an inline comment. Trailing whitespace is removed.
- Single-quoted values are literal and may span lines. They do not interpret
  escape sequences.
- Double-quoted values may span lines and support JSON escapes for quotes,
  backslashes, newlines, carriage returns, tabs, backspace, form feed and
  four-digit Unicode sequences.
- After a closing quote, only whitespace and an optional comment are permitted.
- Dollar signs, `${NAME}`, command substitutions and backticks are never expanded
  or executed. `export`, shell commands and interpolation syntax are not evaluated.
- Duplicate keys, invalid keys, unsupported escapes and unterminated quotes reject
  the entire document with a line-specific error. Individual values are bounded
  to 16,384 characters and the document to 512,000 characters.

The developer document is a full replacement, including deletion of omitted keys.
Switching editor modes preserves values. Public build arguments must be declared
with `ARG` in the committed Dockerfile and can appear in image metadata/browser
bundles. Private dependency credentials belong in build secrets or scoped registry
connections; suggestions reference secret mounts rather than credential literals.

## Compose apps

A service only gets the variables that its file passes on. Either list them, where `${NAME}` is the
value from the **Variables** tab:

```yaml
environment:
  API_KEY: ${API_KEY}
```

Or write `env_file: .env` to give the service all of them, except those that are only for the build.
Kloud fills that file itself, as Dokploy does, so it does not have to be in Git. It counts next to
the Compose file and in the folder the app is built from. If Git has a `.env` there too, both are
read and the values in Kloud win. A value under `environment:` wins over both.

Other names, such as `env_file: api.env`, are files of the repository. In a shared space nothing
outside the repository can be read, and a path cannot contain a variable.

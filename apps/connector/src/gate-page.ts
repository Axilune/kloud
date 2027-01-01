const escape = (text: string) =>
  text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`)
/** One file without anything to load, as nothing else of the site is open. */
export function loginPage({
  host,
  names,
  next,
  username = '',
  error,
  note,
}: {
  host: string
  names: boolean
  next: string
  username?: string
  error?: string
  note?: string
}) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Log in to ${escape(host)}</title>
<style>
:root { color-scheme: dark; }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 24px 16px; background: #0c0d0e; color: #f4f4f5; font: 14px/1.5 system-ui, sans-serif; }
main { width: 100%; max-width: 360px; padding: 24px; border: 1px solid #2c2f33; border-radius: 12px; background: #16181a; }
h1 { margin: 0; font-size: 18px; line-height: 1.3; }
p { margin: 4px 0 0; color: #a5a9ae; overflow-wrap: anywhere; }
label { display: block; margin: 16px 0 8px; font-weight: 600; }
input { width: 100%; height: 44px; padding: 0 12px; border: 1px solid #3a3e43; border-radius: 8px; background: #0c0d0e; color: inherit; font: inherit; font-size: 16px; }
button { width: 100%; height: 44px; margin-top: 24px; border: 0; border-radius: 8px; background: #7cc0ff; color: #0c0d0e; font: inherit; font-weight: 600; cursor: pointer; }
button:hover { background: #98cdff; }
:focus-visible { outline: 3px solid #7cc0ff80; outline-offset: 1px; }
.error { margin-top: 16px; color: #ff9b85; }
</style>
</head>
<body>
<main>
<h1>Log in</h1>
<p>${note ? escape(note) : `To open ${escape(host)}`}</p>
${error ? `<p class="error" role="alert">${escape(error)}</p>` : ''}
<form method="post" action="/__kloud/login">
<input type="hidden" name="next" value="${escape(next)}">
${names ? `<label for="username">Username</label>\n<input id="username" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required value="${escape(username)}"${username ? '' : ' autofocus'}>` : ''}
<label for="password">Password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required${names && !username ? '' : ' autofocus'}>
<button>Log in</button>
</form>
</main>
</body>
</html>`
}

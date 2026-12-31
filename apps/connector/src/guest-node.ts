/**
 * Keeps the containers of shared spaces away from this server, its network and
 * other containers. Runs in a container that uses the network of the server.
 */
import { execFile } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

/** Bridges of shared spaces start with this; no other Kloud network does. */
export const guestBridge = 'kg'
const own = 'iifname "kg*"'

/**
 * A dropped packet stays dropped, whatever the rules of Docker say, and a table
 * of our own survives when Docker rewrites its rules.
 */
export function guestRules(bridges: string[]) {
  const same = bridges.length
    ? `    iifname . oifname { ${bridges.map((name) => `"${name}" . "${name}"`).join(', ')} } accept\n`
    : ''
  return `table inet kloud_guest
delete table inet kloud_guest
table inet kloud_guest {
  chain forward {
    type filter hook forward priority -10; policy accept;
    iifname != "kg*" accept
    ct state established,related accept
${same}    ct status dnat meta l4proto tcp ct original proto-dst { 80, 443 } accept
    meta l4proto { tcp, udp } th dport 53 accept
    ip daddr { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.0.0.0/24, 192.168.0.0/16, 198.18.0.0/15, 224.0.0.0/3 } drop
    ip6 daddr != 2000::/3 drop
  }
  chain input {
    type filter hook input priority -10; policy accept;
    ${own} ct state established,related accept
    ${own} meta l4proto { tcp, udp } th dport 53 accept
    ${own} drop
  }
}
`
}
async function apply() {
  const bridges = (await readdir('/sys/class/net'))
    .filter((name) => /^kg[a-f0-9]{12}$/.test(name))
    .sort()
  const rules = guestRules(bridges)
  await new Promise<void>((resolve, reject) => {
    const child = execFile('nft', ['-f', '-'], (error, _, stderr) =>
      error ? reject(new Error(stderr || error.message)) : resolve(),
    )
    child.stdin!.end(rules)
  })
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv[2] === 'once') await apply()
  else {
    for (const name of ['SIGTERM', 'SIGINT'] as const)
      process.once(name, () => process.exit(0))
    for (;;) {
      await apply().catch((error) =>
        console.error('Shared space rules:', error.message),
      )
      await delay(5000)
    }
  }
}

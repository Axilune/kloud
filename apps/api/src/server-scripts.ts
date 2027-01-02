/** What Kloud runs on a server that it adds over SSH. All of it is shown first. */
import { z } from 'zod'
import { quote } from './ssh.js'

/** Where everything of Kloud goes on a new server. */
export const defaultFolder = '/data/kloud'
export const folderSchema = z
  .string()
  .trim()
  .max(200)
  .transform((value) => value.replace(/\/+$/, ''))
  .refine(
    (value) =>
      /^(?:\/[A-Za-z0-9_][A-Za-z0-9._-]*)+$/.test(value) &&
      !value.includes('..'),
    'Enter a full path such as /data/kloud, with letters, digits, dots and dashes',
  )
  .refine(
    (value) =>
      !/^\/(?:bin|boot|dev|etc|lib\w*|lost\+found|proc|run|sbin|snap|sys|tmp|usr)(?:\/|$)/.test(
        value,
      ) &&
      !/^\/(?:data|home|media|mnt|opt|root|srv|var)$/.test(value) &&
      !/^\/var\/(?:lib|log|run|tmp|cache|spool)$/.test(value) &&
      !/^\/var\/(?:run|tmp|lib\/docker)(?:\/|$)/.test(value),
    'This folder belongs to the system. Use one of its own, such as /data/kloud',
  )

const list = (text: string | undefined) =>
  (text ?? '').split(' ').filter(Boolean)
const number = (text: string | undefined) =>
  text && /^\d+$/.test(text) ? Number(text) : null
/** Docker Compose 2.23.1 is the first that understands the file. */
export function composeWorks(version: string) {
  const [major = 0, minor = 0, patch = 0] = version
    .replace(/^v/, '')
    .split(/[.+-]/)
    .map(Number)
  return (
    major > 2 || (major === 2 && (minor > 23 || (minor === 23 && patch >= 1)))
  )
}
export type Look = ReturnType<typeof parseLook>
export const lookScript = (folder: string, api: string) => `
folder=${quote(folder)}; api=${quote(api)}
say() { printf '%s=%s\\n' "$1" "$(printf '%s' "$2" | tr '\\n' ' ')"; }
[ -r /etc/os-release ] && . /etc/os-release
say os "\${PRETTY_NAME:-$(uname -s)}"; say id "\${ID:-}"; say like "\${ID_LIKE:-}"
say kernel "$(uname -sr)"; say arch "$(uname -m)"; say name "$(hostname 2>/dev/null || uname -n)"
say cpus "$(nproc 2>/dev/null || grep -c ^processor /proc/cpuinfo)"
say memory "$(awk '/^MemTotal/{print $2}' /proc/meminfo)"
say user "$(id -un)"; say uid "$(id -u)"
command -v sudo >/dev/null 2>&1 && say sudo yes && sudo -n true 2>/dev/null && say sudofree yes
command -v su >/dev/null 2>&1 && say su yes
disk=$folder
while [ ! -d "$disk" ]; do disk=\${disk%/*}; [ -n "$disk" ] || disk=/; done
say disk "$(df -Pk "$disk" | awk 'NR==2{print $2, $4}')"
[ -n "$(ls -A "$folder" 2>/dev/null)" ] && say filled yes
if command -v ss >/dev/null 2>&1; then
  for port in 80 443; do
    found=$(ss -H -ltnp "sport = :$port" 2>/dev/null | head -n 1)
    [ -n "$found" ] && say "port$port" "$(printf '%s' "$found" | sed -n 's/.*(("\\([^"]*\\)".*/\\1/p') used"
  done
fi
if command -v docker >/dev/null 2>&1; then
  say docker installed
  server=$(docker version --format '{{.Server.Version}}' 2>&1) && say dockerversion "$server" || say dockererror "$server"
  say compose "$(docker compose version --short 2>/dev/null)"
  docker info --format '{{.OperatingSystem}} {{.OSType}}' 2>/dev/null | grep -qi 'podman' && say podman yes
  say connector "$(docker ps -a --filter label=com.docker.compose.service=connector --filter label=kloud.internal=true --format '{{.Label "com.docker.compose.project.working_dir"}}' 2>/dev/null | head -n 1)"
  docker ps -a --format '{{.Names}}' 2>/dev/null | grep -q '^coolify' && say coolify yes
  docker ps -a --format '{{.Names}}' 2>/dev/null | grep -q '^dokploy' && say dokploy yes
fi
if command -v curl >/dev/null 2>&1; then say reach "$(curl -s -o /dev/null -m 10 -w '%{http_code}' "$api/health")"
elif command -v wget >/dev/null 2>&1; then wget -q -T 10 -t 1 -O /dev/null "$api/health" && say reach 200 || say reach 000
fi
`
export function parseLook(out: string) {
  const found: Record<string, string> = {}
  for (const line of out.split('\n')) {
    const at = line.indexOf('=')
    if (at > 0 && /^[a-z0-9]+$/.test(line.slice(0, at)))
      found[line.slice(0, at)] = line
        .slice(at + 1)
        .trim()
        .slice(0, 300)
  }
  const [total, free] = list(found.disk)
  const family = [found.id ?? '', ...list(found.like)]
  const port = (text: string | undefined) =>
    text ? text.replace(/ ?used$/, '') || 'another program' : null
  return {
    os: found.os || 'Unknown system',
    id: found.id ?? '',
    name: found.name ?? '',
    kernel: found.kernel ?? '',
    arch: found.arch ?? '',
    cpus: number(found.cpus),
    memory: (number(found.memory) ?? 0) * 1024,
    disk: {
      total: (number(total) ?? 0) * 1024,
      free: (number(free) ?? 0) * 1024,
    },
    user: found.user ?? '',
    is_root: found.uid === '0',
    sudo: !!found.sudo,
    sudo_free: !!found.sudofree,
    su: !!found.su,
    folder_filled: !!found.filled,
    ports: { '80': port(found.port80), '443': port(found.port443) },
    docker: {
      installed: !!found.docker,
      version: found.dockerversion || null,
      error: found.dockererror || null,
      compose: found.compose || null,
      compose_ok: !!found.compose && composeWorks(found.compose),
      podman: !!found.podman,
      // The script of Docker itself only knows these.
      can_install: family.some((item) =>
        ['debian', 'ubuntu', 'raspbian', 'fedora', 'centos', 'rhel'].includes(
          item,
        ),
      ),
    },
    connector: found.connector || null,
    coolify: !!found.coolify,
    dokploy: !!found.dokploy,
    // Null where the server has neither curl nor wget.
    reaches: found.reach === undefined ? null : found.reach === '200',
  }
}

export const dockerCommands = [
  'curl -fsSL https://get.docker.com -o get-docker.sh',
  'sh get-docker.sh',
  'systemctl enable --now docker',
]
export const installDocker = `
set -e
export DEBIAN_FRONTEND=noninteractive
place=$(mktemp -d); cd "$place"
echo 'Downloading the installer of Docker'
if command -v curl >/dev/null 2>&1; then curl -fsSL https://get.docker.com -o get-docker.sh
elif command -v wget >/dev/null 2>&1; then wget -qO get-docker.sh https://get.docker.com
else echo 'This server has neither curl nor wget'; exit 1; fi
sh get-docker.sh 2>&1
cd /; rm -rf "$place"
if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then systemctl enable --now docker 2>&1; else service docker start 2>&1; fi
`
export const startDocker = `
if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then systemctl enable --now docker 2>&1; else service docker start 2>&1; fi
for try in 1 2 3 4 5 6 7 8 9 10; do docker version >/dev/null 2>&1 && exit 0; sleep 1; done
echo 'Docker did not start'; exit 1
`

export interface Install {
  folder: string
  api: string
  token: string
  /** The images of this dashboard, such as 0.1.0 or edge. Null for the newest release. */
  release: string | null
  compose: string
  origin: string
}
/** The settings of a connector that keeps all its files in one folder. */
export const settings = ({
  folder,
  api,
  token,
  release,
}: Omit<Install, 'compose' | 'origin'>) =>
  [
    `API_URL=${api}`,
    `CONNECTOR_TOKEN=${token}`,
    ...(release ? [`KLOUD_VERSION=${release}`] : []),
    // For installations that take the images from a registry of their own.
    ...(process.env.KLOUD_CONNECTOR_IMAGE
      ? [`CONNECTOR_IMAGE=${process.env.KLOUD_CONNECTOR_IMAGE}`]
      : []),
    ...(process.env.KLOUD_BUILD_HELPER_IMAGE
      ? [`DEPLOYMENTS_HELPER_IMAGE=${process.env.KLOUD_BUILD_HELPER_IMAGE}`]
      : []),
    `DEPLOYMENTS_DIR=${folder}/deployments`,
    `BACKUP_DISK_ROOT=${folder}/backups`,
    `BACKUP_STAGING_ROOT=${folder}/database-staging`,
  ].join('\n')
/** The same by hand, for people who rather do it themselves. */
export const installCommands = (install: Omit<Install, 'compose'>) =>
  [
    `mkdir -p ${install.folder} && cd ${install.folder}`,
    `curl -fsSL ${install.origin}/install/compose.connector.yaml -o compose.connector.yaml`,
    `(umask 077; cat > .env) <<'END'\n${settings(install)}\nEND`,
    'docker compose -f compose.connector.yaml up -d',
  ].join('\n')
export const installScript = (install: Install) => `
set -e
mkdir -p ${install.folder}
cd ${install.folder}
if [ -e compose.connector.yaml ] && [ ! -e .kloud-adding ]; then echo 'There is a connector in this folder already'; exit 1; fi
touch .kloud-adding
cat > compose.connector.yaml <<'KLOUD_END_OF_FILE'
${install.compose}
KLOUD_END_OF_FILE
rm -f .env
(umask 077; cat > .env) <<'KLOUD_END_OF_FILE'
${settings(install)}
KLOUD_END_OF_FILE
echo 'Downloading and starting the connector'
docker compose --progress plain -f compose.connector.yaml up -d 2>&1
rm -f .kloud-adding
`
export const connectorLog = (folder: string) => `
cd ${folder} && docker compose -f compose.connector.yaml logs --no-color --no-log-prefix --tail 15 connector 2>&1
`
/** Takes back what the installation did. Docker stays. */
export const uninstallScript = (folder: string) => `
cd ${folder} 2>/dev/null || exit 0
[ -e compose.connector.yaml ] && docker compose -f compose.connector.yaml down --timeout 10 2>&1
rm -f .env .kloud-adding compose.connector.yaml
cd / && rmdir ${folder}/deployments ${folder}/backups ${folder}/database-staging ${folder} 2>/dev/null
[ -e ${folder} ] && echo kept
exit 0
`
export const repairScript = `
found=$(docker ps -a --quiet --latest --filter label=com.docker.compose.service=connector --filter label=kloud.internal=true)
[ -n "$found" ] || { echo 'There is no connector on this server any more'; exit 1; }
folder=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$found")
file=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$found")
cd "$folder" || exit 1
echo "Starting the connector in $folder again"
docker compose --progress plain -f "$file" up -d 2>&1 || exit 1
docker compose --progress plain -f "$file" restart connector 2>&1
sleep 3
docker compose -f "$file" logs --no-color --no-log-prefix --since 10s --tail 15 connector 2>&1
`

export const keyUser = 'kloud'
/**
 * Lets a key of Kloud log in as root. Where root may not log in at all, a user
 * with the same rights does.
 */
export const addKeyScript = (line: string, mark: string) => `
set -e
line=${quote(line)}; mark=${quote(mark)}
settings=$(sshd -T -C user=root,host=localhost,addr=127.0.0.1 2>/dev/null || true)
case "$(printf '%s\\n' "$settings" | awk '$1=="permitrootlogin"{print $2}')" in
  no | forced-commands-only) user=${keyUser} ;;
  *) user=root ;;
esac
if [ "$(printf '%s\\n' "$settings" | awk '$1=="pubkeyauthentication"{print $2}')" = no ]; then echo 'The SSH server does not accept keys'; exit 1; fi
if [ "$user" != root ] && ! id "$user" >/dev/null 2>&1; then
  if command -v useradd >/dev/null 2>&1; then useradd -m -s /bin/sh "$user"; usermod -p '*' "$user"
  else adduser -D -s /bin/sh "$user"; echo "$user:*" | chpasswd -e; fi
  command -v sudo >/dev/null 2>&1 || { echo 'This needs sudo on the server'; exit 1; }
  printf '%s ALL=(ALL) NOPASSWD: ALL\\n' "$user" > "/etc/sudoers.d/$user"
  chmod 440 "/etc/sudoers.d/$user"
  visudo -cf "/etc/sudoers.d/$user" >/dev/null || { rm -f "/etc/sudoers.d/$user"; exit 1; }
  echo made-user
fi
home=$(awk -F: -v user="$user" '$1==user{print $6}' /etc/passwd)
group=$(id -gn "$user")
keys="$home/.ssh/authorized_keys"
mkdir -p "$home/.ssh"; chmod 700 "$home/.ssh"; touch "$keys"; chmod 600 "$keys"
chown "$user:$group" "$home/.ssh" "$keys"
if [ -s "$keys" ] && [ -n "$(tail -c 1 "$keys")" ]; then echo >> "$keys"; fi
printf '%s\\n' "$line" >> "$keys"
command -v restorecon >/dev/null 2>&1 && restorecon -R "$home/.ssh" >/dev/null 2>&1 || true
echo "user=$user"
`
/** Only removes the line of this key, and the user if Kloud made it. */
export const removeKeyScript = (mark: string, user: string, made: boolean) => `
user=${quote(user)}; mark=${quote(mark)}
home=$(awk -F: -v user="$user" '$1==user{print $6}' /etc/passwd)
keys="$home/.ssh/authorized_keys"
if [ -f "$keys" ]; then
  rest=$(mktemp) && { grep -vF "$mark" "$keys" > "$rest" || true; } && cat "$rest" > "$keys"; rm -f "$rest"
  ! grep -qF "$mark" "$keys" || { echo 'The key is still there'; exit 1; }
fi
${
  made && user === keyUser
    ? `rm -f /etc/sudoers.d/${keyUser}
{ userdel -r ${keyUser} || userdel -rf ${keyUser} || deluser --remove-home ${keyUser}; } >/dev/null 2>&1
exit 0`
    : ''
}
`

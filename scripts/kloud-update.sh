#!/bin/sh
# Brings a Kloud Compose project to another release, and back if that one does
# not start. Runs on the server itself, with the Docker socket.
#
#   start [version]  begins an update in a container of its own, so that it
#                    survives the replacement of whoever started it
#   status           prints "<version> <working|done|back|failed> <text>"
#   watch            used by the dashboard: takes requests from a volume
#   run              the update itself, only inside that container
#
# Only a release number can be asked for from outside. The image names, the
# Compose files and the folder are those of the running installation.
set -eu

part="${KLOUD_UPDATE_PART:-connector}"
project="${KLOUD_UPDATE_PROJECT:?Set the Compose project name}"
case "$part" in dashboard) main=api ;; connector) main=connector ;; *) exit 2 ;; esac
case "$project" in [!a-z0-9]* | *[!a-z0-9_-]*) echo 'Invalid Compose project name' >&2; exit 2 ;; esac
socket="${DOCKER_SOCKET:-/var/run/docker.sock}"
export DOCKER_HOST="unix://$socket"
helper="kloud-update-$part-$project"

running() {
  docker ps --all --quiet --latest \
    --filter "label=com.docker.compose.project=$project" \
    --filter "label=com.docker.compose.service=$main" \
    --filter 'label=com.docker.compose.oneoff=False'
}
label() { docker inspect --format "{{index .Config.Labels \"com.docker.compose.project.$1\"}}" "$2"; }
is_release() { printf '%s' "$1" | grep -Eq '^[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}$'; }
# The tag that runs now, such as 0.1.0 or latest.
tag_of() { case "${1##*/}" in *:*) printf '%s' "${1##*:}" ;; *) printf latest ;; esac; }

possible() {
  container=$(running)
  [ -n "$container" ] || { echo 'Kloud was not started with Docker Compose'; return 1; }
  directory=$(label working_dir "$container")
  files=$(label config_files "$container")
  case "$directory" in /*) ;; *) echo 'This only works on Linux'; return 1 ;; esac
  old_ifs=$IFS
  IFS=,
  for file in $files; do
    case "$file" in
      "$directory"/*) ;;
      *) IFS=$old_ifs; echo 'A Compose file is in another folder'; return 1 ;;
    esac
  done
  IFS=$old_ifs
  case "$(docker inspect --format '{{.Config.Image}}' "$container")" in
    *@*) echo 'The image is fixed to one build'; return 1 ;;
  esac
}

start() {
  version="${1:-}"
  possible >&2 || return 1
  if [ -n "$version" ]; then
    is_release "$version" || { echo 'This is not a release number' >&2; return 1; }
    current=$(tag_of "$(docker inspect --format '{{.Config.Image}}' "$container")")
    if is_release "$current" && [ "$(printf '%s\n%s\n' "$current" "$version" | sort -V | tail -n 1)" != "$version" ]; then
      echo "Version $version is older than $current" >&2
      return 1
    fi
  fi
  if docker inspect --type container "$helper" >/dev/null 2>&1; then
    [ "$(docker inspect --format '{{.State.Running}}' "$helper")" != true ] || return 0
    docker rm "$helper" >/dev/null
  fi
  # After a power cut in the middle, it starts again and goes back.
  docker run --detach --init --name "$helper" --label kloud.internal=true \
    --restart on-failure:3 --log-opt max-size=1m --log-opt max-file=1 \
    --mount "type=bind,src=$socket,dst=/var/run/docker.sock" \
    --mount "type=bind,src=$directory,dst=$directory" \
    --workdir "$directory" \
    --env "KLOUD_UPDATE_PART=$part" \
    --env "KLOUD_UPDATE_PROJECT=$project" \
    --env "KLOUD_UPDATE_TO=$version" \
    "${KLOUD_UPDATER_IMAGE:-docker:29-cli}" sh -c "$(cat "$0")" kloud-update run >/dev/null
}

status() {
  docker logs --tail 200 "$helper" 2>/dev/null | sed -n 's/^@ //p' | tail -n 1
}

watch() {
  # Requests come from the dashboard, which cannot write to the other folder.
  requests=/var/lib/kloud-requests
  state=/var/lib/kloud-updates
  while :; do
    reason=$(possible) && reason=ready || true
    printf '%s\n' "$reason" >"$state/ready.new" && mv "$state/ready.new" "$state/ready"
    if [ -f "$requests/request" ]; then
      id='' wanted=''
      read -r id wanted <"$requests/request" || true
      if [ -n "$id" ] && [ "$id" != "$(cat "$state/taken" 2>/dev/null)" ]; then
        printf '%s\n' "$id" >"$state/taken"
        rm -f "$state/refused"
        if ! start "$wanted" 2>"$state/error"; then
          printf '%s failed %s\n' "$wanted" "$(tail -n 1 "$state/error")" >"$state/refused"
        fi
      fi
    fi
    { cat "$state/refused" 2>/dev/null || status; } >"$state/state.new" && mv "$state/state.new" "$state/state"
    docker logs --tail 60 "$helper" >"$state/log.new" 2>&1 && mv "$state/log.new" "$state/log" || true
    sleep 3
  done
}

# ---- Everything below runs in the separate container. ----
say() { printf '@ %s %s %s\n' "${version:-latest}" "$1" "$2"; }
sql() { docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U kloud -d postgres -qAt -c "$1"; }
disconnect="SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('kloud','kloud_before_update') AND pid<>pg_backend_pid()"
saved=.kloud-update
# The log is for a person to read, so it leaves out every step of Compose.
export COMPOSE_PROGRESS=quiet

go_back() {
  echo 'Going back to the version from before'
  if [ -f "$saved/compose" ]; then cat "$saved/compose" >"$compose"; fi
  if [ -f "$saved/env" ]; then cat "$saved/env" >.env; else rm -f .env; fi
  if [ -f "$saved/database" ]; then
    docker compose stop api website || true
    docker compose up -d --wait --wait-timeout 120 postgres || return 1
    if [ "$(sql "SELECT count(*) FROM pg_database WHERE datname='kloud_before_update'")" = 1 ]; then
      sql "$disconnect" >/dev/null || return 1
      sql 'DROP DATABASE IF EXISTS kloud WITH (FORCE)' || return 1
      sql 'ALTER DATABASE kloud_before_update RENAME TO kloud' || return 1
    fi
  fi
  docker compose up -d --wait --wait-timeout 300 || return 1
  rm -rf "$saved"
}

run() {
  version="${KLOUD_UPDATE_TO:-}"
  container=$(running)
  if [ -d "$saved" ]; then
    compose=$(cat "$saved/name")
    COMPOSE_FILE=$(cat "$saved/files")
    export COMPOSE_FILE COMPOSE_PROJECT_NAME="$project"
    say working 'The update was interrupted. Going back'
    if go_back; then say back 'The update was interrupted, for example by a restart of the server.'
    else say failed 'The update was interrupted, and the version from before did not start.'; fi
    return 0
  fi
  files=$(label config_files "$container")
  COMPOSE_FILE=$(printf '%s' "$files" | tr , :)
  export COMPOSE_FILE COMPOSE_PROJECT_NAME="$project"
  compose="${files%%,*}"
  before=$(docker inspect --format '{{.Config.Image}}' "$container")
  before_id=$(docker inspect --format '{{.Image}}' "$container")
  image="${before%:*}:${version:-$(tag_of "$before")}"

  say working 'Downloading'
  if ! docker pull -q "$image"; then
    say failed 'It could not be downloaded. Nothing was changed.'
    return 0
  fi
  after_id=$(docker image inspect --format '{{.Id}}' "$image")
  if [ -z "$version" ] && [ "$before_id" = "$after_id" ]; then
    say done 'Nothing newer'
    return 0
  fi

  mkdir "$saved"
  chmod 700 "$saved"
  printf '%s' "$compose" >"$saved/name"
  printf '%s' "$COMPOSE_FILE" >"$saved/files"
  cat "$compose" >"$saved/compose"
  if [ -f .env ]; then cat .env >"$saved/env"; fi
  # The Compose file belongs to the release, unless a person changed it.
  shipped() { docker run --rm --network none --entrypoint cat "$1" "/app/compose.$part.yaml"; }
  if shipped "$before_id" >"$saved/shipped" 2>/dev/null && cmp -s "$saved/shipped" "$compose"; then
    if shipped "$image" >"$saved/next" 2>/dev/null && [ -s "$saved/next" ]; then cat "$saved/next" >"$compose"; fi
  else
    echo "$compose was changed by hand, so it stays as it is"
  fi
  if [ -n "$version" ]; then
    # Saved, so that starting Kloud by hand later uses the same version.
    umask 077
    if [ -f .env ]; then sed "s/^KLOUD_VERSION=.*/KLOUD_VERSION=$version/" .env; fi >"$saved/new-env"
    if ! grep -q '^KLOUD_VERSION=' "$saved/new-env"; then
      [ ! -s "$saved/new-env" ] || [ -z "$(tail -c 1 "$saved/new-env")" ] || echo >>"$saved/new-env"
      echo "KLOUD_VERSION=$version" >>"$saved/new-env"
    fi
    cat "$saved/new-env" >.env
  fi

  if replace; then
    rm -rf "$saved"
    say done 'Updated'
    tidy || true
  else
    docker compose ps --all || true
    docker compose logs --no-color --tail 25 $logs_of || true
    say working 'The new version did not start. Going back'
    if go_back; then say back 'The new version did not start, so the one from before runs again.'
    else say failed 'The new version did not start, and the one from before did not either.'; fi
  fi
}
replace() {
  logs_of=$main
  docker compose pull -q || return 1
  if [ "$part" = connector ]; then
    say working 'Restarting'
    helper_image=$(docker compose config | sed -n 's/^ *DEPLOYMENTS_HELPER_IMAGE: *//p' | tr -d '"' | head -n 1)
    [ -z "$helper_image" ] || docker pull -q "$helper_image" || return 1
  else
    logs_of='migrate api'
    say working 'Saving the database'
    # Nothing may change between this copy and the new version.
    docker compose stop api website || return 1
    sql "$disconnect" >/dev/null || return 1
    sql 'DROP DATABASE IF EXISTS kloud_before_update WITH (FORCE)' || return 1
    sql 'CREATE DATABASE kloud_before_update TEMPLATE kloud' || return 1
    : >"$saved/database"
    say working 'Restarting'
  fi
  docker compose up -d --wait --wait-timeout 300
}
# Keeps this version and the one from before.
tidy() {
  [ -n "$version" ] || return 0
  keep=$(tag_of "$before")
  base="${before%:*}"
  base="${base%"$main"}"
  if [ "$part" = connector ]; then names='connector build-helper'; else names='api website'; fi
  for name in $names; do
    docker image ls --format '{{.Repository}}:{{.Tag}}' "$base$name" |
      while read -r item; do
        case "$item" in
          *:"$version" | *:"$keep" | *:'<none>') ;;
          *) docker image rm "$item" >/dev/null 2>&1 || true ;;
        esac
      done
  done
}

case "${1:-start}" in
  start) start "${2:-}" ;;
  status) status ;;
  watch) watch ;;
  run) run ;;
  *) exit 2 ;;
esac

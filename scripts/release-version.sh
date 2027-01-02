#!/usr/bin/env bash
# Decides whether a run of the "Publish images" workflow is a release. Prints
# its number, or nothing. Fails if a release was meant but cannot be made.
#
#   EVENT          push or workflow_dispatch
#   MESSAGE        message of the newest pushed commit. Anyone who can commit
#                  writes it, so it is only ever compared
#   INPUT_VERSION  number entered by hand
#   ON_DEFAULT     true on the default branch
set -euo pipefail

fail() { echo "::error::$1" >&2; exit 1; }

number='(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})'
version=''
if [ "${EVENT:-}" = push ]; then
  title="${MESSAGE%%$'\n'*}"
  title="${title%$'\r'}"
  if [[ "$title" =~ ^ci:\ build\ and\ release\ v($number)$ ]]; then
    version="${BASH_REMATCH[1]}"
  elif [[ "$title" =~ ^ci:\ build\ and\ release\ v?[0-9] ]]; then
    fail 'Nothing was released. The title has to be exactly "ci: build and release v0.1.0", with your number'
  fi
elif [ -n "${INPUT_VERSION:-}" ]; then
  [[ "$INPUT_VERSION" =~ ^$number$ ]] || fail 'Use a number such as 0.1.0'
  version="$INPUT_VERSION"
fi
[ -n "$version" ] || exit 0

[ "${ON_DEFAULT:-}" = true ] || fail 'Releases are made from the default branch'

# Installations update to the newest release, so a typing mistake must not
# point "latest" at a lower number.
released=$(gh release list --repo "$GITHUB_REPOSITORY" --limit 1000 --json tagName --jq '.[].tagName') ||
  fail 'The earlier releases could not be read'
newest=$(sed -nE 's/^v([0-9]+\.[0-9]+\.[0-9]+)$/\1/p' <<<"$released" | sort -V | tail -n 1)
if [ -n "$newest" ]; then
  [ "$version" != "$newest" ] || fail "Version $version was already released"
  [ "$(printf '%s\n' "$newest" "$version" | sort -V | tail -n 1)" = "$version" ] ||
    fail "Version $version is older than $newest, which was already released"
fi
printf '%s\n' "$version"

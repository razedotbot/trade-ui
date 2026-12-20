#!/usr/bin/env bash
# What changed since the last release, to write its notes from
# (RELEASE_NOTES_FILE of scripts/release.sh): every commit from the last v*
# tag to HEAD, grouped by the area whose files it touches most, with the
# first lines of its message.
#
#   scripts/release-log.sh            # since the last v* tag
#   scripts/release-log.sh v0.5.0     # since that tag (or any ref)
#   FULL=1 scripts/release-log.sh     # whole messages
#
# Nothing here is the notes: say all of it for the people using Trade UI, in
# plain bullets under `##` sections, and leave out what only formats, tests
# or tidies.
set -euo pipefail
cd "$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)"

FROM="${1:-$(git describe --tags --abbrev=0 --match 'v*' HEAD)}"
echo "# Since $FROM ($(git rev-list --count --no-merges "$FROM..HEAD") commits)"

AREAS=("App" "Desktop" "Server and orders" "Install and deploy" "Release and CI" "Docs" "Tests" "Other")
area_of() { # <path>: the index of its area in AREAS
  case "$1" in
    src/*.test.ts | test/*) echo 6 ;;
    src/* | public/*) echo 0 ;;
    electron/* | electron-builder.yml | build/*) echo 1 ;;
    server.mjs | server/*) echo 2 ;;
    install.sh | deploy/* | Dockerfile | docker-compose.yml) echo 3 ;;
    .github/* | scripts/*) echo 4 ;;
    README.md | SECURITY.md | CHANGELOG.md) echo 5 ;;
    *) echo 7 ;;
  esac
}

out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
while read -r hash; do
  count=(0 0 0 0 0 0 0 0)
  while read -r p; do
    [[ -n "$p" ]] && (( ++count[$(area_of "$p")] ))
  done < <(git diff-tree --no-commit-id --name-only -r "$hash")
  best=7
  for i in 0 1 2 3 4 5 6; do (( count[i] > count[best] || (count[best] == 0 && count[i] > 0) )) && best=$i; done
  {
    git log -1 --format='- %s (%h)' "$hash"
    if [[ -n "${FULL:-}" ]]; then
      git log -1 --format=%b "$hash" | grep -v '^Co-Authored-By:' | sed '/./,$!d; s/^/    /'
    else
      git log -1 --format=%b "$hash" | grep -v '^Co-Authored-By:' | awk 'NF { p = p (p ? " " : "") $0; next } p { exit } END { if (p) print "    " substr(p, 1, 300) }'
    fi
  } >>"$out/$best"
done < <(git log --no-merges --reverse --format=%H "$FROM..HEAD")

for i in "${!AREAS[@]}"; do
  [[ -s "$out/$i" ]] || continue
  printf '\n## %s\n' "${AREAS[$i]}"
  cat "$out/$i"
done

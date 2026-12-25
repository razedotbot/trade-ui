#!/usr/bin/env bash
# Publish a release of Trade UI. Installed desktop apps from 0.6.0 on see it
# within the hour, download it and install it on "Restart to update"
# (electron/update.cjs); self-hosted servers show it with the command that
# updates them (server/update.mjs).
#
#   1. Raise "version" in package.json and package-lock.json
#      (`npm version X.Y.Z --no-git-tag-version`).
#   2. Write the version's section at the top of CHANGELOG.md: English, for the
#      people using Trade UI (the app shows it as What's new and in its update
#      window; see the format at the top of that file).
#   3. Write the full release notes into a file, from what changed since the
#      last tag (scripts/release-log.sh lists it).
#   4. Commit "Release X.Y.Z", push to main, then:
#        RELEASE_NOTES_FILE=<file> scripts/release.sh
#
# The script checks the notes, the changelog and the tree, tags vX.Y.Z on
# origin/main and pushes the tag; .github/workflows/release.yml then tests,
# builds every installer (Linux, macOS, Windows), checksums them
# (SHA256SUMS.txt, which the updater verifies), attests them and makes a draft
# release. The script waits for that run and publishes the draft with the
# notes. A draft is invisible to the updater: nothing updates before this
# last step. If the run fails, fix it on main, delete the tag
# (`git push origin :refs/tags/vX.Y.Z && git tag -d vX.Y.Z`) and the draft,
# and run this again. After a publish that failed half way, PUBLISH_ONLY=1
# skips the tagging and the wait.
#
# The notes: Markdown, `##` sections by area, plain bullets on everything that
# changed for the people using it since the previous tag.
# Commits that only format, test or tidy say nothing to them. The script refuses
# notes without a `##` section, with fewer than 3 bullets or under 400
# characters. The GitHub release gets: this version's CHANGELOG.md section
# (its summary and highlights), the notes, how to update, and the downloads.
#
# Env: RELEASE_NOTES_FILE  the release notes (required)
#      DRY_RUN=1           check everything and print the release's text; no tag, no publish
#      PUBLISH_ONLY=1      the tag and its workflow run are done: publish the draft
#      REPO                default razedotbot/trade-ui
set -euo pipefail
cd "$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)"

REPO="${REPO:-razedotbot/trade-ui}"
DRY_RUN="${DRY_RUN:-}"
PUBLISH_ONLY="${PUBLISH_ONLY:-}"
die() { printf 'release: %s\n' "$*" >&2; exit 1; }

VERSION="$(node -p 'require("./package.json").version')"
TAG="v$VERSION"
[[ "$(node -p 'require("./package-lock.json").version')" == "$VERSION" ]] \
  || die "package-lock.json is not at $VERSION: npm version $VERSION --no-git-tag-version"

# The notes, checked before anything else.
NOTES_SRC="${RELEASE_NOTES_FILE:-}"
[[ -n "$NOTES_SRC" ]] || die "set RELEASE_NOTES_FILE to the release notes (Markdown, ## sections by area): scripts/release-log.sh lists what changed since the last tag"
[[ -f "$NOTES_SRC" ]] || die "RELEASE_NOTES_FILE: no file $NOTES_SRC"
problems=()
grep -q '^## ' "$NOTES_SRC" || problems+=("no '## ' section (group the changes by area)")
(( $(grep -c '^[[:space:]]*[-*] ' "$NOTES_SRC") >= 3 )) || problems+=("fewer than 3 bullets")
(( $(grep -v '^# ' "$NOTES_SRC" | wc -m) >= 400 )) || problems+=("under 400 characters")
if (( ${#problems[@]} )); then
  die "the notes in $NOTES_SRC are too short: $(IFS=';'; echo "${problems[*]}"). Say everything that changed for the user since the last tag (scripts/release-log.sh)."
fi

# This version's CHANGELOG.md section: the summary, then each change as a bullet.
read -r HEAD_LINE < <(grep -m1 '^## ' CHANGELOG.md || true)
[[ "$HEAD_LINE" == "## $VERSION · "* ]] || die "CHANGELOG.md must start with the section of $VERSION (## $VERSION · YYYY-MM-DD · title), above the older ones"
TITLE="$(printf '%s' "$HEAD_LINE" | awk -F ' · ' '{ print $3 }')"
[[ -n "$TITLE" ]] || die "the CHANGELOG.md section of $VERSION has no title (## $VERSION · YYYY-MM-DD · title)"
HIGHLIGHTS="$(awk -v v="$VERSION" '
  /<!--/ { skip = 1 } skip { if (/-->/) skip = 0; next }
  /^## / { split(substr($0, 4), p, " · "); on = (p[1] == v); next }
  !on || /^(chips|headline):/ || /^[[:space:]]*$/ { next }
  /^### / { printf "%s- **%s.** ", (item ? "\n" : "\n\n## Highlights\n"), substr($0, 5); item = 1; next }
  item { printf "%s ", $0; next }
  { printf "%s ", $0 }
  END { print "" }
' CHANGELOG.md | sed 's/[[:space:]]*$//')"
grep -q '^- \*\*' <<<"$HIGHLIGHTS" || die "the CHANGELOG.md section of $VERSION has no ### change: the app's What's new would be empty"

DL="https://github.com/$REPO/releases/download/$TAG"
BODY="$(mktemp)"
trap 'rm -f "$BODY"' EXIT
{
  printf '# Trade UI %s: %s\n\n' "$VERSION" "$TITLE"
  printf '%s\n\n' "$HIGHLIGHTS"
  sed '/^# /d' "$NOTES_SRC" | sed '/./,$!d'
  cat <<EOF

## Update
- **Desktop app (0.6.0 or later):** it updates itself. Within the hour the button at the top says *Restart to update*; or use **Trade UI → Check for Updates…**. Restarting locks Trade UI, so orders and alerts pause until you unlock it.
- **Desktop app before 0.6.0:** download the installer below once and open it; your settings and wallets stay. Later versions update themselves.
- **Server set up with install.sh:** run it again: \`curl -fsSL https://raw.githubusercontent.com/$REPO/main/install.sh | sudo bash\` (\`--version $TAG\` pins this release).
- **Docker:** \`git pull && docker compose up -d --build\`. **From the source:** \`git pull && npm ci && npm run build\`, then restart.

## Downloads
| Windows | macOS | Linux |
| --- | --- | --- |
| [Installer (.exe)]($DL/raze-trade-ui-setup.exe) · [Portable]($DL/raze-trade-ui-portable.exe) | [Apple Silicon (.dmg)]($DL/raze-trade-ui-mac-arm64.dmg) · [Intel (.dmg)]($DL/raze-trade-ui-mac-x64.dmg) | [AppImage]($DL/raze-trade-ui-linux-x86_64.AppImage) · [ARM AppImage]($DL/raze-trade-ui-linux-arm64.AppImage) · [.deb]($DL/raze-trade-ui-linux-amd64.deb) |

The installers are not signed yet. On Windows, click **More info → Run anyway**. On macOS, open the app once, then **System Settings → Privacy & Security → Open Anyway**. Every file is in \`SHA256SUMS.txt\` and has a build-provenance attestation: \`gh attestation verify <file> --repo $REPO\`.
EOF
} >"$BODY"

if [[ -n "$DRY_RUN" ]]; then
  cat "$BODY"
  echo
  echo "release: dry run, $TAG not tagged or published" >&2
  exit 0
fi

if [[ -z "$PUBLISH_ONLY" ]]; then
  # Only pushed code: a release is what main says.
  git fetch -q origin main --tags
  [[ -z "$(git status --porcelain)" ]] || die "the working tree has changes: commit and push them first"
  [[ "$(git rev-parse HEAD)" == "$(git rev-parse origin/main)" ]] || die "HEAD is not origin/main: release from main as pushed"
  [[ -z "$(git tag -l "$TAG")" && -z "$(git ls-remote --tags origin "refs/tags/$TAG")" ]] || die "$TAG exists already: raise the version"

  newest_run() {
    gh run list -R "$REPO" --workflow release.yml --branch "$TAG" --event push --limit 1 --json databaseId -q '.[0].databaseId' 2>/dev/null || true
  }
  # A version tagged again still has the run of its first tag.
  earlier="$(newest_run)"
  git tag -a "$TAG" -m "Trade UI $VERSION"
  git push -q origin "$TAG"
  echo "release: pushed $TAG; waiting for its build"

  run=""
  for _ in $(seq 1 60); do
    run="$(newest_run)"
    [[ -n "$run" && "$run" != "$earlier" ]] && break
    run=""
    sleep 5
  done
  [[ -n "$run" ]] || die "no workflow run for $TAG after 5 minutes: see https://github.com/$REPO/actions"
  gh run watch "$run" -R "$REPO" --interval 30 --exit-status >/dev/null \
    || die "the build of $TAG failed: https://github.com/$REPO/actions/runs/$run (fix it on main, delete the tag and the draft, run this again)"
fi

assets="$(gh release view "$TAG" -R "$REPO" --json assets -q '.assets[].name')" || die "no draft release for $TAG"
for f in SHA256SUMS.txt raze-trade-ui-setup.exe raze-trade-ui-mac-arm64.zip raze-trade-ui-mac-x64.zip \
         raze-trade-ui-linux-x86_64.AppImage raze-trade-ui-linux-amd64.deb raze-trade-ui-server.tar.gz; do
  grep -qx "$f" <<<"$assets" || die "the draft of $TAG has no $f: the updater needs it"
done
gh release edit "$TAG" -R "$REPO" --draft=false --latest --title "Trade UI $VERSION" --notes-file "$BODY" >/dev/null
echo "release: published https://github.com/$REPO/releases/tag/$TAG"

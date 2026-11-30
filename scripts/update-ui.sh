#!/usr/bin/env bash
# Pins every @effect/ui* catalog entry in pnpm-workspace.yaml to one
# Effect-TS/ui commit, then reinstalls. pkg.pr.new serves a fixed tarball per
# commit, so the lockfile stays valid; `@main` changes on every effect-ui merge
# and breaks `pnpm install --frozen-lockfile` on a clean machine such as CI.
#
#   pnpm update:ui          the latest commit on effect-ui main
#   pnpm update:ui <sha>    a specific commit
set -euo pipefail
cd "$(dirname "$0")/.."

sha=${1:-$(curl -fsSL -H "Accept: application/vnd.github.sha" https://api.github.com/repos/Effect-TS/ui/commits/main)}
sha=${sha:0:7}

for name in ui ui-kit ui-devtools ui-opentui ui-native; do
  url="https://pkg.pr.new/Effect-TS/ui/@effect/$name@$sha"
  if ! curl -fsSLI -o /dev/null "$url"; then
    echo "$url is not available; pkg.pr.new may still be building $sha, try again shortly" >&2
    exit 1
  fi
done

sed -i.bak -E "s#(https://pkg\.pr\.new/Effect-TS/ui/@effect/[a-z-]+)@[A-Za-z0-9._-]+#\1@$sha#" pnpm-workspace.yaml
rm pnpm-workspace.yaml.bak
echo "Pinned @effect/ui* to Effect-TS/ui@$sha"

pnpm install

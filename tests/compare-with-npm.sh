#!/bin/bash
# Installs bench/project with pmblood and with npm, and fails if a package finds another version of
# something, or has other files. Needs ./pmblood, node, npm and the network.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
for copy in ours npm; do mkdir "$work/$copy"; cp "$root"/bench/project/package*.json "$work/$copy/"; done
PMBLOOD_STORE="$work/store" "$root/pmblood" install "$work/ours" &
ours=$!
(cd "$work/npm" && npm ci --ignore-scripts --no-audit --no-fund 2>&1 | grep -v "npm warn")
wait "$ours"

cmp "$work/ours/pmblood.lock" "$root/bench/project/pmblood.lock"
node "$root/tests/same-as-npm.js" "$work/npm" "$work/ours"

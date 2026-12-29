#!/bin/bash
# Installs bench/project with pmblood and with npm, and fails if the two trees differ in any way
# that is not listed here. Needs ./pmblood, npm and the network.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp -r "$root/bench/project" "$work/ours"
cp -r "$root/bench/project" "$work/npm"

PMBLOOD_STORE="$work/store" "$root/pmblood" install "$work/ours"
(cd "$work/npm" && npm ci --ignore-scripts --no-audit --no-fund)

# Path, kind, permissions and link target of everything, without what is expected to differ:
# each tool's own record, builds for the other C library, which npm installs and pmblood skips, and
# the .gitignore files that npm renames.
list() {
    (cd "$1/node_modules" && find . -printf '%P %y %m %l\n') |
        grep -vE '^\.pmblood |^\.package-lock\.json |-musl[/ ]|/\.(git|npm)ignore ' | LC_ALL=C sort
}
diff <(list "$work/ours") <(list "$work/npm")
changed=$(diff -rq --no-dereference "$work/ours/node_modules" "$work/npm/node_modules" | grep ' differ$' || true)
if [ -n "$changed" ]; then
    echo "$changed"
    exit 1
fi

cd "$work/ours"
node -e 'require("react-dom/server"); require("express"); require("webpack")'
[ "$(PMBLOOD_STORE="$work/store" "$root/pmblood" install)" = "Already up to date" ]
echo "Same as npm: $(list "$work/ours" | wc -l) files, folders and links"

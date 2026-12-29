#!/bin/bash
# Projects only have links to the store, so this damages, deletes and moves things around it, and
# checks that pmblood notices and that the projects work again. Needs ./pmblood, node and the network.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export PMBLOOD_STORE="$work/store"
pmblood=$root/pmblood
fail() { echo "FAILED: $1"; exit 1; }
new() { mkdir "$work/$1"; cp "$root"/bench/project/{package.json,pmblood.lock} "$work/$1/"; }
works() { (cd "$1" && node -e 'require("react-dom/server"); require("express"); require("webpack"); require("jest")') || fail "$2"; }

# Kill the first install at several moments, and then run three at once.
new a; new b; new c
for wait in 0.05 0.2 0.4; do
    "$pmblood" install "$work/a" > /dev/null 2>&1 & pid=$!
    sleep "$wait"; kill -9 "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true
done
pids=(); for p in a b c; do "$pmblood" install "$work/$p" > "$work/$p.out" 2>&1 & pids+=($!); done
for pid in "${pids[@]}"; do wait "$pid" || { cat "$work"/*.out; fail "an install next to others"; }; done
for p in a b c; do works "$work/$p" "killed and simultaneous installs"; done
echo "ok: recovers from a kill, and three installs at once"

[ "$(find "$work/a/node_modules" -type f | wc -l)" = 1 ] || fail "the project has files of its own"
[ "$("$pmblood" install "$work/a")" = "Already up to date" ] || fail "nothing changed"
echo "ok: projects have only links"

# Someone edits a file and deletes another through a project.
file=$(realpath "$work/a/node_modules/lodash/lodash.js"); before=$(sha256sum < "$file")
sleep 0.01; echo "// changed" >> "$work/a/node_modules/lodash/lodash.js"; rm "$work/a/node_modules/react/index.js"
if "$pmblood" verify > "$work/verify"; then fail "verify did not see the changes"; fi
grep -q 'lodash.js' "$work/verify" && grep -q 'react/index.js' "$work/verify" || { cat "$work/verify"; fail "verify did not name both files"; }
for p in a b; do "$pmblood" install "$work/$p" > /dev/null; works "$work/$p" "after verify"; done
[ "$(sha256sum < "$file")" = "$before" ] || fail "the changed file is still there"
"$pmblood" verify > /dev/null || fail "verify still finds something"
echo "ok: verify finds changed and missing files, and install brings them back"

# A project moves and another is deleted.
mv "$work/b" "$work/moved"; rm -rf "$work/c"
"$pmblood" install "$work/moved" | grep -q Installed || fail "a moved project must install again"
"$pmblood" prune > /dev/null
for p in a moved; do works "$work/$p" "prune deleted something in use"; done
rm -rf "$work/moved" "$work/a/node_modules"
# What an install that died leaves behind.
mkdir "$work/store/tmp-1-1"; ln "$(find "$work/store/v2" -type f ! -name '*.index' | head -1)" "$work/store/tmp-1-1/"
"$pmblood" prune > "$work/prune"; grep -qE "^([0-9]+) of \1 stored" "$work/prune" || { cat "$work/prune"; fail "prune left something"; }
[ -z "$(ls "$work/store/links")" ] || fail "prune left packages set up"
echo "ok: prune deletes what no project uses, and only that"

# A project is out of sight during a prune, on a disk that is not mounted for example.
"$pmblood" install "$work/a" > /dev/null; mv "$work/a" "$work/hidden"
"$pmblood" prune > /dev/null; mv "$work/hidden" "$work/a"
"$pmblood" install "$work/a" > /dev/null; works "$work/a" "prune while the project was away"
echo "ok: a project that prune did not see works again after an install"

# Prune dies while it deletes. What is left must be whole packages.
for wait in 0.01 0.03 0.06 0.1; do
    mv "$work/a" "$work/hidden"; "$pmblood" prune > /dev/null 2>&1 & pid=$!
    sleep "$wait"; kill -9 "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true
    mv "$work/hidden" "$work/a"; "$pmblood" install "$work/a" > /dev/null
    works "$work/a" "prune killed after $wait s"; "$pmblood" verify > /dev/null || fail "prune killed after $wait s left something incomplete"
done
echo "ok: a prune that dies leaves nothing incomplete"

# The store disappears.
"$pmblood" install "$work/a" > /dev/null; rm -rf "$work/store"
"$pmblood" install "$work/a" | grep -q Installed || fail "did not notice that the store is gone"
works "$work/a" "after losing the store"
echo "ok: install brings back a deleted store"

# --local does not depend on the store.
new local; "$pmblood" install --local "$work/local" > /dev/null
mv "$work/store" "$work/away"; mv "$work/local" "$work/copied"
works "$work/copied" "--local needs the store"
if find "$work/copied/node_modules" -type l -printf '%l\n' | grep -q '^/'; then fail "--local has links outside the project"; fi
mv "$work/away" "$work/store"
[ "$("$pmblood" install --local "$work/copied")" = "Already up to date" ] || fail "--local must survive a move"
echo "ok: --local works on its own, wherever it goes"

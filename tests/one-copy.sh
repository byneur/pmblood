#!/bin/bash
# The store has the files of each package in the first place where it was set up. This takes that place
# away in every way there is, and checks that the others do not notice. Needs ./pmblood, node and the
# network.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export PMBLOOD_STORE="$work/store"
pmblood=$root/pmblood
fail() { echo "FAILED: $1"; exit 1; }
new() { mkdir "$work/$1"; echo "$2" > "$work/$1/package.json"; }
clean() { "$pmblood" verify > "$work/verify" || { cat "$work/verify"; fail "$1"; }; }
loads() { (cd "$work/$1" && node -e "require('$2')") || fail "$3"; }
of() { realpath "$work/$1/node_modules/$2"; }

# The same loose-envify twice, because each project gives it another js-tokens.
four='{"dependencies":{"loose-envify":"1.4.0"}}'
three='{"dependencies":{"loose-envify":"1.4.0"},"overrides":{"js-tokens":"3.0.2"}}'
new a "$four"; new b "$three"
for p in a b; do "$pmblood" install "$work/$p" > /dev/null; done
[ "$(of a loose-envify)" != "$(of b loose-envify)" ] || fail "both projects got the same place"
[ "$(of a loose-envify/index.js)" -ef "$(of b loose-envify/index.js)" ] || fail "the files are there twice"
[ -z "$(find "$work/store/v2" -type f ! -name '*.index')" ] || fail "the store keeps another copy"
echo "ok: a package in two places has its files once"

rm -rf "$work/a"; "$pmblood" prune > /dev/null; clean "prune left something wrong"
loads b loose-envify "prune broke the other place"
[ -z "$(find "$work/store/v2" -type f ! -name '*.index')" ] || fail "prune made another copy"
new c "$four"; "$pmblood" install "$work/c" | grep -q "1 downloaded" || fail "only js-tokens had to come again"
loads c loose-envify "set up from the other place"
echo "ok: prune takes the first place and leaves the second"

rm -rf "$(dirname "$(dirname "$(of b loose-envify)")")"; clean "a place that someone deleted"
rm -rf "$work/b/node_modules"; "$pmblood" install "$work/b" > /dev/null; loads b loose-envify "a deleted place"
echo "ok: a place that someone deleted comes back"

# esbuild's script puts a program where there was a script.
esbuild='{"dependencies":{"esbuild":"0.25.0"}}'
new d "$esbuild"; "$pmblood" install "$work/d" > /dev/null
before=$(sha256sum < "$(of d esbuild)/bin/esbuild")
new e "$esbuild"; "$pmblood" install --local "$work/e" > /dev/null
(cd "$work/d" && "$pmblood" rebuild esbuild > /dev/null 2>&1) || fail "rebuild"
[ "$(sha256sum < "$(of d esbuild)/bin/esbuild")" != "$before" ] || fail "rebuild changed nothing"
new f "$esbuild"; "$pmblood" install --local "$work/f" > /dev/null
for p in e f; do [ "$(sha256sum < "$(of $p esbuild)/bin/esbuild")" = "$before" ] || fail "rebuild changed the package in another project"; done
clean "verify after rebuild"
echo "ok: rebuild changes a package only where it was asked to"

# Only projects with their own node_modules are left.
rm -rf "$work"/[bcdf]; "$pmblood" prune > /dev/null; clean "prune with --local projects"
[ -z "$(ls "$work/store/links")" ] || fail "prune left places that nobody uses"
new g "$esbuild"; "$pmblood" install "$work/g" | grep -q "0 downloaded" || fail "prune deleted what a --local project has"
loads g esbuild "set up after prune"; clean "at the end"
echo "ok: prune keeps the packages that --local projects have"

ms='{"dependencies":{"ms":"2.1.3"}}'
new h "$ms"; new i "$ms"; "$pmblood" install "$work/h" > /dev/null; "$pmblood" install --local "$work/i" > /dev/null
rm "$(of h ms)/readme.md"; rm -rf "$work/h"
"$pmblood" prune > /dev/null || fail "prune with a file missing"; clean "prune with a file missing"
loads i ms "prune with a file missing"
echo "ok: prune does not trip over a package with files missing"

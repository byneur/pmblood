#!/bin/bash
# Installs bench/project with a curl that fails in several ways, and checks that pmblood either
# recovers with nothing missing or says what went wrong. Needs ./pmblood, curl and the network.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
real=$(command -v curl)
export real

# A curl that does $FAULT, after $AFTER seconds, the first $TIMES times it is called. Then it works.
mkdir "$work/bin"
cat > "$work/bin/curl" <<'FAKE'
#!/bin/bash
calls=$(cat "$CALLS"/* 2>/dev/null | wc -l)
echo > "$CALLS/$$"
[ "$calls" -lt "$TIMES" ] || exec "$real" "$@"
case $FAULT in
    dies)    timeout --signal KILL "$AFTER" "$real" "$@" ;;  # no reason given
    resets)  "$real" --max-time "$AFTER" "$@" ;;             # some transfers end with an error
    silent)  exit 0 ;;                                       # claims success, downloads nothing
esac
FAKE
chmod +x "$work/bin/curl"

# try FAULT TIMES AFTER: installs in a new folder of its own.
try() {
    local here=$work/$1
    rm -rf "$here"
    mkdir -p "$here/calls"
    cp -r "$root/bench/project" "$here/app"
    FAULT=$1 TIMES=$2 AFTER=$3 CALLS=$here/calls PATH="$work/bin:$PATH" PMBLOOD_STORE="$here/store" \
        "$root/pmblood" install "$here/app" > "$here/out" 2>&1
}

check() {
    local fault=$1 here=$work/$1 times=2
    # Three attempts call curl four times, so only the last one is left.
    [ "$fault" != silent ] || times=4
    try "$fault" "$times" 0.3 || { echo "$fault: did not recover"; cat "$here/out"; return 1; }
    diff -r --no-dereference "$work/good-store/links" "$here/store/links" || return 1
    echo "$fault: recovered with nothing missing"
    if try "$fault" 1000 0.01; then echo "$fault: claimed success"; return 1; fi
    [ ! -e "$here/app/node_modules" ] || { echo "$fault: left a broken node_modules"; return 1; }
    echo "$fault every time: $(tail -1 "$here/out")"
}

cp -r "$root/bench/project" "$work/good"
PMBLOOD_STORE="$work/good-store" "$root/pmblood" install "$work/good" > /dev/null
[ "$(ls "$work/good-store/links" | wc -l)" -gt 600 ]
checks=()
for fault in dies resets silent; do
    check "$fault" &
    checks+=($!)
done
result=0
for pid in "${checks[@]}"; do wait "$pid" || result=1; done
exit $result

#!/usr/bin/env bash
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UUID="todo-fedora@local"

if [ -z "${FT_INNER:-}" ]; then
    T="$(mktemp -d -t todo-fedora-feat.XXXXXX)"
    mkdir -p "$T/data/gnome-shell/extensions" "$T/data/fedora-tasks" "$T/config" "$T/cache" "$T/state"
    ln -s "$ROOT/extension" "$T/data/gnome-shell/extensions/$UUID"
    env -u DISPLAY FT_INNER=1 FT_T="$T" \
        XDG_DATA_HOME="$T/data" XDG_CONFIG_HOME="$T/config" \
        XDG_CACHE_HOME="$T/cache" XDG_STATE_HOME="$T/state" \
        GSETTINGS_BACKEND=memory \
        dbus-run-session -- "$0" "$@"
    rc=$?
    rm -rf "$T"
    exit $rc
fi

T="$FT_T"
TASKS="$T/data/fedora-tasks/tasks.json"
LOG="$T/shell.log"
TODAY=$(date +%F)

gnome-shell --headless --wayland --no-x11 --unsafe-mode \
    --virtual-monitor 1280x800 --wayland-display "todo-fedora-feat-$$" >"$LOG" 2>&1 &
SHELL_PID=$!
trap 'kill $SHELL_PID 2>/dev/null; wait $SHELL_PID 2>/dev/null' EXIT

ev() {
    gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell \
        --method org.gnome.Shell.Eval "$1" 2>&1 | sed -E "s/^\((true|false), '(.*)'\)$/\2/; s/^\"(.*)\"$/\1/"
}
I="Main.panel.statusArea['$UUID']"
FAILS=0
check() {
    if [ "$2" = "$3" ]; then echo "PASS $1"
    else echo "FAIL $1: expected [$2] got [$3]"; FAILS=$((FAILS + 1)); fi
}
seed() {
    printf '%s\n' "$1" > "$TASKS"; sleep 0.8
}
field() {
    python3 -I -c 'import json,sys
t=[t for t in json.load(open(sys.argv[1]))["tasks"] if t["id"]==sys.argv[2]]
print(json.dumps(t[0].get(sys.argv[3])).strip("\"") if t else "MISSING")' "$TASKS" "$1" "$2"
}
task() {
    local tm=null; [ "$3" != null ] && tm="\"$3\""
    printf '{"id":"%s","title":"%s","date":"%s","time":%s,"done":false,"done_at":null,"notes":null,"created_at":"2026-01-01T00:00:00+00:00"%s}' \
        "$1" "$1" "$2" "$tm" "${4:+,$4}"
}

for _ in $(seq 60); do
    gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell \
        --method org.freedesktop.DBus.Peer.Ping >/dev/null 2>&1 && break
    sleep 0.5
done
sleep 3
gnome-extensions enable "$UUID"; sleep 2
check "extension is active" ACTIVE "$(gnome-extensions info "$UUID" | awk '/State:/{print $2}')"

for f in "$ROOT"/tests/features/*"${1:-}"*.sh; do
    echo "--- $(basename "$f" .sh)"
    . "$f"
done

echo "--- shell log"
ERRS=$(grep -iE "todo-fedora.*(error|warn)|JS ERROR|TypeError|ReferenceError" "$LOG")
check "no errors in shell log" "" "$ERRS"
echo; [ $FAILS -eq 0 ] && echo "ALL PASSED" || echo "$FAILS FAILED"
exit $((FAILS > 0))

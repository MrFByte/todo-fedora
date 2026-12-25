#!/usr/bin/env bash
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UUID="todo-fedora@local"

if [ -z "${FT_INNER:-}" ]; then
    T="$(mktemp -d -t todo-fedora-nested.XXXXXX)"
    mkdir -p "$T/data/gnome-shell/extensions" "$T/config" "$T/cache" "$T/state"
    ln -s "$ROOT/extension" "$T/data/gnome-shell/extensions/$UUID"
    echo "sandbox: $T"
    exec env -u DISPLAY FT_INNER=1 FT_T="$T" \
        XDG_DATA_HOME="$T/data" XDG_CONFIG_HOME="$T/config" \
        XDG_CACHE_HOME="$T/cache" XDG_STATE_HOME="$T/state" \
        GSETTINGS_BACKEND=memory \
        dbus-run-session -- "$0" "$@"
fi

T="$FT_T"
OUT="$ROOT/tests/out"
mkdir -p "$OUT"
TASKS="$T/data/fedora-tasks/tasks.json"
LOG="$OUT/nested-shell.log"

gnome-shell --headless --wayland --no-x11 --unsafe-mode \
    --virtual-monitor 1280x800 --wayland-display "todo-fedora-test-$$" \
    >"$LOG" 2>&1 &
SHELL_PID=$!
trap 'kill $SHELL_PID 2>/dev/null; wait $SHELL_PID 2>/dev/null' EXIT

ev() {
    gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell \
        --method org.gnome.Shell.Eval "$1" 2>&1
}
pss() { awk '/^Pss:/{print $2}' "/proc/$SHELL_PID/smaps_rollup"; }
gc() { ev "(async () => { (await import('system')).default.gc(); return 1; })()" >/dev/null; sleep 1; }
shot() {
    gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell/Screenshot \
        --method org.gnome.Shell.Screenshot.Screenshot false false "$OUT/$1.png" >/dev/null 2>&1 \
        && echo "screenshot: tests/out/$1.png" || echo "screenshot $1 failed"
}
mcp() {
    printf '%s\n%s\n' \
        '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"nested-test","version":"0"}}}' \
        "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"$1\",\"arguments\":$2}}" \
        | FEDORA_TASKS_FILE="$TASKS" python3 "$ROOT/mcp_server.py" | tail -1
}
LABEL="(() => { const i = Main.panel.statusArea['$UUID']; return i ? i._panelLabel.text + ' | ring:' + i._panelRing._done + '/' + i._panelRing._total + ' | ' + i.get_style_class_name() : 'NO INDICATOR'; })()"

for _ in $(seq 60); do
    gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell \
        --method org.freedesktop.DBus.Peer.Ping >/dev/null 2>&1 && break
    sleep 0.5
done
sleep 3
echo "shell: $(gnome-shell --version), pid $SHELL_PID, unsafe-eval: $(ev '1+1')"

gc; BEFORE=$(pss)
echo "PSS before enable: ${BEFORE} kB"

gnome-extensions enable "$UUID"; sleep 2
echo "--- gnome-extensions info"
gnome-extensions info "$UUID"
echo "label (empty day): $(ev "$LABEL")"

TODAY=$(date +%F)
SOON=$(date -d '+1 min' +%H:%M)
LATER=$(date -d '+2 min' +%H:%M)
echo "--- MCP: add 3 tasks for today (one due at $SOON, one in the past)"
mcp add_task "{\"title\":\"Write report\",\"date\":\"$TODAY\",\"time\":\"$SOON\"}" | cut -c1-140
mcp add_task "{\"title\":\"Morning standup\",\"date\":\"$TODAY\",\"time\":\"00:05\"}" | cut -c1-140
ID=$(mcp add_task "{\"title\":\"Read a chapter of the long book about designing calm, readable interfaces for small screens\",\"date\":\"$TODAY\",\"notes\":\"ch. 4\"}" \
    | python3 -c 'import json,sys; print(json.loads(sys.stdin.read())["result"]["structuredContent"]["task"]["id"])')
sleep 1
echo "label after MCP adds (file monitor): $(ev "$LABEL")"
mcp complete_task "{\"id\":\"$ID\"}" >/dev/null; sleep 1
echo "label after MCP complete: $(ev "$LABEL")"
shot panel

ev "Main.panel.statusArea['$UUID'].menu.open(false)" >/dev/null; sleep 1
echo "popup rows: $(ev "Main.panel.statusArea['$UUID']._list.get_children().map(r => r.get_style_class_name()).join(', ')")"
echo "popup header: $(ev "Main.panel.statusArea['$UUID']._dayLabel.text + ' / ' + Main.panel.statusArea['$UUID']._dateLabel.text + ' / ring ' + Main.panel.statusArea['$UUID']._pctLabel.text")"
shot popup
echo "--- UI actions (extension's own write path)"
I="Main.panel.statusArea['$UUID']"
ev "$I._shiftDay(1); $I._dateLabel.text" | sed 's/^/next day header: /'
ev "$I._titleEntry.text = 'Bad time'; $I._timeEntry.text = '7pm'; $I._addFromEntry(); $I._timeEntry.has_style_class_name('ft-invalid')" | sed 's/^/invalid HH:MM rejected (expect true): /'
ev "$I._titleEntry.text = 'Added from popup'; $I._timeEntry.text = '09:15'; $I._addFromEntry(); 1" >/dev/null
ev "$I._shiftDay(-1); $I._dateLabel.text" | sed 's/^/back to: /'
sleep 1
python3 - "$TASKS" "$(date -d tomorrow +%F)" <<'PY'
import json, sys
tasks = json.load(open(sys.argv[1]))["tasks"]
added = [t for t in tasks if t["title"] == "Added from popup"]
print("quick-add wrote tomorrow's task:", bool(added) and added[0]["date"] == sys.argv[2] and added[0]["time"] == "09:15")
print("invalid entry not written:", not any(t["title"] == "Bad time" for t in tasks))
PY
ev "const r = $I._list.get_first_child(); r.get_first_child().emit('clicked', 1); 1" | sed 's/^/tick click: /'; sleep 1
echo "label after ticking first row in popup: $(ev "$LABEL")"
ev "const r = $I._list.get_first_child(); r.get_last_child().emit('clicked', 1); 1" | sed 's/^/delete click: /'; sleep 1
echo "label after deleting first row in popup: $(ev "$LABEL")"
python3 -c "import json,sys; print('tasks in file now:', [t['title'] for t in json.load(open(sys.argv[1]))['tasks']])" "$TASKS"
ev "$I.menu.close(false)" >/dev/null
ev "(async () => { const lm = (await import('resource:///org/gnome/shell/misc/loginManager.js')).getLoginManager(); const old = $I._midnightId; lm.emit('prepare-for-sleep', false); return [old > 0, $I._midnightId > 0 && $I._midnightId !== old]; })()" \
    | sed 's/^/simulated resume re-arms midnight timer [had timer, new timer]: /'

echo "--- reminder: waiting for $SOON"
for _ in $(seq 75); do
    N=$(ev "Main.messageTray.getSources().filter(s => s.title === 'Todo Fedora').map(s => s.notifications.map(n => n.title).join(';')).join('')")
    case "$N" in *Write\ report*) break;; esac
    sleep 1
done
echo "notifications from extension: $N"
shot notification

echo "--- reminder due while the extension is disabled (as GNOME does on the lock screen)"
mcp add_task "{\"title\":\"Call back\",\"date\":\"$TODAY\",\"time\":\"$LATER\"}" >/dev/null
gnome-extensions disable "$UUID"
TARGET=$(date -d "$TODAY $LATER" +%s); while [ "$(date +%s)" -lt $((TARGET + 3)) ]; do sleep 1; done
gnome-extensions enable "$UUID"; sleep 2
echo "notifications after re-enable at $(date +%H:%M:%S) (expect Call back): $(ev "Main.messageTray.getSources().filter(s => s.title === 'Todo Fedora').map(s => s.notifications.map(n => n.title).join(';')).join('')")"

gc; AFTER=$(pss)
echo "PSS after enable + use: ${AFTER} kB (delta $((AFTER - BEFORE)) kB)"

echo "--- 5 x 30 disable/enable cycles (leak check: a leak keeps growing every round)"
gc; C0=$(pss); echo "PSS start: ${C0} kB"
for round in 1 2 3 4 5; do
    for _ in $(seq 30); do gnome-extensions disable "$UUID"; gnome-extensions enable "$UUID"; done
    sleep 2; gc; gc; C1=$(pss)
    echo "PSS after round $round: ${C1} kB (round delta $((C1 - C0)) kB)"; C0=$C1
done
gnome-extensions disable "$UUID"; sleep 1
echo "indicator after disable: $(ev "String(Main.panel.statusArea['$UUID'])")"
echo "notification sources after disable: $(ev "Main.messageTray.getSources().filter(s => s.title === 'Todo Fedora').length")"

echo "--- shell log lines mentioning the extension or JS errors"
grep -iE "todo-fedora|JS ERROR|TypeError|ReferenceError" "$LOG" || echo "(none)"

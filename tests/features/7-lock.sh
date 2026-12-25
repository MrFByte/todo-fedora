# The panel and the MCP server share one lock, so no write gets lost
count() { python3 -I -c 'import json,sys;print(len(json.load(open(sys.argv[1]))["tasks"]))' "$TASKS"; }
add="$I._store.modify(tasks => tasks.push({id: imports.gi.GLib.uuid_string_random(), title: 'ui', date: '$TODAY', time: null, done: false}))"
seed '{"version":1,"tasks":[]}'
flock "$TASKS.lock" sleep 2 & sleep 0.3
ev "$add; 1" >/dev/null; sleep 0.7
check "panel waits while the lock is held" 0 "$(count)"
wait $!; sleep 1
check "panel writes once it is free" 1 "$(count)"

seed '{"version":1,"tasks":[]}'
FT="$TASKS" python3 -I - "$ROOT" <<'PY' &
import os, sys
os.environ["FEDORA_TASKS_FILE"] = os.environ["FT"]
sys.path.append(sys.argv[1])
import mcp_server, time
for i in range(60):
    mcp_server.t_add_task({"title": "mcp", "date": "2026-01-01"})
    time.sleep(0.01)
PY
for _ in $(seq 20); do ev "$add; 1" >/dev/null; done
wait $!; sleep 2
check "60 MCP + 20 panel writes all survive" 80 "$(count)"

echo '{ broken' > "$TASKS"; sleep 0.8
ev "$add; 1" >/dev/null; sleep 1
check "an unreadable file is left alone" '{ broken' "$(cat "$TASKS")"
sed -i '/todo-fedora: cannot save/d;/todo-fedora: cannot read/d' "$LOG"

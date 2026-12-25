# Recurring tasks: set in the editor, created on later days
YDAY=$(date -d yesterday +%F)
q() { python3 -I -c 'import json,sys;d=json.load(open(sys.argv[1]));print(eval(sys.argv[2]))' "$TASKS" "$1"; }
seed "{\"version\":1,\"tasks\":[$(task daily "$TODAY" 23:59)]}"
ev "$I.menu.open(false)" >/dev/null; sleep 1
ev "$I._editTask($I._store.tasks[0]); $I._cycleRepeat(); $I._saveEdit()" >/dev/null; sleep 1
check "editor creates a daily series" daily "$(q 'd["series"][0]["repeat"]')"
check "the task belongs to it" True "$(q 'd["tasks"][0]["series"]==d["series"][0]["id"]')"
ev "$I._editTask($I._store.tasks[0]); $I._edit.title='renamed'; $I._saveEdit()" >/dev/null; sleep 1
check "edits apply to future occurrences" renamed "$(q 'd["series"][0]["title"]')"
ev "$I.menu.close(false)" >/dev/null

series="{\"id\":\"s\",\"title\":\"stand\",\"time\":null,\"notes\":null,\"repeat\":\"daily\",\"start\":\"$YDAY\",\"last\":\"$YDAY\"}"
gnome-extensions disable "$UUID"
echo "{\"version\":1,\"tasks\":[$(task old "$YDAY" null "\"series\":\"s\",\"series_date\":\"$YDAY\"")],\"series\":[$series]}" > "$TASKS"
gnome-extensions enable "$UUID"; sleep 1.5
check "today's occurrence is created" 1 "$(q 'sum(t["date"]=="'$TODAY'" and t["title"]=="stand" for t in d["tasks"])')"
check "a missed occurrence does not pile up" "$YDAY" "$(field old date)"
ev "$I._store.modify(tasks => tasks.splice(tasks.findIndex(t => t.series_date === '$TODAY'), 1))" >/dev/null; sleep 0.5
gnome-extensions disable "$UUID"; gnome-extensions enable "$UUID"; sleep 1.5
check "a deleted occurrence stays deleted" 1 "$(q 'len(d["tasks"])')"

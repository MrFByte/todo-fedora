# Move a task to another day from the inline editor
TOMORROW=$(date -d tomorrow +%F)
seed "{\"version\":1,\"tasks\":[$(task mv "$TODAY" null)]}"
ev "$I.menu.open(false)" >/dev/null; sleep 1
ev "$I._edit = {id:'mv', title:'mv', time:'', notes:'', date:'$TODAY'}; $I._refresh(); $I._stepEditDate(1); $I._saveEdit()" >/dev/null; sleep 1
check "task moved to tomorrow" "$TOMORROW" "$(field mv date)"
check "moved task left today's list" "0" "$(ev "$I._store.forDate('$TODAY').length")"
ev "$I.menu.close(false)" >/dev/null

# Unfinished tasks from past days move to today
OLD=$(date -d '-3 days' +%F)
gnome-extensions disable "$UUID"
printf '{"version":1,"tasks":[%s,%s]}\n' "$(task open "$OLD" null)" \
    "$(task finished "$OLD" null | sed 's/"done":false/"done":true/')" > "$TASKS"
gnome-extensions enable "$UUID"; sleep 1.5
check "unfinished task carried to today" "$TODAY" "$(field open date)"
check "carried task remembers its date" "$OLD" "$(field open carried_from)"
check "finished task stays put" "$OLD" "$(field finished date)"

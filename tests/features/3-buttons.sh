# Done and Snooze buttons on reminder notifications
N="Main.messageTray.getSources().find(s => s.title === 'Todo Fedora').notifications"
seed '{"version":1,"tasks":[]}'
ev "Main.messageTray.getSources().filter(s => s.title === 'Todo Fedora').forEach(s => s.destroy())" >/dev/null
seed "{\"version\":1,\"tasks\":[$(task rem "$TODAY" "$(date +%H:%M)")]}"
check "reminder has Done and Snooze" "Done,Snooze 10 min" "$(ev "$N.find(n => n.title === 'rem').actions.map(a => a.label).join()")"
ev "$N.find(n => n.title === 'rem').actions[1].activate()" >/dev/null; sleep 1
check "snooze sets a time about 10 min ahead" True "$(python3 -I -c "import time;print(590 < float('$(field rem snooze_until)') - time.time() <= 600)")"
check "snooze does not complete the task" false "$(field rem done)"
seed "{\"version\":1,\"tasks\":[$(task again "$TODAY" 00:00 "\"snooze_until\":$(($(date +%s) + 3))")]}"
sleep 4
check "snoozed task reminds again" 1 "$(ev "$N.filter(n => n.title === 'again').length")"
ev "$N.find(n => n.title === 'again').actions[0].activate()" >/dev/null; sleep 1
check "Done button completes the task" true "$(field again done)"

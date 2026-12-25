# Early reminder before the task time, plus the one at the time itself
N="Main.messageTray.getSources().find(s => s.title === 'Todo Fedora').notifications"
seed '{"version":1,"tasks":[]}'
ev "Main.messageTray.getSources().filter(s => s.title === 'Todo Fedora').forEach(s => s.destroy())" >/dev/null
ev "$I._cycleLead(); $I._cycleLead(); $I._leadLabel.text" >/dev/null
check "early reminder setting is saved" 10 "$(python3 -I -c "import json;print(json.load(open('$T/data/fedora-tasks/settings.json'))['lead'])")"
if [ "$(date -d '+9 min' +%F)" = "$TODAY" ]; then
    seed "{\"version\":1,\"tasks\":[$(task early "$TODAY" "$(date -d '+8 min' +%H:%M)")]}"
    ev "$I._rem.from -= 180; $I._refresh(); 1" >/dev/null
    check "early reminder fired" 1 "$(ev "$N.filter(n => n.title === 'early').length")"
    check "early reminder says how long is left" True "$(ev "$N.find(n => n.title === 'early').body" | grep -qE '^Due in [78] min' && echo True || echo False)"
    check "reminder at the task time is still scheduled" true "$(ev "$I._reminderId > 0")"
else
    echo "SKIP early reminder timing (too close to midnight)"
fi
ev "$I._cycleLead(); $I._cycleLead(); $I._cycleLead()" >/dev/null
check "cycles back to Off" Off "$(ev "$I._leadLabel.text")"

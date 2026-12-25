# Alarm rings at the task time until the reminder is dealt with
N="Main.messageTray.getSources().find(s => s.title === 'Todo Fedora').notifications"
clear_all() { seed '{"version":1,"tasks":[]}'; ev "Main.messageTray.getSources().filter(s => s.title === 'Todo Fedora').forEach(s => s.destroy())" >/dev/null; }
due() { seed "{\"version\":1,\"tasks\":[$(task "$1" "$TODAY" "$(date +%H:%M)")]}"; }
clear_all
check "alarm is on by default" On "$(ev "$I._alarmLabel.text")"
due ring
check "alarm rings at the task time" true "$(ev "$I._alarm.ringing")"
ev "$N[0].actions[0].activate()" >/dev/null; sleep 0.5
check "Done stops it" false "$(ev "$I._alarm.ringing")"
clear_all; due close
ev "$N[0].destroy()" >/dev/null; sleep 0.5
check "closing the notification stops it" false "$(ev "$I._alarm.ringing")"
clear_all; ev "$I._toggleAlarm()" >/dev/null; due silent
check "no alarm when switched off" false "$(ev "$I._alarm.ringing")"
check "the reminder still shows" 1 "$(ev "$N.length")"
ev "$I._toggleAlarm()" >/dev/null

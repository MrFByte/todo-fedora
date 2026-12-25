# Todo Fedora

A small daily task list in the GNOME top bar, plus an MCP server so AI assistants can add and manage your tasks.

- The top bar shows today's progress, for example `3/8` with a thin progress bar. It shows a green tick when everything is done.
- Click it to see the day's tasks sorted by time, with untimed tasks at the bottom. Tick a task to strike it through, or delete it. Use the quick-add row to add a task with an optional `HH:MM` time. Use the arrows to view other days.
- Tasks that are past their time and not done are tinted red.
- When a task's time arrives, you get a desktop notification. If the time passes while the screen is locked, it shows when you unlock.
- Tasks that an AI adds through MCP appear in the panel immediately.
- Press `Super+Alt+T` to open the list and type a new task.
- Edit a task to move it to another day or make it repeat (daily, weekdays, weekly, monthly). Edits to a repeating task apply to later days too. Delete removes one day only; set repeat to Never to stop it.
- A repeating task appears on the day it is due, so it does not show when you browse ahead.
- Unfinished tasks from earlier days move to today, marked with their original date. A missed repeating task is not moved once a newer one exists.
- At the task time the alarm ringtone repeats for up to a minute, until you press Done or Snooze or close the notification. It plays even with Do Not Disturb on. Turn it off with **Alarm sound**. It cannot ring while the screen is locked or the computer is asleep.
- Reminders have Done and Snooze 10 min buttons. **Early reminder** adds a warning 5, 10, 15 or 30 minutes ahead.

Targets GNOME Shell 51 on Wayland. Needs `python3`, `flock` and `glib-compile-schemas`, which Fedora Workstation normally includes.

## Install

```bash
./install.sh
```

This links `extension/` into `~/.local/share/gnome-shell/extensions/todo-fedora@local`, creates `~/.local/share/fedora-tasks/`, and prints the MCP config for this folder. It is safe to run again.

On Wayland the shell only discovers a new extension at login. Log out, log back in, and then run:

```bash
gnome-extensions enable todo-fedora@local
```

Because the extension is a symlink, moving or deleting this folder breaks it. Run `./install.sh` again after a move.

## Connect an AI (MCP)

The server starts only when an AI client launches it. Nothing runs in the background.

**Claude Code**

```bash
claude mcp add --scope user todo-fedora -- python3 /path/to/this/folder/mcp_server.py
```

**Claude Desktop** (or any client that takes a JSON config, such as `claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "todo-fedora": {
      "command": "python3",
      "args": ["/path/to/this/folder/mcp_server.py"]
    }
  }
}
```

Replace `/path/to/this/folder` with where you put the project. `./install.sh` prints both snippets with the correct path filled in.

### Tools

| Tool | What it does |
|---|---|
| `add_task(title, date, time?, notes?, repeat?)` | Adds a task. `date` is `YYYY-MM-DD`; `time` is 24-hour `HH:MM` or null. |
| `list_tasks(date?)` | Lists one day's tasks (default today), sorted by time with untimed tasks last. |
| `list_tasks_range(start_date, end_date)` | Lists tasks over an inclusive date range. |
| `update_task(id, title?, date?, time?, notes?, repeat?)` | Changes only the fields given. `time: null` removes the time. |
| `complete_task(id, done=true)` | Marks a task done, or reopens it with `done: false`. |
| `delete_task(id)` | Deletes a task. |
| `get_day_summary(date?)` | Returns done, total, percent and the next upcoming task. |

Invalid dates, times or ids come back as tool errors (`isError: true`) with a message saying what to fix. All dates and times are in your local time zone.

The server supports MCP revision `2026-07-28` (`server/discover`, per-request `_meta`). It also supports the older `initialize` handshake (`2025-11-25` and earlier), so current and older clients both work.

To use a different data file, for example for testing, set `FEDORA_TASKS_FILE=/path/to/tasks.json`.

## Data file

`~/.local/share/fedora-tasks/tasks.json`:

```json
{"version": 1, "tasks": [
  {"id": "…uuid…", "title": "Standup", "date": "2026-12-10", "time": "09:30",
   "done": false, "done_at": null, "notes": null, "created_at": "2026-12-10T08:01:00+01:00"}
]}
```

Both sides write the file atomically: they write a temp file, then rename it over the original. The extension and the MCP server both hold a lock on `tasks.json.lock` during each read-modify-write, so neither overwrites the other. Repeating tasks are stored in a `series` list next to `tasks`. You can edit the file by hand, and the panel reloads when you save.

The popup's Appearance (`auto`, `light` or `dark`), Early reminder and Alarm sound choices are saved separately in `~/.local/share/fedora-tasks/settings.json`, for example `{"theme": "auto", "lead": 10, "alarm": true}`. Auto follows the system style setting (Settings → Appearance).

## Alarm sound

The ringtone is `extension/sounds/alarm.ogg`. It is about 10 seconds long and repeats every 10 seconds, for up to a minute. Its volume follows **System Sounds** in Settings → Sound.

To use a different ringtone, convert it to OGG over that file (GNOME's sound player does not reliably play MP3), then log out and in:

```bash
ffmpeg -y -i your-ringtone.mp3 -c:a libvorbis -q:a 4 extension/sounds/alarm.ogg
```

If your clip is much longer or shorter than 10 seconds, also change `ALARM_REPEAT_S` in `extension/extension.js`.

## Tests

```bash
python3 tests/test_mcp.py     # spawns the server, calls every tool (uses a temp file)
tests/features_test.sh        # feature checks in the same kind of sandbox (about 1 minute)
tests/nested_test.sh          # headless nested GNOME Shell in a sandbox (about 3 minutes)
```

`nested_test.sh` runs a throwaway headless `gnome-shell` on a private D-Bus with temporary data and config directories and in-memory GSettings. Your real session and settings are not touched. It enables the extension there, drives it through the MCP server and the popup's own code, checks reminders, takes screenshots into `tests/out/`, and measures memory.

## Uninstall

```bash
gnome-extensions disable todo-fedora@local
rm ~/.local/share/gnome-shell/extensions/todo-fedora@local      # the symlink
claude mcp remove todo-fedora --scope user                     # if you added it to Claude Code
rm -r ~/.local/share/fedora-tasks                               # optional: deletes your tasks
```

For Claude Desktop, remove the `todo-fedora` entry from its config.

## Future GNOME versions

GNOME Shell refuses to load an extension that does not list its version. When GNOME 52 arrives:

1. Add it to `extension/metadata.json`: `"shell-version": ["51", "52"]`.
2. Log out and in, then check for errors with `journalctl -b -g todo-fedora` or `journalctl -b /usr/bin/gnome-shell | grep -i error`.
3. Run `tests/nested_test.sh`. It exercises every UI path and fails visibly if an API changed.

Check the GNOME porting guide for that release (gjs.guide, "Port Extensions") before assuming nothing changed. The APIs this extension depends on are `PanelMenu.Button`, `PopupMenu.PopupBaseMenuItem`, `MessageTray.Source` and `Notification`, `St.Button`, `St.Entry`, `St.ScrollView`, and `misc/loginManager.js`.

## License and credit

Built by **Farhan Mahmood**.

Released under the [MIT License](LICENSE). You may use, change and share it, including commercially. Keep the copyright notice and license text in any copy, which is how the builder stays credited.

The alarm ringtone (`extension/sounds/alarm.ogg`, from a clip by xomxomski) is not the builder's work and is not covered by the MIT License. It stays under the terms of the site it came from. Check those terms before sharing it, or replace it with your own sound.

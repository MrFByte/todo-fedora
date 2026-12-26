# Todo Fedora

**A productivity powerhouse for your GNOME top bar.** Plan your day, stay on schedule and let your AI assistant manage the list with you, without opening another app.

## Why it gets more done

- **Always in sight.** Live progress such as `3/8` sits in the top bar, with a green tick when you finish.
- **Capture in seconds.** Press `Super+Alt+T`, type the task, add a time if you like.
- **Never miss a slot.** Alarms, early warnings, Done and Snooze buttons, and overdue tasks tinted red.
- **Nothing slips.** Unfinished tasks carry over to today.
- **Routines on autopilot.** Repeat daily, on weekdays, weekly or monthly.
- **AI built in.** An MCP server lets assistants add, reschedule, complete and summarize your tasks. Changes show in the panel instantly.
- **Local.** Your tasks live in a JSON file on your machine. A connected AI client can read them.

## Install

Needs GNOME Shell 51 on Wayland, plus `python3`, `flock` and `glib-compile-schemas` (normally included in Fedora Workstation).

```bash
./install.sh
```

Log out and back in, then:

```bash
gnome-extensions enable todo-fedora@local
```

The extension is a symlink to this folder. If you move the folder, run `./install.sh` again.

## Connect your AI

For Claude Code:

```bash
claude mcp add --scope user todo-fedora -- python3 /path/to/this/folder/mcp_server.py
```

For Claude Desktop and other JSON-configured clients:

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

`./install.sh` prints both with your path filled in. The server runs only when a client launches it.

| Tool | What it does |
|---|---|
| `add_task` | Add a task, with optional time, notes and repeat |
| `list_tasks` | List one day (default today) |
| `list_tasks_range` | List a range of dates |
| `update_task` | Edit or reschedule a task |
| `complete_task` | Mark done or reopen |
| `delete_task` | Delete a task |
| `get_day_summary` | Progress and the next task |

Then just ask: *"Plan my afternoon"* or *"Move the report to Friday"*.

## Good to know

- **Repeating tasks** appear on the day they are due, not when you browse ahead. Delete removes one day; set repeat to Never to stop the series.
- **Alarm** repeats for up to a minute and plays even in Do Not Disturb. It cannot ring while the screen is locked or the computer is asleep. Turn it off with **Alarm sound**.
- **Settings** in the popup: appearance, early reminder (5 to 30 minutes) and alarm sound.
- **Data** is in `~/.local/share/fedora-tasks/`. Edit `tasks.json` by hand if you like; the panel reloads on save. The panel and MCP server lock the file, so they don't overwrite each other.
- **Your own ringtone:** convert it to OGG over the bundled one, then log out and in. For clips far from 10 seconds, also change `ALARM_REPEAT_S` in `extension/extension.js`.

  ```bash
  ffmpeg -y -i your-ringtone.mp3 -c:a libvorbis -q:a 4 extension/sounds/alarm.ogg
  ```

## Development

```bash
python3 tests/test_mcp.py     # MCP server
tests/features_test.sh        # features, about 1 minute
tests/nested_test.sh          # headless GNOME Shell, about 3 minutes
```

The tests use temporary data, not your tasks. For a new GNOME version, add it to `shell-version` in `extension/metadata.json` and run the tests.

## Uninstall

```bash
gnome-extensions disable todo-fedora@local
rm ~/.local/share/gnome-shell/extensions/todo-fedora@local
claude mcp remove todo-fedora --scope user
rm -r ~/.local/share/fedora-tasks    # optional: deletes your tasks
```

## License and credit

Built by **Farhan Mahmood**.

Released under the [MIT License](LICENSE). Use, change and share it, including commercially. Keep the copyright notice and license text in any copy.

The alarm ringtone (`extension/sounds/alarm.ogg`, from a clip by xomxomski) is not covered by the MIT License. It stays under its source site's terms, so check them before sharing, or use your own sound.

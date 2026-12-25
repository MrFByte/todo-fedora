#!/usr/bin/env python3

import datetime as dt
import fcntl
import json
import os
import re
import sys
import tempfile
import uuid
from contextlib import contextmanager

SERVER_NAME = "todo-fedora"
SERVER_VERSION = "1.0.0"
MODERN_VERSION = "2026-07-28"
LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]
SUPPORTED_VERSIONS = [MODERN_VERSION] + LEGACY_VERSIONS
META_VERSION = "io.modelcontextprotocol/protocolVersion"

DATA_FILE = os.environ.get("FEDORA_TASKS_FILE") or os.path.join(
    os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share"),
    "fedora-tasks", "tasks.json")

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


def log(*args):
    print("[todo-fedora]", *args, file=sys.stderr, flush=True)


class ToolError(Exception):
    pass


@contextmanager
def locked_store():
    os.makedirs(os.path.dirname(DATA_FILE), exist_ok=True)
    with open(DATA_FILE + ".lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            data = read_store()
            yield data
            if data.pop("_dirty", False):
                write_store(data)
        finally:
            fcntl.flock(lock, fcntl.LOCK_UN)


def read_store():
    try:
        with open(DATA_FILE, encoding="utf-8") as f:
            data = json.load(f)
    except FileNotFoundError:
        return {"version": 1, "tasks": []}
    except (json.JSONDecodeError, UnicodeDecodeError) as e:
        raise ToolError(f"Task file {DATA_FILE} is not valid JSON ({e}). "
                        "Fix or remove it.")
    if not isinstance(data, dict) or not isinstance(data.get("tasks"), list):
        raise ToolError(f"Task file {DATA_FILE} has an unexpected format.")
    return data


def write_store(data):
    d = os.path.dirname(DATA_FILE)
    fd, tmp = tempfile.mkstemp(prefix=".tasks-", suffix=".tmp", dir=d)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=1, ensure_ascii=False)
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, DATA_FILE)
    except BaseException:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass
        raise


def now_iso():
    return dt.datetime.now().astimezone().isoformat(timespec="seconds")


def today():
    return dt.date.today().isoformat()


def v_date(value, field="date"):
    if not isinstance(value, str) or not DATE_RE.match(value):
        raise ToolError(f"'{field}' must be a date in YYYY-MM-DD format, got {value!r}.")
    try:
        dt.date.fromisoformat(value)
    except ValueError:
        raise ToolError(f"'{field}' is not a real calendar date: {value!r}.")
    return value


def v_time(value):
    if value is None or value == "":
        return None
    if not isinstance(value, str) or not TIME_RE.match(value):
        raise ToolError(f"'time' must be 24-hour HH:MM (e.g. 09:30) or null, got {value!r}.")
    return value


def v_title(value):
    if not isinstance(value, str) or not value.strip():
        raise ToolError("'title' must be a non-empty string.")
    return value.strip()


def v_notes(value):
    if value is None:
        return None
    if not isinstance(value, str):
        raise ToolError("'notes' must be a string.")
    return value


REPEATS = ["daily", "weekdays", "weekly", "monthly"]


def v_repeat(value):
    if value in (None, "", "none"):
        return None
    if value not in REPEATS:
        raise ToolError(f"'repeat' must be one of {', '.join(REPEATS)}, none or null, got {value!r}.")
    return value


def set_repeat(data, task, repeat):
    series = data.setdefault("series", [])
    s = next((s for s in series if s["id"] == task.get("series")), None)
    if repeat is None:
        if s:
            series.remove(s)
        task.pop("series", None)
        task.pop("series_date", None)
        return
    if s is None:
        s = {"id": str(uuid.uuid4()), "start": task["date"], "last": task["date"]}
        series.append(s)
        task["series"] = s["id"]
        task["series_date"] = task["date"]
    elif s["repeat"] != repeat:
        s["start"] = task["date"]
    s.update(title=task["title"], time=task["time"], notes=task["notes"], repeat=repeat)


def with_repeat(data, task):
    repeats = {s["id"]: s["repeat"] for s in data.get("series", [])}
    return {**task, "repeat": repeats.get(task.get("series"))}


def find(data, task_id):
    if not isinstance(task_id, str):
        raise ToolError("'id' must be a string.")
    for t in data["tasks"]:
        if t.get("id") == task_id:
            return t
    raise ToolError(f"No task with id {task_id!r}. Use list_tasks to find ids.")


def sort_key(t):
    return (t.get("time") is None, t.get("time") or "", t.get("created_at") or "")


def day_tasks(data, date):
    return sorted((t for t in data["tasks"] if t.get("date") == date), key=sort_key)


def t_add_task(a):
    task = {
        "id": str(uuid.uuid4()),
        "title": v_title(a.get("title")),
        "date": v_date(a.get("date")),
        "time": v_time(a.get("time")),
        "done": False,
        "done_at": None,
        "notes": v_notes(a.get("notes")),
        "created_at": now_iso(),
    }
    repeat = v_repeat(a.get("repeat"))
    with locked_store() as data:
        data["tasks"].append(task)
        if repeat:
            set_repeat(data, task, repeat)
        data["_dirty"] = True
        return {"task": with_repeat(data, task)}


def t_list_tasks(a):
    date = v_date(a.get("date") or today())
    with locked_store() as data:
        tasks = [with_repeat(data, t) for t in day_tasks(data, date)]
    return {"date": date, "tasks": tasks}


def t_list_tasks_range(a):
    start = v_date(a.get("start_date"), "start_date")
    end = v_date(a.get("end_date"), "end_date")
    if end < start:
        raise ToolError("'end_date' must be on or after 'start_date'.")
    with locked_store() as data:
        tasks = sorted((t for t in data["tasks"] if start <= t.get("date", "") <= end),
                       key=lambda t: (t.get("date"),) + sort_key(t))
        tasks = [with_repeat(data, t) for t in tasks]
    return {"start_date": start, "end_date": end, "tasks": tasks}


def t_update_task(a):
    changes = {}
    if "title" in a:
        changes["title"] = v_title(a["title"])
    if "date" in a:
        changes["date"] = v_date(a["date"])
    if "time" in a:
        changes["time"] = v_time(a["time"])
    if "notes" in a:
        changes["notes"] = v_notes(a["notes"])
    if not changes and "repeat" not in a:
        raise ToolError("Nothing to update: give at least one of title, date, time, notes, repeat.")
    repeat = v_repeat(a.get("repeat"))
    with locked_store() as data:
        task = find(data, a.get("id"))
        if any(task.get(k) != changes[k] for k in ("date", "time") if k in changes):
            task.pop("snooze_until", None)
        task.update(changes)
        if "repeat" not in a:
            repeat = with_repeat(data, task)["repeat"]
        set_repeat(data, task, repeat)
        data["_dirty"] = True
        return {"task": with_repeat(data, task)}


def t_complete_task(a):
    done = a.get("done", True)
    if not isinstance(done, bool):
        raise ToolError("'done' must be true or false.")
    with locked_store() as data:
        task = find(data, a.get("id"))
        task["done"] = done
        task["done_at"] = now_iso() if done else None
        data["_dirty"] = True
    return {"task": task}


def t_delete_task(a):
    with locked_store() as data:
        task = find(data, a.get("id"))
        data["tasks"].remove(task)
        data["_dirty"] = True
    return {"deleted": task}


def t_get_day_summary(a):
    date = v_date(a.get("date") or today())
    with locked_store() as data:
        tasks = day_tasks(data, date)
    total = len(tasks)
    done = sum(1 for t in tasks if t.get("done"))
    pending = [t for t in tasks if not t.get("done")]
    now = dt.datetime.now()
    if date == now.date().isoformat():
        hhmm = now.strftime("%H:%M")
        upcoming = [t for t in pending if t.get("time") and t["time"] >= hhmm]
    elif date > today():
        upcoming = [t for t in pending if t.get("time")]
    else:
        upcoming = []
    return {
        "date": date,
        "done": done,
        "total": total,
        "percent": round(100 * done / total) if total else 0,
        "next_task": upcoming[0] if upcoming else None,
        "untimed_pending": sum(1 for t in pending if not t.get("time")),
    }


DATE_S = {"type": "string", "pattern": r"^\d{4}-\d{2}-\d{2}$",
          "description": "Calendar date in YYYY-MM-DD (local time)."}
TIME_S = {"type": ["string", "null"], "pattern": r"^([01]\d|2[0-3]):[0-5]\d$",
          "description": "Optional 24-hour local time HH:MM, e.g. 14:30. Null or omitted means no fixed time."}
ID_S = {"type": "string", "description": "Task id (UUID) as returned by add_task or list_tasks."}


REPEAT_S = {"type": ["string", "null"], "enum": REPEATS + ["none", None],
            "description": "How the task repeats. 'none' or null means it does not."}


def obj(props, required=()):
    return {"type": "object", "properties": props, "required": list(required),
            "additionalProperties": False}


TOOLS = [
    ("add_task", t_add_task,
     "Add a task to the user's Todo Fedora list (shown in their GNOME top bar). "
     "Use the user's local date. A task with a time triggers a desktop reminder at that time.",
     obj({"title": {"type": "string", "minLength": 1, "description": "Short task title."},
          "date": DATE_S, "time": TIME_S,
          "notes": {"type": "string", "description": "Optional longer notes."},
          "repeat": REPEAT_S},
         ["title", "date"]), False),
    ("list_tasks", t_list_tasks,
     "List all tasks for one date, sorted by time (untimed tasks last). Defaults to today.",
     obj({"date": {**DATE_S, "description": "Date to list (YYYY-MM-DD). Defaults to today."}}), True),
    ("list_tasks_range", t_list_tasks_range,
     "List tasks between two dates, inclusive, sorted by date then time.",
     obj({"start_date": DATE_S, "end_date": DATE_S}, ["start_date", "end_date"]), True),
    ("update_task", t_update_task,
     "Change a task's title, date, time, notes or repeat. Only the fields given are changed. "
     "Pass time: null to remove the time.",
     obj({"id": ID_S, "title": {"type": "string", "minLength": 1}, "date": DATE_S,
          "time": TIME_S, "notes": {"type": ["string", "null"]}, "repeat": REPEAT_S}, ["id"]), False),
    ("complete_task", t_complete_task,
     "Mark a task done (default) or not done (done: false).",
     obj({"id": ID_S, "done": {"type": "boolean", "default": True,
                                "description": "true = done, false = reopen."}}, ["id"]), False),
    ("delete_task", t_delete_task,
     "Permanently delete a task. For a repeating task this removes one occurrence; "
     "to stop it repeating, first call update_task with repeat: 'none'.",
     obj({"id": ID_S}, ["id"]), False),
    ("get_day_summary", t_get_day_summary,
     "Progress for a date: done, total, percent, and the next upcoming timed task that is not done. "
     "Defaults to today.",
     obj({"date": {**DATE_S, "description": "Date (YYYY-MM-DD). Defaults to today."}}), True),
]
TOOL_FUNCS = {name: fn for name, fn, *_ in TOOLS}


def tool_list():
    out = []
    for name, _fn, desc, schema, read_only in TOOLS:
        out.append({
            "name": name, "description": desc, "inputSchema": schema,
            "annotations": {"readOnlyHint": read_only,
                            "destructiveHint": name == "delete_task",
                            "openWorldHint": False},
        })
    return out


def call_tool(params):
    name = params.get("name")
    if name not in TOOL_FUNCS:
        raise RpcError(-32602, f"Unknown tool: {name}")
    args = params.get("arguments") or {}
    if not isinstance(args, dict):
        raise RpcError(-32602, "'arguments' must be an object")
    try:
        result = TOOL_FUNCS[name](args)
        is_error = False
        text = json.dumps(result, ensure_ascii=False)
    except ToolError as e:
        result, is_error, text = None, True, str(e)
    except OSError as e:
        log("I/O error:", e)
        result, is_error, text = None, True, f"Could not access task file: {e}"
    out = {"content": [{"type": "text", "text": text}], "isError": is_error}
    if result is not None:
        out["structuredContent"] = result
    return out


class RpcError(Exception):
    def __init__(self, code, message, data=None):
        super().__init__(message)
        self.code, self.message, self.data = code, message, data


SERVER_INFO = {"name": SERVER_NAME, "title": "Todo Fedora", "version": SERVER_VERSION}
INSTRUCTIONS = ("Manages the user's daily task list shown in their GNOME top bar. "
                "Dates are YYYY-MM-DD and times HH:MM in the user's local time zone.")


class Server:
    def __init__(self):
        self.legacy = False

    def check_version(self, params):
        meta = params.get("_meta") if isinstance(params, dict) else None
        version = meta.get(META_VERSION) if isinstance(meta, dict) else None
        if version is None:
            return
        if version not in SUPPORTED_VERSIONS:
            raise RpcError(-32022, "Unsupported protocol version",
                           {"supported": SUPPORTED_VERSIONS, "requested": version})

    def handle(self, method, params):
        modern = {"resultType": "complete"}
        if method == "initialize":
            requested = params.get("protocolVersion")
            self.legacy = True
            return {
                "protocolVersion": requested if requested in LEGACY_VERSIONS else LEGACY_VERSIONS[0],
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": SERVER_INFO,
                "instructions": INSTRUCTIONS,
            }
        if method == "ping":
            return {}
        self.check_version(params)
        extra = {} if self.legacy else modern
        if method == "server/discover":
            return {**modern, "supportedVersions": SUPPORTED_VERSIONS,
                    "capabilities": {"tools": {}},
                    "instructions": INSTRUCTIONS,
                    "ttlMs": 3600000, "cacheScope": "private",
                    "_meta": {"io.modelcontextprotocol/serverInfo": SERVER_INFO}}
        if method == "tools/list":
            out = {**extra, "tools": tool_list()}
            if not self.legacy:
                out.update(ttlMs=3600000, cacheScope="private")
            return out
        if method == "tools/call":
            if not isinstance(params.get("name"), str):
                raise RpcError(-32602, "'name' is required")
            return {**extra, **call_tool(params)}
        raise RpcError(-32601, f"Method not found: {method}")

    def process(self, line):
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            return {"jsonrpc": "2.0", "id": None,
                    "error": {"code": -32700, "message": "Parse error"}}
        if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0" or "method" not in msg:
            if isinstance(msg, dict) and "method" not in msg and ("result" in msg or "error" in msg):
                return None
            return {"jsonrpc": "2.0", "id": msg.get("id") if isinstance(msg, dict) else None,
                    "error": {"code": -32600, "message": "Invalid Request"}}
        if "id" not in msg:
            return None
        params = msg.get("params") or {}
        try:
            if not isinstance(params, dict):
                raise RpcError(-32602, "params must be an object")
            return {"jsonrpc": "2.0", "id": msg["id"], "result": self.handle(msg["method"], params)}
        except RpcError as e:
            err = {"code": e.code, "message": e.message}
            if e.data is not None:
                err["data"] = e.data
            return {"jsonrpc": "2.0", "id": msg["id"], "error": err}
        except Exception as e:
            log("internal error:", repr(e))
            return {"jsonrpc": "2.0", "id": msg["id"],
                    "error": {"code": -32603, "message": f"Internal error: {e}"}}


def main():
    server = Server()
    out = sys.stdout
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        reply = server.process(line)
        if reply is not None:
            out.write(json.dumps(reply, ensure_ascii=False, separators=(",", ":")) + "\n")
            out.flush()


if __name__ == "__main__":
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        main()
    except KeyboardInterrupt:
        pass

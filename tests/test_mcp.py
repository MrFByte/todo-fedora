#!/usr/bin/env python3

import datetime as dt
import json
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.join(HERE, "..", "mcp_server.py")
TODAY = dt.date.today().isoformat()
TOMORROW = (dt.date.today() + dt.timedelta(days=1)).isoformat()


class Client:
    def __init__(self, data_file, meta=None):
        env = dict(os.environ, FEDORA_TASKS_FILE=data_file)
        self.p = subprocess.Popen([sys.executable, SERVER], stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                  text=True, env=env)
        self.n = 0
        self.meta = meta

    def send(self, msg):
        self.p.stdin.write(json.dumps(msg) + "\n")
        self.p.stdin.flush()

    def rpc(self, method, params=None):
        self.n += 1
        params = dict(params or {})
        if self.meta:
            params["_meta"] = self.meta
        self.send({"jsonrpc": "2.0", "id": self.n, "method": method, "params": params})
        line = self.p.stdout.readline()
        reply = json.loads(line)
        assert reply["id"] == self.n, reply
        return reply

    def call(self, name, **args):
        r = self.rpc("tools/call", {"name": name, "arguments": args})
        assert "result" in r, r
        return r["result"]

    def close(self):
        self.p.stdin.close()
        rc = self.p.wait(timeout=5)
        assert rc == 0, (rc, self.p.stderr.read())


def ok(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + (f"  ({detail})" if detail and not cond else ""))
    if not cond:
        global failures
        failures += 1


failures = 0


def main():
    tmp = tempfile.mkdtemp()
    data_file = os.path.join(tmp, "tasks.json")

    c = Client(data_file)
    r = c.rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                             "clientInfo": {"name": "test", "version": "0"}})
    ok("initialize negotiates requested legacy version",
       r["result"]["protocolVersion"] == "2025-06-18", r)
    c.send({"jsonrpc": "2.0", "method": "notifications/initialized"})
    ok("ping", c.rpc("ping")["result"] == {})

    tools = c.rpc("tools/list")["result"]["tools"]
    names = sorted(t["name"] for t in tools)
    ok("tools/list has 7 tools", names == sorted([
        "add_task", "list_tasks", "list_tasks_range", "update_task",
        "complete_task", "delete_task", "get_day_summary"]), names)
    ok("every tool has description and object schema",
       all(t["description"] and t["inputSchema"]["type"] == "object" for t in tools))

    a = c.call("add_task", title="Standup", date=TODAY, time="23:58")
    ok("add_task timed", not a["isError"] and a["structuredContent"]["task"]["time"] == "23:58", a)
    t1 = a["structuredContent"]["task"]["id"]
    b = c.call("add_task", title="Read book", date=TODAY, notes="ch. 3")
    ok("add_task untimed", not b["isError"] and b["structuredContent"]["task"]["time"] is None, b)
    t2 = b["structuredContent"]["task"]["id"]
    e = c.call("add_task", title="Early", date=TODAY, time="00:01")
    t3 = e["structuredContent"]["task"]["id"]
    c.call("add_task", title="Tomorrow thing", date=TOMORROW, time="09:00")

    lst = c.call("list_tasks")["structuredContent"]
    order = [t["title"] for t in lst["tasks"]]
    ok("list_tasks defaults to today, sorted by time, untimed last",
       lst["date"] == TODAY and order == ["Early", "Standup", "Read book"], order)
    rng = c.call("list_tasks_range", start_date=TODAY, end_date=TOMORROW)["structuredContent"]
    ok("list_tasks_range covers both days", len(rng["tasks"]) == 4, rng)

    u = c.call("update_task", id=t2, title="Read novel", time="12:00")
    ok("update_task", u["structuredContent"]["task"]["title"] == "Read novel"
       and u["structuredContent"]["task"]["time"] == "12:00", u)
    u = c.call("update_task", id=t2, time=None)
    ok("update_task time=null clears time", u["structuredContent"]["task"]["time"] is None, u)

    d = c.call("complete_task", id=t3)
    ok("complete_task", d["structuredContent"]["task"]["done"] is True
       and d["structuredContent"]["task"]["done_at"], d)
    s = c.call("get_day_summary")["structuredContent"]
    ok("get_day_summary 1/3 = 33%", (s["done"], s["total"], s["percent"]) == (1, 3, 33), s)
    ok("get_day_summary next_task is Standup",
       s["next_task"] is not None and s["next_task"]["id"] == t1, s)
    d = c.call("complete_task", id=t3, done=False)
    ok("complete_task done=false reopens",
       d["structuredContent"]["task"]["done"] is False and d["structuredContent"]["task"]["done_at"] is None)

    x = c.call("delete_task", id=t1)
    ok("delete_task", not x["isError"])
    ok("deleted task gone", len(c.call("list_tasks")["structuredContent"]["tasks"]) == 2)

    rc = Client(os.path.join(tmp, "repeat.json"))
    r = rc.call("add_task", title="Gym", date=TODAY, repeat="weekly")["structuredContent"]["task"]
    ok("add_task repeat", r["repeat"] == "weekly" and r["series"], r)
    r = rc.call("update_task", id=r["id"], title="Swim")["structuredContent"]["task"]
    with open(os.path.join(tmp, "repeat.json")) as f:
        series = json.load(f)["series"]
    ok("update_task renames the series", r["repeat"] == "weekly" and series[0]["title"] == "Swim", series)
    r = rc.call("update_task", id=r["id"], repeat="none")["structuredContent"]["task"]
    with open(os.path.join(tmp, "repeat.json")) as f:
        series = json.load(f)["series"]
    ok("repeat none stops the series", r["repeat"] is None and series == [], series)
    ok("bad repeat -> isError", rc.call("add_task", title="x", date=TODAY, repeat="hourly")["isError"])
    rc.close()

    for label, args in [
        ("bad date format", dict(name="add_task", title="x", date="10/12/2026")),
        ("impossible date", dict(name="add_task", title="x", date="2026-02-30")),
        ("bad time", dict(name="add_task", title="x", date=TODAY, time="25:00")),
        ("empty title", dict(name="add_task", title="  ", date=TODAY)),
        ("unknown id", dict(name="delete_task", id="nope")),
        ("range reversed", dict(name="list_tasks_range", start_date=TOMORROW, end_date=TODAY)),
        ("update nothing", dict(name="update_task", id=t2)),
    ]:
        name = args.pop("name")
        r = c.call(name, **args)
        ok(f"error: {label} -> isError", r["isError"] is True, r)
        print("     ", r["content"][0]["text"])
    r = c.rpc("tools/call", {"name": "nope", "arguments": {}})
    ok("unknown tool -> JSON-RPC -32602", r.get("error", {}).get("code") == -32602, r)
    r = c.rpc("bogus/method")
    ok("unknown method -> -32601", r.get("error", {}).get("code") == -32601, r)
    c.close()

    m = Client(data_file, meta={"io.modelcontextprotocol/protocolVersion": "2026-07-28",
                                "io.modelcontextprotocol/clientCapabilities": {}})
    r = m.rpc("server/discover")["result"]
    ok("server/discover", "2026-07-28" in r["supportedVersions"] and r["resultType"] == "complete"
       and "ttlMs" in r, r)
    r = m.rpc("tools/list")["result"]
    ok("modern tools/list has resultType/ttlMs/cacheScope",
       r["resultType"] == "complete" and "ttlMs" in r and r["cacheScope"] == "private")
    r = m.call("get_day_summary", date=TODAY)
    ok("modern tools/call", r["resultType"] == "complete" and r["structuredContent"]["total"] == 2, r)
    m.meta = {"io.modelcontextprotocol/protocolVersion": "1999-01-01",
              "io.modelcontextprotocol/clientCapabilities": {}}
    r = m.rpc("tools/list")
    ok("unsupported version -> -32022", r.get("error", {}).get("code") == -32022, r)
    m.close()

    with open(data_file) as f:
        stored = json.load(f)
    ok("file format {version:1, tasks:[...]}",
       stored["version"] == 1 and len(stored["tasks"]) == 3)
    ok("all fields present", all(set(t) >= {"id", "title", "date", "time", "done", "done_at",
                                             "notes", "created_at"} for t in stored["tasks"]))
    leftovers = [f for f in os.listdir(tmp) if f.endswith(".tmp")]
    ok("no temp files left behind", not leftovers, leftovers)

    print(f"\n{'ALL PASSED' if not failures else f'{failures} FAILED'}")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()

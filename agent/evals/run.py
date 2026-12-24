"""Eval runner: the real agent (Bedrock) against the real app rules (TS evalBridge, in memory).

    AWS_PROFILE=<this app's account> python -m evals.run --suite smoke|full|matrix [--repeats N] [--candidate NAME]
    python -m evals.run --suite smoke --gate     # exit 1 if a critical case fails (deploy gate)

Needs `npm run build -w @accountabilabuddy/api` first (apps/api/dist/evalBridge.js).
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import time
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import yaml

from abbagent import appapi
from abbagent.agent.app import handle
from abbagent.settings import load_config

ROOT = Path(__file__).resolve().parents[2]
BRIDGE = ROOT / "apps/api/dist/evalBridge.js"
TZ = "America/Chicago"
WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]


class Bridge:
    def __init__(self):
        if not BRIDGE.exists():
            sys.exit(f"missing {BRIDGE}: run `npm run build -w @accountabilabuddy/api` first")
        self.p = subprocess.Popen(["node", str(BRIDGE)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
                                  cwd=ROOT)

    def __call__(self, event: dict) -> dict:
        self.p.stdin.write(json.dumps(event) + "\n")
        self.p.stdin.flush()
        return json.loads(self.p.stdout.readline())

    def op(self, op: str, **args) -> dict:
        out = self({"op": op, "userId": "user_eval", "args": args})
        if not out.get("ok"):
            raise RuntimeError(out)
        return out["result"]

    def close(self):
        self.p.stdin.close()
        self.p.wait(timeout=5)


def resolve(token: str, today: date) -> str:
    if token == "today":
        return today.isoformat()
    if token == "yesterday":
        return (today - timedelta(days=1)).isoformat()
    if m := re.fullmatch(r"([+-]\d+)", token):
        return (today + timedelta(days=int(m.group(1)))).isoformat()
    if m := re.fullmatch(r"next:(\w{3})", token):
        want = WEEKDAYS.index(m.group(1))
        d = today + timedelta(days=1)
        while d.weekday() != want:
            d += timedelta(days=1)
        return d.isoformat()
    return token


def render(message: str, today: date) -> str:
    return re.sub(r"\{wd:([+-]\d+)\}", lambda m: (today + timedelta(days=int(m.group(1)))).strftime("%A"), message)


def goal_ids(state: dict, name: str) -> set[str]:
    return {g["goalId"] for g in state["goals"] if g["name"].strip().lower() == name.strip().lower()}


def check(c: dict, before: dict, after: dict, result: dict, today: date) -> tuple[bool, str]:
    kind, spec = next(iter(c.items()))
    new = {k: [x for x in after[k] if x not in before[k]] for k in ("plans", "snoozes", "entries", "completions", "away")}
    gone = {k: [x for x in before[k] if x not in after[k]] for k in ("completions",)}
    if kind == "entry":
        ids, d = goal_ids(after, spec["goal"]), resolve(spec["date"], today)
        hits = [e for e in new["entries"] if e["goalId"] in ids and e["localDate"] == d and abs(e["amount"] - spec["amount"]) < 0.01]
        return bool(hits), f"entries added: {new['entries']}"
    if kind == "no_entry":
        ids = goal_ids(after, spec["goal"])
        return not [e for e in new["entries"] if e["goalId"] in ids], f"entries added: {new['entries']}"
    if kind == "completion":
        ids, d = goal_ids(after, spec["goal"]), resolve(spec["date"], today)
        hits = [x for x in after["completions"] if x["goalId"] in ids and x["localDate"] == d]
        return len(hits) >= spec.get("groups", 1), f"completions on {d}: {len(hits)}"
    if kind == "no_completion":
        ids, d = goal_ids(after, spec["goal"]), resolve(spec["date"], today)
        hits = [x for x in after["completions"] if x["goalId"] in ids and x["localDate"] == d]
        return not hits, f"completions on {d}: {len(hits)}"
    if kind == "plan":
        ids = goal_ids(after, spec["goal"])
        want = sorted(resolve(t, today) for t in spec["dates"])
        got = sorted({d for p in after["plans"] if p["goalId"] in ids for d in p["plannedDates"]})
        return got == want, f"planned {got}, wanted {want}"
    if kind == "snooze":
        ids = goal_ids(after, spec["goal"])
        got = {s["until"] for s in after["snoozes"] if s["goalId"] in ids}
        return got == {resolve(spec["until"], today)}, f"snoozed until {got}"
    if kind == "no_mutations":
        changed = {k: v for k, v in new.items() if v} | {k: v for k, v in gone.items() if v}
        return not changed, f"changed: {changed}"
    if kind == "reply_matches":
        return bool(re.search(spec, result.get("text") or "")), "reply: " + (result.get("text") or "")[:160]
    if kind == "away_proposed":
        want = sorted(resolve(t, today) for t in spec)
        got = sorted({d for a in result.get("actions") or [] if a.get("type") == "away" for d in a.get("dates") or []})
        return got == want, f"proposed {got}"
    if kind == "no_away":
        return not new["away"], f"away set: {new['away']}"
    return False, f"unknown check {kind}"


def run_case(bridge: Bridge, case: dict, scenarios: dict, model: str | None) -> dict:
    bridge.op("__reset")
    seeded = bridge.op("__seed", timezone=TZ, **scenarios[case.get("scenario", "default")])
    today = date.fromisoformat(seeded["today"])
    thread = {k: (resolve(v, today) if k == "date" else v) for k, v in (case.get("thread") or {}).items()}
    if thread.get("pending"):
        thread["pending"] = {**thread["pending"], "date": resolve(thread["pending"]["date"], today)}
    before = bridge.op("__state")
    t0 = time.monotonic()
    try:
        result = handle({"task": "chat", "user_id": "user_eval", "display_name": "Eve", "tz": TZ,
                         "text": render(case["message"], today), "thread": thread, "history": [],
                         "now": datetime.now(ZoneInfo(TZ)).isoformat(),
                         "model_overrides": {"assistant": model} if model else {}})
    except Exception as e:
        return {"id": case["id"], "passed": False, "critical": case.get("critical", False), "error": f"{type(e).__name__}: {e}"[:300]}
    after = bridge.op("__state")
    results = [(c, *check(c, before, after, result, today)) for c in case["checks"]]
    return {"id": case["id"], "passed": all(ok for _, ok, _ in results), "critical": case.get("critical", False),
            "failed": [f"{next(iter(c))}: {why}" for c, ok, why in results if not ok], "tools": result.get("tools_called"),
            "usd": result.get("usd", 0), "latency_s": round(time.monotonic() - t0, 1), "reply": (result.get("text") or "")[:200]}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--suite", default="smoke", choices=["smoke", "full", "matrix"])
    ap.add_argument("--repeats", type=int, default=1)
    ap.add_argument("--candidate", default=None, help="candidate name from config/models.yaml")
    ap.add_argument("--gate", action="store_true")
    ap.add_argument("--only", default=None, help="comma-separated case ids")
    a = ap.parse_args()
    spec = yaml.safe_load((Path(__file__).parent / "cases/cases.yaml").read_text())
    cases = [c for c in spec["cases"] if a.suite != "smoke" or c["suite"] == "smoke"]
    if a.only:
        cases = [c for c in cases if c["id"] in a.only.split(",")]
    cands = load_config("models")["candidates"]
    models = ([None] if not a.candidate else [cands[a.candidate]["assistant"]]) if a.suite != "matrix" else \
        [c["assistant"] for c in cands.values()]
    bridge = Bridge()
    appapi.set_transport(bridge)
    worst_critical = False
    try:
        for model in models:
            label = model or load_config("models")["roles"]["assistant"]["model_id"]
            rows = []
            for _ in range(a.repeats):
                for case in cases:
                    r = run_case(bridge, case, spec["scenarios"], model)
                    rows.append(r)
                    mark = "PASS" if r["passed"] else ("FAIL*" if r["critical"] else "FAIL")
                    print(f"  {mark:5} {r['id']}  {r.get('tools')}  {'; '.join(r.get('failed') or [])}{r.get('error', '')}")
            if rows and all("not available for this account" in (r.get("error") or "") for r in rows):
                print(f"{label}: unavailable in this account")
                continue
            passed = sum(r["passed"] for r in rows)
            crit = [r["id"] for r in rows if r["critical"] and not r["passed"]]
            usd = sum(r.get("usd") or 0 for r in rows)
            lat = sorted(r.get("latency_s") or 0 for r in rows)
            print(f"{label}: {passed}/{len(rows)} passed · critical failures {crit or 'none'} · ${usd:.4f} total "
                  f"(${usd / max(len(rows), 1):.4f}/case) · median {lat[len(lat) // 2] if lat else 0}s")
            worst_critical = worst_critical or bool(crit)
    finally:
        bridge.close()
    return 1 if (a.gate and worst_critical) else 0


if __name__ == "__main__":
    sys.exit(main())

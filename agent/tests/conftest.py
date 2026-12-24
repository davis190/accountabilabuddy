import json
import os

import pytest

os.environ.setdefault("SECRET_SLACK_TEAM_ID", "T1")
os.environ.setdefault("SECRET_SLACK_SIGNING_SECRET", "shh")
os.environ.setdefault("SECRET_SLACK_BOT_TOKEN", "xoxb-test")
os.environ.setdefault("SECRET_SLACK_APP_ID", "A1")

from abbagent import appapi, state
from abbagent.slack import api as slack

LINK = {"userId": "u1", "teamId": "T1", "slackUserId": "U1", "channelId": "G1", "checkInEnabled": True,
        "checkInLocalTime": "20:00", "weeklyRecapEnabled": True, "paused": False}


class FakeApp:
    """Stands in for the TypeScript agent operations: records calls, returns canned or custom results."""

    def __init__(self):
        self.calls: list[dict] = []
        self.results: dict = {
            "resolve_slack_user": lambda a: {"linked": True, "userId": "u1", "displayName": "Ada",
                                             "timezone": "America/Chicago", "link": dict(LINK)}
            if a.get("slackUserId") == "U1" else {"linked": False},
            "log_goal": lambda a: {"logged": True, "goal": "Run", "date": a.get("date") or "2026-12-24",
                                   "results": [{"group": "Runners", "pace": "10 / 1,000 miles — 5 miles behind pace"}]},
            "checkin": lambda a: {"due": True, "date": "2026-12-24", "text": "*Thursday check-in*",
                                  "items": [{"key": "run", "name": "Run", "unit": "miles"},
                                            {"key": "stretch", "name": "Stretch", "unit": None}], "missed": []},
            "recap": lambda a: {"due": True, "text": "*Weekly recap*"},
        }

    def __call__(self, event: dict) -> dict:
        self.calls.append(event)
        fn = self.results.get(event["op"])
        if fn is None:
            return {"ok": True, "result": {}}
        out = fn(event["args"])
        if isinstance(out, dict) and "__error__" in out:
            return {"ok": False, "error": out["__error__"]}
        return {"ok": True, "result": out}

    def ops(self) -> list[str]:
        return [c["op"] for c in self.calls]


class FakeSlack:
    def __init__(self):
        self.calls: list[tuple[str, dict]] = []
        self.n = 0

    def call(self, method: str, **payload) -> dict:
        self.calls.append((method, payload))
        self.n += 1
        if method == "conversations.create":
            return {"ok": True, "channel": {"id": "G9"}}
        return {"ok": True, "ts": f"1000.{self.n:04d}"}

    def posts(self) -> list[dict]:
        return [p for m, p in self.calls if m == "chat.postMessage"]

    def updates(self) -> list[dict]:
        return [p for m, p in self.calls if m == "chat.update"]


@pytest.fixture
def app():
    fake = FakeApp()
    appapi.set_transport(fake)
    yield fake
    appapi.set_transport(appapi._invoke)


@pytest.fixture
def fslack(monkeypatch):
    fake = FakeSlack()
    monkeypatch.setattr(slack, "call", fake.call)
    responses: list[str] = []
    monkeypatch.setattr(slack, "respond", lambda url, text: responses.append(text))
    fake.responses = responses
    return fake


@pytest.fixture(autouse=True)
def mem_state():
    return state.use_memory()


def sqs_event(*msgs: dict) -> dict:
    return {"Records": [{"body": json.dumps(m)} for m in msgs]}

import hashlib
import hmac
import json
import time
import urllib.parse

import pytest

from abbagent.handlers import ingress


def signed(body: str, secret: str = "shh", ts: int | None = None, content_type: str = "application/json") -> dict:
    ts = ts or int(time.time())
    sig = "v0=" + hmac.new(secret.encode(), f"v0:{ts}:{body}".encode(), hashlib.sha256).hexdigest()
    return {"headers": {"X-Slack-Request-Timestamp": str(ts), "X-Slack-Signature": sig, "Content-Type": content_type},
            "body": body}


@pytest.fixture
def queued(monkeypatch):
    out = []
    monkeypatch.setattr(ingress, "enqueue", lambda msg, group, dedup: out.append((msg, group)))
    return out


def event(**ev):
    base = {"type": "message", "channel_type": "group", "channel": "G1", "user": "U1", "ts": "1.1", "text": "ran 4 miles"}
    return json.dumps({"type": "event_callback", "team_id": "T1", "api_app_id": "A1", "event": {**base, **ev}})


def test_rejects_bad_signature(queued):
    req = signed(event())
    req["headers"]["X-Slack-Signature"] = "v0=bad"
    assert ingress.handler(req, None)["statusCode"] == 401
    stale = signed(event(), ts=int(time.time()) - 3600)
    assert ingress.handler(stale, None)["statusCode"] == 401
    assert not queued


def test_url_verification():
    out = ingress.handler(signed(json.dumps({"type": "url_verification", "challenge": "abc"})), None)
    assert json.loads(out["body"]) == {"challenge": "abc"}


def test_queues_a_members_message_once(queued):
    assert ingress.handler(signed(event()), None)["statusCode"] == 200
    assert ingress.handler(signed(event()), None)["statusCode"] == 200        # Slack retry → duplicate
    assert len(queued) == 1
    msg, group = queued[0]
    assert msg["kind"] == "turn" and msg["user"] == "U1" and group == "G1"


@pytest.mark.parametrize("ev", [
    {"subtype": "message_changed"}, {"bot_id": "B1"}, {"channel_type": "im"}, {"channel_type": "channel"},
    {"text": "  "}, {"type": "app_mention"},
])
def test_ignores_non_member_messages(queued, ev):
    ingress.handler(signed(event(**ev)), None)
    assert not queued


def test_ignores_other_workspaces_and_apps(queued):
    other = json.loads(event())
    other["team_id"] = "T2"
    ingress.handler(signed(json.dumps(other)), None)
    other["team_id"], other["api_app_id"] = "T1", "A2"
    ingress.handler(signed(json.dumps(other)), None)
    assert not queued


def test_buttons_and_slash(queued):
    payload = {"type": "block_actions", "team": {"id": "T1"}, "user": {"id": "U1"}, "channel": {"id": "G1"},
               "message": {"ts": "2.2", "blocks": [], "text": "x"},
               "actions": [{"action_id": "done", "block_id": "ci:run", "value": "{}", "action_ts": "3.3"}]}
    body = urllib.parse.urlencode({"payload": json.dumps(payload)})
    assert ingress.handler(signed(body, content_type="application/x-www-form-urlencoded"), None)["statusCode"] == 200
    body = urllib.parse.urlencode({"command": "/buddy", "text": "link 123456", "team_id": "T1", "user_id": "U1",
                                   "channel_id": "C1", "response_url": "https://hooks.slack.com/x", "trigger_id": "t1"})
    out = ingress.handler(signed(body, content_type="application/x-www-form-urlencoded"), None)
    assert "On it" in out["body"]
    assert [m["kind"] for m, _ in queued] == ["action", "slash"]


def test_message_with_a_screenshot_is_queued(queued):
    ingress.handler(signed(event(subtype="file_share", text="log this bug: blank chart")), None)
    assert len(queued) == 1

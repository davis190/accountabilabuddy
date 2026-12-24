import json

from abbagent import state
from abbagent.handlers import worker

from .conftest import sqs_event


def turn(text="ran 4 miles", user="U1", channel="G1", thread_ts=None, ts="5.5"):
    return {"kind": "turn", "key": f"T1/{channel}/{ts}", "team": "T1", "channel": channel, "user": user,
            "ts": ts, "thread_ts": thread_ts, "text": text}


def action(aid, value, root="1000.0001", block="ci:run"):
    return {"kind": "action", "key": f"a/{aid}/{block}", "team": "T1", "channel": "G1", "user": "U1",
            "message_ts": root, "root_ts": root, "action_id": aid, "block_id": block, "value": json.dumps(value),
            "blocks": [{"type": "actions", "block_id": block}], "text": "check-in"}


def test_drops_unlinked_senders_and_other_channels(app, fslack, monkeypatch):
    called = []
    monkeypatch.setattr(worker, "invoke_agent", lambda *a: called.append(a))
    worker.handler(sqs_event(turn(user="U2"), turn(channel="G7", ts="6.6")), None)
    assert not called and not fslack.posts()


def test_turn_runs_agent_with_verified_member(app, fslack, monkeypatch):
    seen = {}

    def fake_agent(payload, session):
        seen.update(payload, session=session)
        return {"text": "Logged 4 miles.", "usd": 0.002, "actions": []}

    monkeypatch.setattr(worker, "invoke_agent", fake_agent)
    worker.handler(sqs_event(turn()), None)
    assert seen["user_id"] == "u1" and seen["tz"] == "America/Chicago"
    assert len(seen["session"]) >= 33
    assert fslack.updates()[-1]["text"] == "Logged 4 miles."
    assert state.spend_today("u1") > 0
    worker.handler(sqs_event(turn()), None)     # same key again: lease says done
    assert len(fslack.updates()) == 1


def test_spend_cap_skips_the_model(app, fslack, monkeypatch):
    monkeypatch.setattr(worker, "invoke_agent", lambda *a: (_ for _ in ()).throw(AssertionError("no model")))
    state.add_spend("u1", 5.0)
    worker.handler(sqs_event(turn()), None)
    assert "limit" in fslack.posts()[0]["text"]


def test_done_button_on_measured_goal_asks_then_bare_number_logs_without_model(app, fslack, monkeypatch):
    monkeypatch.setattr(worker, "invoke_agent", lambda *a: (_ for _ in ()).throw(AssertionError("no model")))
    worker.handler(sqs_event(action("done", {"goal": "run", "name": "Run", "date": "2026-12-24", "unit": "miles"})), None)
    assert fslack.posts()[0]["text"] == "How many miles?"
    assert state.get_thread("G1", "1000.0001")["pending"]["goal"] == "run"
    assert "log_goal" not in app.ops()
    worker.handler(sqs_event(turn(text="4.2", thread_ts="1000.0001")), None)
    log = next(c for c in app.calls if c["op"] == "log_goal")
    assert log["args"] == {"goal": "run", "date": "2026-12-24", "amount": 4.2} and log["userId"] == "u1"
    assert "4.2 miles" in fslack.posts()[-1]["text"] and "behind pace" in fslack.posts()[-1]["text"]
    assert not state.get_thread("G1", "1000.0001").get("pending")


def test_amount_reply_with_other_words_goes_to_agent(app, fslack, monkeypatch):
    calls = []
    monkeypatch.setattr(worker, "invoke_agent", lambda p, s: calls.append(p) or {"text": "ok", "actions": []})
    state.note_thread("G1", "1000.0001", pending={"goal": "run", "date": "2026-12-24", "unit": "miles"})
    worker.handler(sqs_event(turn(text="5 km", thread_ts="1000.0001")), None)
    assert calls and calls[0]["thread"]["pending"]["unit"] == "miles"


def test_done_button_on_plain_goal_logs_and_skip_writes_nothing(app, fslack):
    worker.handler(sqs_event(action("done", {"goal": "stretch", "name": "Stretch", "date": "2026-12-24", "unit": None},
                                    block="ci:stretch")), None)
    assert [c["args"] for c in app.calls if c["op"] == "log_goal"] == [{"goal": "stretch", "date": "2026-12-24"}]
    assert "✓ Stretch" in json.dumps(fslack.updates()[-1]["blocks"], ensure_ascii=False)
    worker.handler(sqs_event(action("skip", {"goal": "run", "name": "Run", "date": "2026-12-24"})), None)
    assert len([c for c in app.calls if c["op"] == "log_goal"]) == 1


def test_away_needs_the_button(app, fslack, monkeypatch):
    monkeypatch.setattr(worker, "invoke_agent", lambda p, s: {"text": "Want me to mark those Away?",
                                                              "actions": [{"type": "away", "dates": ["2026-12-26"]}]})
    worker.handler(sqs_event(turn(text="I'm sick Saturday")), None)
    assert "set_away" not in app.ops()
    assert "away_confirm" in json.dumps(fslack.updates()[-1]["blocks"])
    worker.handler(sqs_event(action("away_confirm", {"dates": ["2026-12-26"]}, block="away")), None)
    assert [c["args"] for c in app.calls if c["op"] == "set_away"] == [{"dates": ["2026-12-26"]}]


def test_slash_link_creates_channel_and_welcomes(app, fslack):
    app.results["link_slack"] = lambda a: {"link": {"userId": "u1", "checkInLocalTime": "20:00"}, "displayName": "Ada Lovelace"}
    worker.handler(sqs_event({"kind": "slash", "key": "s1", "team": "T1", "user": "U1", "channel": "C1",
                              "text": "link 123456", "response_url": "https://x"}), None)
    create = next(p for m, p in fslack.calls if m == "conversations.create")
    assert create == {"name": "buddy-ada-lovelace", "is_private": True}
    assert next(c for c in app.calls if c["op"] == "set_channel")["args"] == {"channelId": "G9"}
    assert "check-in channel" in fslack.posts()[0]["text"]
    assert "Linked as Ada Lovelace" in fslack.responses[0]


def test_slash_for_unlinked_user_explains_how(app, fslack):
    worker.handler(sqs_event({"kind": "slash", "key": "s2", "team": "T1", "user": "U2", "channel": "C1",
                              "text": "status", "response_url": "https://x"}), None)
    assert "Connect Slack" in fslack.responses[0]


def test_scheduled_checkin_posts_buttons_and_notes_thread(app, fslack):
    worker.handler(sqs_event({"kind": "checkin", "key": "slack#u1#checkin#2026-12-24", "userId": "u1",
                              "channelId": "G1", "date": "2026-12-24"}), None)
    post = fslack.posts()[0]
    assert [b.get("block_id") for b in post["blocks"]][1:] == ["ci:run", "ci:stretch"]
    t = state.get_thread("G1", "1000.0001")
    assert t["kind"] == "checkin" and t["asked"] == ["Run", "Stretch"]
    app.results["checkin"] = lambda a: {"due": False}
    worker.handler(sqs_event({"kind": "checkin", "key": "k2", "userId": "u1", "channelId": "G1", "date": "2026-12-25"}), None)
    assert len(fslack.posts()) == 1


def test_log_this_bug_goes_to_app_hub_not_the_model(app, fslack, monkeypatch):
    from abbagent import apphub_feedback
    from abbagent.slack import api as slack_api

    monkeypatch.setattr(worker, "invoke_agent", lambda *a: (_ for _ in ()).throw(AssertionError("no model")))
    logged = []
    monkeypatch.setattr(apphub_feedback, "log", lambda **kw: logged.append(kw) or "FB-ABC234")
    thread = [{"user": "U1", "text": "the miles chart is blank", "ts": "1.0",
               "files": [{"name": "shot.png", "mimetype": "image/png", "url_private": "https://files.slack.com/x"}]},
              {"user": "U1", "text": "log this bug: chart blank on iPhone", "ts": "1.5"}]
    monkeypatch.setattr(slack_api, "get", lambda method, **p: {"messages": thread})
    monkeypatch.setattr(slack_api, "download", lambda f, n: b"png")
    worker.handler(sqs_event(turn(text="log this bug: chart blank on iPhone", thread_ts="1.0", ts="1.5")), None)
    assert len(logged) == 1
    item = logged[0]
    assert item["app"] == "accountabilabuddy" and item["text"] == "chart blank on iPhone" and item["source"] == "slack"
    assert item["reporter"]["slack"] == "U1" and len(item["context"]["messages"]) == 2
    assert item["files"] == [("shot.png", b"png", "image/png")]
    assert "FB-ABC234" in fslack.posts()[-1]["text"]


def test_log_a_run_is_not_feedback(app, fslack, monkeypatch):
    calls = []
    monkeypatch.setattr(worker, "invoke_agent", lambda p, s: calls.append(p) or {"text": "ok", "actions": []})
    worker.handler(sqs_event(turn(text="log 4 miles for today")), None)
    worker.handler(sqs_event(turn(text="log my run", ts="6.6")), None)
    assert len(calls) == 2


def test_slash_feedback(app, fslack, monkeypatch):
    from abbagent import apphub_feedback

    logged = []
    monkeypatch.setattr(apphub_feedback, "log", lambda **kw: logged.append(kw) or "FB-XYZ789")
    worker.handler(sqs_event({"kind": "slash", "key": "s9", "team": "T1", "user": "U1", "channel": "C1",
                              "text": "feedback add a streak badge", "response_url": "https://x"}), None)
    assert logged[0]["text"] == "add a streak badge" and logged[0]["app"] == "accountabilabuddy"
    assert "FB-XYZ789" in fslack.responses[-1]
    worker.handler(sqs_event({"kind": "slash", "key": "s10", "team": "T1", "user": "U1", "channel": "C1",
                              "text": "feedback", "response_url": "https://x"}), None)
    assert len(logged) == 1 and "Say what" in fslack.responses[-1]

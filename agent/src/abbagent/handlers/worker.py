"""SQS FIFO → Lambda: member messages (agent), buttons, /buddy, scheduled check-ins and recaps.

Authorization: the sender is looked up in the app (resolve_slack_user). Messages and buttons are handled only in
the sender's own linked channel; anything else is dropped without a reply. Scheduled jobs carry the userId and
channel the app's scheduler read from the link, re-checked here. Buttons and commands run without a model.
"""

from __future__ import annotations

import functools
import hashlib
import json
import logging
import re
import time

import boto3
from botocore.config import Config

from abbagent import appapi, feedback_log, state
from abbagent.settings import get_settings, load_config
from abbagent.slack import api as slack
from abbagent.slack import blocks as bk

log = logging.getLogger()
log.setLevel(logging.INFO)

HELP = ("*/buddy* commands: `link <code>` (from Settings → Slack check-ins) · `checkin` (ask me now) · `recap` · "
        "`pause` / `resume` · `status` · `feedback <bug or idea>` · `unlink` · `help`. Or just talk to me in your "
        "channel. To report a bug or idea there, start with “log this bug:” or “log an idea:” (screenshots welcome).")


class NotAllowed(Exception):
    pass


@functools.cache
def _agentcore():
    return boto3.client("bedrock-agentcore", config=Config(read_timeout=120, retries={"mode": "standard", "max_attempts": 1}))


def invoke_agent(payload: dict, session_id: str) -> dict:
    arn = get_settings().agent_runtime_arn
    if arn:
        resp = _agentcore().invoke_agent_runtime(agentRuntimeArn=arn, qualifier="DEFAULT", runtimeSessionId=session_id,
                                                 payload=json.dumps(payload).encode())
        return json.loads(resp["response"].read())
    from abbagent.agent.app import handle  # local/tests: same code, in process

    return handle({**payload, "session_id": session_id})


def session_id(channel: str, root_ts: str) -> str:
    return "t-" + hashlib.sha256(f"{channel}/{root_ts}".encode()).hexdigest()   # ≥ 33 chars (AgentCore)


def member_for(msg: dict) -> dict:
    """The linked member who sent this, in their own channel. Raises NotAllowed otherwise."""
    who = appapi.call("resolve_slack_user", teamId=msg["team"], slackUserId=msg["user"])
    if not who.get("linked"):
        raise NotAllowed("not linked")
    if msg.get("kind") in ("turn", "action") and who["link"].get("channelId") != msg.get("channel"):
        raise NotAllowed("not their channel")
    return who


# ── messages ────────────────────────────────────────────────────────────────

def handle_turn(msg: dict) -> None:
    who = member_for(msg)
    if feedback_log.handle_turn(msg, who):     # "log this bug: …" → App Hub feedback, no model
        return
    root = msg.get("thread_ts") or msg["ts"]
    channel = msg["channel"]
    limits = load_config("app")["limits"]
    if state.spend_today(who["userId"]) >= limits["daily_spend_cap_usd"]:
        slack.post(channel, "I've hit today's chat limit — use the buttons or the app, and I'll be back tomorrow.", thread_ts=root)
        return
    thread = state.get_thread(channel, root)
    if thread.get("pending") and answer_amount(who, channel, root, thread["pending"], msg["text"]):
        return
    ph = slack.post(channel, "…", thread_ts=root)["ts"]
    try:
        result = invoke_agent({"task": "chat", "user_id": who["userId"], "display_name": who.get("displayName"),
                               "tz": who.get("timezone") or "UTC", "text": msg["text"][: limits["max_message_chars"]],
                               "thread": {k: thread.get(k) for k in ("kind", "date", "asked", "pending") if thread.get(k)}},
                              session_id(channel, root))
    except Exception:
        slack.update(channel, ph, ":warning: Something went wrong on my side — nothing was changed by this message. Try again in a minute.")
        raise
    if result.get("usd"):
        state.add_spend(who["userId"], float(result["usd"]))
    blocks = None
    for a in result.get("actions") or []:
        if a.get("type") == "away" and a.get("dates"):
            blocks = [{"type": "section", "text": {"type": "mrkdwn", "text": result.get("text") or "…"}}, *bk.away_confirm(a["dates"])]
    slack.update(channel, ph, result.get("text") or "…", blocks=blocks)
    # The pending amount question is answered (or superseded) once the member has replied.
    state.note_thread(channel, root, pending=None, last_turn_at=int(time.time()))
    log.info(json.dumps({"event": "turn_done", "tools": result.get("tools_called"), "mutations": len(result.get("mutations") or []),
                         "model": result.get("model_id"), "latency_s": result.get("latency_s")}))


AMOUNT = re.compile(r"^\s*(\d{1,6}(?:\.\d{1,2})?)\s*([a-zA-Z]+)?\s*[.!]?\s*$")


def answer_amount(who: dict, channel: str, root: str, pending: dict, text: str) -> bool:
    """A bare number ("4.2", "4.2 miles") answering "How many miles?" is logged by code, no model.
    Anything else (another unit, more words) goes to the agent with the pending question in its header."""
    m = AMOUNT.match(text)
    unit = (pending.get("unit") or "").lower()
    if not m or (m.group(2) and not unit.startswith(m.group(2).lower().rstrip("s"))):
        return False
    r = appapi.try_call("log_goal", who["userId"], goal=pending["goal"], date=pending["date"], amount=float(m.group(1)))
    if not r["ok"]:
        slack.post(channel, f":warning: {r['error']}", thread_ts=root)
        return True
    res = r["result"]
    pace = next((x.get("pace") for x in res.get("results", []) if x.get("pace")), None)
    slack.post(channel, f"✓ Logged {m.group(1)} {pending['unit']} of {res['goal']} for {res['date']}." + (f"\n{pace}" if pace else ""),
               thread_ts=root)
    state.note_thread(channel, root, pending=None)
    return True


# ── buttons ─────────────────────────────────────────────────────────────────

def handle_action(msg: dict) -> None:
    who = member_for(msg)
    uid, channel, ts = who["userId"], msg["channel"], msg["message_ts"]
    value = json.loads(msg.get("value") or "{}")
    aid, block_id, blocks = msg.get("action_id"), msg.get("block_id"), msg.get("blocks") or []

    def mark(note: str) -> None:
        slack.update(channel, ts, msg.get("text") or "check-in", blocks=bk.resolved(blocks, block_id, note))

    if aid == "done":
        if value.get("unit"):
            slack.post(channel, f"How many {value['unit']}?", thread_ts=msg["root_ts"])
            state.note_thread(channel, msg["root_ts"], pending={"goal": value["goal"], "date": value["date"], "unit": value["unit"]})
            mark(f"_{value.get('name') or value['goal']}: reply in the thread with {value['unit']}…_")
            return
        r = appapi.try_call("log_goal", uid, goal=value["goal"], date=value["date"])
        mark(f"✓ {value.get('name') or value['goal']} — logged for {value['date']}" if r["ok"] else f":warning: {r['error']}")
    elif aid == "skip":
        mark(f"— {value.get('name') or value['goal']}: not today")
    elif aid == "away_confirm":
        r = appapi.try_call("set_away", uid, dates=value.get("dates") or [])
        mark(f"✓ Away: {', '.join(value.get('dates') or [])}" if r["ok"] else f":warning: {r['error']}")
    elif aid == "away_cancel":
        mark("Away not set.")
    else:
        log.info(json.dumps({"event": "unknown_action"}))


# ── /buddy ──────────────────────────────────────────────────────────────────

def handle_slash(msg: dict) -> None:
    words = (msg.get("text") or "").split()
    cmd, args = (words[0].lower() if words else "help"), words[1:]
    reply = functools.partial(slack.respond, msg["response_url"])
    if cmd == "link":
        r = appapi.try_call("link_slack", code=(args or [""])[0], teamId=msg["team"], slackUserId=msg["user"])
        if not r["ok"]:
            reply(f":warning: {r['error']}")
            return
        link, name = r["result"]["link"], r["result"]["displayName"]
        channel = link.get("channelId")
        if not channel:
            channel = slack.create_private_channel(name, msg["user"])
            appapi.call("set_channel", link["userId"], channelId=channel)
            slack.post(channel, f"Hi {name}! :wave: This is your private check-in channel. I'll ask about your goals once a "
                                f"day at {link['checkInLocalTime']} and post a recap Monday mornings. Talk to me here any time: "
                                "“ran 4.2 miles”, “I'll lift Thursday”, “skip stretching this week”, “how am I doing on miles?”. "
                                "Change the time or pause in the app's Settings, or `/buddy pause`. Found a bug or have an idea? "
                                "Start a message with “log this bug:” or “log an idea:”.")
        reply(f"Linked as {name}. Your check-ins are in <#{channel}>.")
        return
    try:
        who = member_for(msg)
    except NotAllowed:
        reply("You're not connected yet: in Accountabilabuddy go to Settings → Slack check-ins → Connect Slack, then send `/buddy link <code>`.")
        return
    uid = who["userId"]
    if cmd in ("pause", "resume"):
        appapi.call("update_slack_prefs", uid, paused=(cmd == "pause"))
        reply("Paused — no check-ins or recaps until `/buddy resume`." if cmd == "pause" else "Resumed.")
    elif cmd == "unlink":
        appapi.call("unlink_slack", uid)
        reply("Disconnected. Your channel stays; I won't post or answer there. Reconnect any time from Settings.")
    elif cmd == "status":
        link = who["link"]
        reply(f"Connected as {who.get('displayName')} · check-in {'on' if link['checkInEnabled'] else 'off'} at "
              f"{link['checkInLocalTime']} ({who.get('timezone')}) · weekly recap {'on' if link['weeklyRecapEnabled'] else 'off'}"
              f"{' · *paused*' if link['paused'] else ''} · channel <#{link.get('channelId')}>")
    elif cmd in ("checkin", "check-in"):
        if not post_checkin(uid, who["link"]["channelId"], None):
            reply("Nothing to ask about right now — everything due today is done, planned for later, or snoozed.")
    elif cmd == "recap":
        post_recap(uid, who["link"]["channelId"], None)
    elif cmd in ("feedback", "bug", "idea"):
        text = " ".join(args).strip()
        if not text:
            reply("Say what the bug or idea is: `/buddy feedback the chart is blank on my phone`")
            return
        try:
            fid = feedback_log.from_command(text, msg, who)
            reply(f":memo: Logged as *{fid}*. Thanks!")
        except Exception:
            log.exception("feedback log failed")
            reply(":warning: I couldn't log that just now. Try again in a minute.")
    else:
        reply(HELP)


# ── scheduled ───────────────────────────────────────────────────────────────

def post_checkin(user_id: str, channel: str, date: str | None) -> bool:
    c = appapi.call("checkin", user_id, date=date)
    if not c.get("due"):
        return False
    ts = slack.post(channel, c["text"], blocks=bk.checkin_blocks(c))["ts"]
    state.note_thread(channel, ts, kind="checkin", date=c["date"], asked=[i["name"] for i in c["items"] + c["missed"]])
    return True


def post_recap(user_id: str, channel: str, date: str | None) -> bool:
    r = appapi.call("recap", user_id, date=date)
    if not r.get("due"):
        return False
    ts = slack.post(channel, r["text"])["ts"]
    state.note_thread(channel, ts, kind="recap")
    return True


def handle_scheduled(msg: dict) -> None:
    if msg["kind"] == "checkin":
        post_checkin(msg["userId"], msg["channelId"], msg["date"])
    else:
        post_recap(msg["userId"], msg["channelId"], msg["date"])


HANDLERS = {"turn": handle_turn, "action": handle_action, "slash": handle_slash, "checkin": handle_scheduled,
            "recap": handle_scheduled}


def handler(event, _context):
    for rec in event.get("Records", []):
        msg = json.loads(rec["body"])
        kind, key = msg.get("kind"), msg.get("key")
        if key and not state.start(key):
            continue
        try:
            fn = HANDLERS.get(kind)
            if fn:
                fn(msg)
            if key:
                state.finish(key)
        except NotAllowed as e:
            log.info(json.dumps({"event": "not_allowed", "kind": kind, "why": str(e)}))
            if key:
                state.finish(key)
        except Exception as e:
            log.exception("worker failed on %s", kind)
            if key:
                state.fail(key, type(e).__name__)
            raise

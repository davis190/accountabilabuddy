"""Bugs and ideas → App Hub (apphub_feedback.py, vendored: this account's apphub-feedback table + bucket).

In a member's channel, "log this bug: …", "log an idea …", "can you log a feature request …" is caught before the
agent and never sent to a model. In a thread, the whole thread is kept (messages + their files); otherwise just
that message. `/buddy feedback <text>` logs the text alone. Logs carry the item id only — never the text.
"""

from __future__ import annotations

import json
import logging

from abbagent import apphub_feedback
from abbagent.slack import api as slack

log = logging.getLogger(__name__)
APP = "accountabilabuddy"


def wants_log(text: str) -> bool:
    return apphub_feedback.is_log_request(text)


def _reporter(who: dict, msg: dict) -> dict:
    return {"slack": msg["user"], "slack_team": msg["team"], **({"name": who["displayName"]} if who.get("displayName") else {})}


def from_message(msg: dict, who: dict) -> str:
    """Store the request (thread or message) and say so in the thread. Returns the item id."""
    channel, ts = msg["channel"], msg["ts"]
    root = msg.get("thread_ts") or ts
    in_thread = root != ts
    try:
        got = slack.get("conversations.replies", channel=channel, ts=root, limit=100)
        messages = got.get("messages") or []
        if not in_thread:
            messages = messages[:1]
    except Exception as e:  # history unreadable: keep at least the message itself
        log.warning(json.dumps({"event": "feedback_history_failed", "error": type(e).__name__}))
        messages = [{"user": msg["user"], "text": msg.get("text") or "", "ts": ts}]
    ctx, files = apphub_feedback.slack_context(None, channel, ts=ts, thread_ts=root if in_thread else None,
                                               messages=messages,
                                               download=lambda f: slack.download(f, apphub_feedback.MAX_FILE_BYTES))
    fid = apphub_feedback.log(app=APP, text=apphub_feedback.request_text(msg.get("text") or ""), source="slack",
                              reporter=_reporter(who, msg), context=ctx, files=files)
    log.info(json.dumps({"event": "feedback_logged", "id": fid, "messages": len(ctx["messages"]), "files": len(files)}))
    what = "this thread" if in_thread else "that"
    slack.post(channel, f":memo: Logged {what} as *{fid}*. It's on the list of bugs and ideas to work through.",
               thread_ts=root)
    return fid


def handle_turn(msg: dict, who: dict) -> bool:
    """True if this message was a log request (handled here; the agent never sees it)."""
    if not wants_log(msg.get("text") or ""):
        return False
    try:
        from_message(msg, who)
    except Exception:
        log.exception("feedback log failed")
        slack.post(msg["channel"], ":warning: I couldn't log that just now. Try again in a minute.",
                   thread_ts=msg.get("thread_ts") or msg["ts"])
    return True


def from_command(text: str, msg: dict, who: dict) -> str:
    """`/buddy feedback <text>`: just the text (no thread)."""
    fid = apphub_feedback.log(app=APP, text=text, source="slack", reporter=_reporter(who, msg),
                              context={"channel": msg.get("channel"), "command": "/buddy feedback"})
    log.info(json.dumps({"event": "feedback_logged", "id": fid, "via": "command"}))
    return fid

"""API Gateway → Lambda: Slack Events API, interactivity (buttons) and the /buddy slash command.

Inside Slack's 3-second window: verify the HMAC on the raw body, check the workspace (and app), drop anything
that isn't a person's plain message in a private channel, claim the event key, enqueue to SQS FIFO (group =
channel), acknowledge. Who the sender is and whether this is their channel is checked by the worker against
the app's Slack link. If enqueueing fails the claim is released and Slack retries. Logs never carry text.
"""

from __future__ import annotations

import base64
import functools
import hashlib
import json
import logging
import urllib.parse

import boto3

from abbagent import state
from abbagent.secrets import get_optional, get_secret
from abbagent.settings import get_settings
from abbagent.slack.verify import verify_signature

log = logging.getLogger()
log.setLevel(logging.INFO)


@functools.cache
def _sqs():
    return boto3.client("sqs")


def _resp(status: int, body: dict | str = "") -> dict:
    if isinstance(body, dict):
        return {"statusCode": status, "headers": {"Content-Type": "application/json"}, "body": json.dumps(body)}
    return {"statusCode": status, "body": body}


def enqueue(msg: dict, group: str, dedup: str) -> None:
    _sqs().send_message(QueueUrl=get_settings().agent_queue_url, MessageBody=json.dumps(msg), MessageGroupId=group,
                        MessageDeduplicationId=hashlib.sha256(dedup.encode()).hexdigest())


def _claim_and_queue(msg: dict, group: str) -> dict:
    key = msg["key"]
    if not state.claim_new(key):
        log.info(json.dumps({"event": "duplicate"}))
        return _resp(200)
    try:
        enqueue(msg, group, key)
    except Exception:
        log.exception("enqueue failed")
        state.release(key)
        return _resp(500, "retry")
    log.info(json.dumps({"event": "queued", "kind": msg["kind"]}))
    return _resp(200)


def _team_ok(team: str | None, app_id: str | None = None) -> bool:
    if team != get_secret("slack/team_id"):
        return False
    want_app = get_optional("slack/app_id")
    return not (want_app and app_id and app_id != want_app)


def handle_event(payload: dict) -> dict:
    ev = payload.get("event") or {}
    if not _team_ok(payload.get("team_id"), payload.get("api_app_id")):
        return _resp(200)
    # A person's own message in a private channel (with or without files): no edits/joins/bot posts/files-only.
    if (ev.get("type") != "message" or ev.get("channel_type") != "group" or ev.get("subtype") not in (None, "file_share")
            or ev.get("bot_id") or not ev.get("user") or not (ev.get("text") or "").strip()):
        return _resp(200)
    channel, ts = ev["channel"], ev["ts"]
    msg = {"kind": "turn", "key": f"{payload['team_id']}/{channel}/{ts}", "team": payload["team_id"],
           "channel": channel, "user": ev["user"], "ts": ts, "thread_ts": ev.get("thread_ts"), "text": ev["text"]}
    return _claim_and_queue(msg, channel)


def handle_interaction(payload: dict) -> dict:
    if payload.get("type") != "block_actions":
        return _resp(200)
    team = (payload.get("team") or {}).get("id") or (payload.get("user") or {}).get("team_id")
    if not _team_ok(team, payload.get("api_app_id")):
        return _resp(200)
    channel = (payload.get("channel") or {}).get("id") or (payload.get("container") or {}).get("channel_id")
    message = payload.get("message") or {}
    msg_ts = message.get("ts") or (payload.get("container") or {}).get("message_ts")
    for a in payload.get("actions") or []:
        msg = {"kind": "action", "key": f"{team}/{channel}/{msg_ts}/action/{a.get('action_ts')}", "team": team,
               "channel": channel, "user": (payload.get("user") or {}).get("id"), "message_ts": msg_ts,
               "root_ts": message.get("thread_ts") or msg_ts, "action_id": a.get("action_id"),
               "block_id": a.get("block_id"), "value": a.get("value"), "blocks": message.get("blocks") or [],
               "text": message.get("text") or ""}
        out = _claim_and_queue(msg, channel or "actions")
        if out["statusCode"] != 200:
            return out
    return _resp(200)


def handle_slash(form: dict) -> dict:
    if not _team_ok(form.get("team_id")):
        return _resp(200, {"response_type": "ephemeral", "text": "This bot only works in its own workspace."})
    msg = {"kind": "slash", "key": f"slash/{form.get('trigger_id')}", "team": form.get("team_id"),
           "user": form.get("user_id"), "channel": form.get("channel_id"), "text": (form.get("text") or "").strip(),
           "response_url": form.get("response_url")}
    out = _claim_and_queue(msg, f"slash-{form.get('user_id')}")
    if out["statusCode"] != 200:
        return out
    return _resp(200, {"response_type": "ephemeral", "text": "On it…"})


def handler(event, _context):
    headers = {k.lower(): v for k, v in (event.get("headers") or {}).items()}
    body = event.get("body") or ""
    if event.get("isBase64Encoded"):
        body = base64.b64decode(body).decode()
    if not verify_signature(get_secret("slack/signing_secret"), headers.get("x-slack-request-timestamp"), body,
                            headers.get("x-slack-signature")):
        log.warning("bad slack signature")
        return _resp(401, "invalid signature")
    if headers.get("content-type", "").startswith("application/json"):
        payload = json.loads(body)
        if payload.get("type") == "url_verification":
            return _resp(200, {"challenge": payload["challenge"]})
        if payload.get("type") == "event_callback":
            return handle_event(payload)
        return _resp(200)
    form = dict(urllib.parse.parse_qsl(body))
    if "payload" in form:
        return handle_interaction(json.loads(form["payload"]))
    if "command" in form:
        return handle_slash(form)
    return _resp(400, "unsupported request")

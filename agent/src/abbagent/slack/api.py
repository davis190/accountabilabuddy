"""Minimal Slack Web API client (bot token from SSM). Honors 429 Retry-After. Tests swap `_http`."""

from __future__ import annotations

import logging
import re
import time

import httpx

from abbagent.secrets import get_secret

log = logging.getLogger(__name__)
_http = httpx.Client(base_url="https://slack.com/api", timeout=15)


class SlackError(RuntimeError):
    def __init__(self, msg: str, code: str | None = None):
        super().__init__(msg)
        self.code = code


def _request(verb: str, method: str, attempts: int = 3, **kw) -> dict:
    token = get_secret("slack/bot_token")
    for i in range(attempts):
        resp = _http.request(verb, f"/{method}", headers={"Authorization": f"Bearer {token}"}, **kw)
        if resp.status_code == 429 and i < attempts - 1:
            time.sleep(min(int(resp.headers.get("Retry-After", "1")), 20))
            continue
        resp.raise_for_status()
        data = resp.json()
        if not data.get("ok"):
            raise SlackError(f"{method}: {data.get('error')}", data.get("error"))
        return data
    raise SlackError(f"{method}: rate limited", "ratelimited")


def call(method: str, **payload) -> dict:
    return _request("POST", method, json=payload)


def get(method: str, **params) -> dict:
    """Read methods (conversations.replies…) take query parameters, not JSON."""
    return _request("GET", method, params=params)


def download(file: dict, max_bytes: int) -> bytes | None:
    """A Slack-hosted file (files:read), or None when it isn't on files.slack.com or is too big."""
    url = file.get("url_private_download") or file.get("url_private") or ""
    if not url.startswith("https://files.slack.com/"):
        return None
    resp = httpx.get(url, headers={"Authorization": f"Bearer {get_secret('slack/bot_token')}"}, timeout=20,
                     follow_redirects=False)
    resp.raise_for_status()
    return resp.content if len(resp.content) <= max_bytes else None


def post(channel: str, text: str, *, thread_ts: str | None = None, blocks: list | None = None) -> dict:
    payload: dict = {"channel": channel, "text": text, "unfurl_links": False}
    if thread_ts:
        payload["thread_ts"] = thread_ts
    if blocks:
        payload["blocks"] = blocks
    return call("chat.postMessage", **payload)


def update(channel: str, ts: str, text: str, *, blocks: list | None = None) -> dict:
    return call("chat.update", channel=channel, ts=ts, text=text, blocks=blocks or [])


def respond(response_url: str, text: str) -> None:
    """Reply to a slash command (ephemeral)."""
    httpx.post(response_url, json={"response_type": "ephemeral", "text": text}, timeout=10)


def channel_slug(display_name: str) -> str:
    s = re.sub(r"[^a-z0-9-]+", "-", display_name.lower()).strip("-")[:40] or "member"
    return f"buddy-{s}"


def create_private_channel(display_name: str, slack_user_id: str) -> str:
    """#buddy-<name> (private), the member invited. Adds -2, -3 … when the name is taken."""
    base = channel_slug(display_name)
    for n in range(1, 20):
        name = base if n == 1 else f"{base}-{n}"
        try:
            cid = call("conversations.create", name=name, is_private=True)["channel"]["id"]
            break
        except SlackError as e:
            if e.code != "name_taken":
                raise
    else:
        raise SlackError("no free channel name", "name_taken")
    call("conversations.invite", channel=cid, users=slack_user_id)
    call("conversations.setPurpose", channel=cid,
         purpose="Your Accountabilabuddy check-ins. Reply in plain words; only you and the bot are here.")
    return cid

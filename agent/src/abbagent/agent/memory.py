"""AgentCore Memory, short-term only: each Slack thread's turns (session = thread), so a recycled runtime can
resume a conversation. No long-term strategies — goals, plans and amounts live in the app's DynamoDB."""

from __future__ import annotations

import functools
import logging

from abbagent.settings import get_settings

log = logging.getLogger(__name__)
MAX_TURNS = 10
MAX_CHARS = 3000


@functools.cache
def _client():
    from bedrock_agentcore.memory import MemoryClient

    return MemoryClient(region_name="us-east-1")


def enabled() -> bool:
    return bool(get_settings().memory_id)


def history(actor_id: str, session_id: str) -> list[dict]:
    """Prior turns as Converse messages, oldest first, alternating roles, ending with the assistant."""
    if not enabled():
        return []
    try:
        events = _client().list_events(memory_id=get_settings().memory_id, actor_id=actor_id,
                                       session_id=session_id, max_results=2 * MAX_TURNS + 4)
    except Exception:
        log.exception("memory history failed")
        return []
    msgs: list[dict] = []
    for ev in sorted(events, key=lambda e: e.get("eventTimestamp") or 0):
        for p in ev.get("payload", []):
            conv = p.get("conversational")
            if not conv:
                continue
            role = "user" if conv.get("role") == "USER" else "assistant"
            text = ((conv.get("content") or {}).get("text") or "")[:MAX_CHARS]
            if msgs and msgs[-1]["role"] == role:
                msgs[-1]["content"][0]["text"] += "\n" + text
            else:
                msgs.append({"role": role, "content": [{"text": text}]})
    msgs = msgs[-2 * MAX_TURNS:]
    while msgs and msgs[0]["role"] != "user":
        msgs.pop(0)
    if msgs and msgs[-1]["role"] == "user":
        msgs.pop()
    return msgs


def save_turn(actor_id: str, session_id: str, user_text: str, assistant_text: str) -> None:
    if not enabled():
        return
    try:
        _client().create_event(memory_id=get_settings().memory_id, actor_id=actor_id, session_id=session_id,
                               messages=[(user_text[:MAX_CHARS], "USER"), (assistant_text[:MAX_CHARS], "ASSISTANT")])
    except Exception:
        log.exception("memory save failed")

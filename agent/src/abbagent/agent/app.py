"""AgentCore Runtime app: one Strands agent for a member's message in their Slack channel.

Payload (built by the worker from the verified Slack sender → linked account; never from message text):
  {"task": "chat", "user_id", "display_name", "tz", "text", "thread": {kind, date, asked, pending},
   "session_id", "now"?: iso, "history"?: [{role, text}] (evals), "model_overrides"?: {role: model_id}}
Response: {"text", "actions", "mutations", "tools_called", "usage", "usd", "model_id", "fallback_used", "latency_s"}
Logs carry ids, model, token counts and tool names only — never message text.
"""

from __future__ import annotations

import hashlib
import json
import logging
import time
from datetime import UTC, datetime

from strands import Agent
from strands.hooks import AfterToolCallEvent, BeforeToolCallEvent, HookProvider, HookRegistry

from abbagent import appapi
from abbagent.agent import memory
from abbagent.agent.context import TurnContext, header
from abbagent.agent.tools import build_tools
from abbagent.settings import load_config, load_prompt

log = logging.getLogger(__name__)
TRANSIENT = ("ThrottlingException", "ServiceUnavailable", "ModelTimeout", "ModelNotReady", "InternalServer",
             "ReadTimeout", "ModelStreamError")


class Guard(HookProvider):
    """Per-turn tool-call cap + trajectory (tool names only)."""

    def __init__(self, ctx: TurnContext, max_calls: int):
        self.ctx, self.max = ctx, max_calls

    def register_hooks(self, registry: HookRegistry, **_) -> None:
        registry.add_callback(BeforeToolCallEvent, self._before)
        registry.add_callback(AfterToolCallEvent, self._after)

    def _before(self, event: BeforeToolCallEvent) -> None:
        if len(self.ctx.calls) >= self.max:
            event.cancel_tool = "tool call limit for this turn reached — answer with what you have"

    def _after(self, event: AfterToolCallEvent) -> None:
        self.ctx.calls.append(event.tool_use.get("name", ""))


def model_id(role: str, overrides: dict | None = None) -> str:
    return (overrides or {}).get(role) or load_config("models")["roles"][role]["model_id"]


def bedrock_model(role: str, mid: str):
    from strands.models import BedrockModel
    from strands.models.model import CacheConfig

    c = load_config("models")["roles"][role]
    return BedrockModel(model_id=mid, max_tokens=c.get("max_tokens", 800), temperature=c.get("temperature", 0.2),
                        region_name="us-east-1", cache_config=CacheConfig(strategy="auto"))


def cost_usd(mid: str, usage: dict) -> float:
    p = (load_config("models").get("prices") or {}).get(mid)
    if not p:
        return 0.0
    return (usage.get("inputTokens", 0) * p["input"] + usage.get("outputTokens", 0) * p["output"]
            + usage.get("cacheReadInputTokens", 0) * p.get("cache_read", p["input"])
            + usage.get("cacheWriteInputTokens", 0) * p.get("cache_write", p["input"])) / 1_000_000


def actor_id(user_id: str) -> str:
    return "m-" + hashlib.sha256(user_id.encode()).hexdigest()[:32]


def chat(payload: dict) -> dict:
    t0 = time.monotonic()
    ctx = TurnContext(user_id=payload["user_id"], display_name=payload.get("display_name") or "there",
                      tz=payload.get("tz") or "UTC", text=(payload.get("text") or "").strip(),
                      now=datetime.fromisoformat(payload["now"]) if payload.get("now") else datetime.now(UTC),
                      thread=payload.get("thread") or {})
    overrides = payload.get("model_overrides") or {}
    overview = appapi.call("overview", ctx.user_id, date=ctx.today.isoformat())
    content = header(ctx, overview) + "\n\n" + (ctx.text or "(empty message)")
    session = payload.get("session_id")
    actor = actor_id(ctx.user_id)
    if payload.get("history") is not None:
        hist = [{"role": h["role"], "content": [{"text": h["text"]}]} for h in payload["history"]]
    else:
        hist = memory.history(actor, session) if session else []
    max_calls = load_config("app")["limits"]["max_tool_calls_per_turn"]
    usage: dict = {}

    def run(mid: str) -> str:
        agent = Agent(model=bedrock_model("assistant", mid), name="buddy",
                      system_prompt=[{"text": load_prompt("assistant")}, {"cachePoint": {"type": "default"}}],
                      tools=build_tools(ctx), messages=json.loads(json.dumps(hist)), hooks=[Guard(ctx, max_calls)],
                      callback_handler=None)
        result = agent(content)
        u = result.metrics.accumulated_usage
        for k in ("inputTokens", "outputTokens", "cacheReadInputTokens", "cacheWriteInputTokens"):
            usage[k] = usage.get(k, 0) + int(u.get(k, 0) or 0)
        return str(result).strip()

    mid = model_id("assistant", overrides)
    fallback_used = None
    try:
        text = run(mid)
    except Exception as e:
        fb = (load_config("models").get("fallback") or {}).get("assistant")
        name = f"{type(e).__name__} {str(e)[:200]}"
        if not fb or fb == mid or ctx.mutations or not any(t in name for t in TRANSIENT):
            raise                      # never re-run a turn that already changed records
        log.warning("assistant model failed (%s); falling back", type(e).__name__)
        fallback_used, mid = fb, fb
        text = run(fb)
    if session and payload.get("history") is None:
        memory.save_turn(actor, session, ctx.text, text)
    usd = cost_usd(mid, usage)
    log.info(json.dumps({"event": "turn", "model": mid, "tools": ctx.calls, "mutations": len(ctx.mutations),
                         "ms": int((time.monotonic() - t0) * 1000), "usage": usage, "usd": round(usd, 5)}))
    return {"text": text, "actions": ctx.actions, "mutations": ctx.mutations, "tools_called": ctx.calls,
            "usage": usage, "usd": usd, "model_id": mid, "fallback_used": bool(fallback_used),
            "latency_s": round(time.monotonic() - t0, 2)}


def handle(payload: dict) -> dict:
    if payload.get("task", "chat") == "chat":
        return chat(payload)
    return {"text": "", "error": f"unknown task {payload.get('task')}"}

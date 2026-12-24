"""AgentCore Runtime server wrapper (HTTP /invocations + /ping)."""

from __future__ import annotations

import logging

from bedrock_agentcore.runtime import BedrockAgentCoreApp

from abbagent.agent.app import handle

logging.basicConfig(level=logging.INFO)
# Library loggers can echo prompts and tool inputs — keep them quiet (logs never carry message text).
for noisy in ("strands", "botocore", "httpx", "bedrock_agentcore.memory"):
    logging.getLogger(noisy).setLevel(logging.WARNING)
app = BedrockAgentCoreApp()


@app.entrypoint
def invoke(payload, context=None):
    session_id = getattr(context, "session_id", None) if context is not None else None
    payload = payload or {}
    if session_id and not payload.get("session_id"):
        payload["session_id"] = session_id
    return handle(payload)

"""The Accountabilabuddy app's agent operations (TypeScript, apps/api/src/agentHandler.ts) via Lambda invoke.

All rules (dates, Away, idempotent check-offs, plans) live there. The member's userId passed here always comes
from the verified Slack sender → linked account (worker), never from the model. Tests swap `_transport`.
"""

from __future__ import annotations

import functools
import json
from collections.abc import Callable
from typing import Any

import boto3
from botocore.config import Config


class AppApiError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


@functools.cache
def _lambda():
    return boto3.client("lambda", config=Config(read_timeout=30, retries={"mode": "standard", "max_attempts": 2}))


def _invoke(event: dict) -> dict:
    from abbagent.settings import get_settings

    resp = _lambda().invoke(FunctionName=get_settings().app_api_function, Payload=json.dumps(event).encode())
    body = json.loads(resp["Payload"].read() or b"{}")
    if resp.get("FunctionError"):
        raise RuntimeError(f"app api failed: {body.get('errorType')}")
    return body


_transport: Callable[[dict], dict] = _invoke


def set_transport(fn: Callable[[dict], dict]) -> None:
    global _transport
    _transport = fn


def call(op: str, user_id: str | None = None, **args: Any) -> Any:
    out = _transport({"op": op, "userId": user_id, "args": {k: v for k, v in args.items() if v is not None}})
    if not out.get("ok"):
        err = out.get("error") or {}
        raise AppApiError(int(err.get("status", 500)), err.get("code", "error"), err.get("message", "failed"))
    return out["result"]


def try_call(op: str, user_id: str | None = None, **args: Any) -> dict:
    """Like call, but errors come back as {"error": message} so a tool can show them to the model."""
    try:
        return {"ok": True, "result": call(op, user_id, **args)}
    except AppApiError as e:
        return {"ok": False, "error": e.message, "code": e.code}

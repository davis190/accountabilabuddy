"""Event claims (dedupe + lease), one-shot markers, thread notes and daily spend — DynamoDB EVENTS_TABLE.

Tests use the in-memory table (`use_memory()`). Item shape: pk/sk strings, optional ttl.
"""

from __future__ import annotations

import functools
import time
from datetime import UTC, datetime
from typing import Any

import boto3
from boto3.dynamodb.conditions import Attr

EVENT_TTL = 86400 * 14
LEASE_SECONDS = 330
THREAD_TTL = 86400 * 30


class Conflict(Exception):
    pass


class _Dynamo:
    def __init__(self, name: str):
        self.t = boto3.resource("dynamodb").Table(name)

    def get(self, pk: str, sk: str) -> dict | None:
        return self.t.get_item(Key={"pk": pk, "sk": sk}).get("Item")

    def put(self, item: dict) -> None:
        self.t.put_item(Item=item)

    def put_new(self, item: dict) -> None:
        try:
            self.t.put_item(Item=item, ConditionExpression=Attr("pk").not_exists())
        except self.t.meta.client.exceptions.ConditionalCheckFailedException as e:
            raise Conflict() from e

    def delete(self, pk: str, sk: str) -> None:
        self.t.delete_item(Key={"pk": pk, "sk": sk})

    def add(self, pk: str, sk: str, field: str, amount: float, ttl: int) -> float:
        from decimal import Decimal

        r = self.t.update_item(Key={"pk": pk, "sk": sk}, UpdateExpression="ADD #f :a SET #t = :ttl",
                               ExpressionAttributeNames={"#f": field, "#t": "ttl"},
                               ExpressionAttributeValues={":a": Decimal(str(round(amount, 6))), ":ttl": ttl},
                               ReturnValues="UPDATED_NEW")
        return float(r["Attributes"][field])


class _Memory:
    def __init__(self):
        self.items: dict[tuple[str, str], dict] = {}

    def get(self, pk, sk):
        it = self.items.get((pk, sk))
        return dict(it) if it else None

    def put(self, item):
        self.items[(item["pk"], item["sk"])] = dict(item)

    def put_new(self, item):
        if (item["pk"], item["sk"]) in self.items:
            raise Conflict()
        self.put(item)

    def delete(self, pk, sk):
        self.items.pop((pk, sk), None)

    def add(self, pk, sk, field, amount, ttl):
        it = self.items.setdefault((pk, sk), {"pk": pk, "sk": sk})
        it[field] = float(it.get(field, 0)) + amount
        it["ttl"] = ttl
        return it[field]


_memory: _Memory | None = None


def use_memory() -> _Memory:
    global _memory
    _memory = _Memory()
    _table.cache_clear()
    return _memory


@functools.cache
def _table():
    if _memory is not None:
        return _memory
    from abbagent.settings import get_settings

    return _Dynamo(get_settings().events_table)


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


# ── event claims ────────────────────────────────────────────────────────────

def claim_new(key: str) -> bool:
    """Ingress: record before acknowledging Slack. False = duplicate delivery."""
    try:
        _table().put_new({"pk": f"EVENT#{key}", "sk": "-", "status": "queued", "created_at": _now(),
                          "ttl": int(time.time()) + EVENT_TTL})
        return True
    except Conflict:
        return False


def release(key: str) -> None:
    _table().delete(f"EVENT#{key}", "-")


def start(key: str) -> bool:
    """Worker lease. False = already done, or another worker holds a live lease."""
    now = int(time.time())
    cur = _table().get(f"EVENT#{key}", "-")
    if cur and (cur.get("status") == "done" or (cur.get("status") == "processing" and int(cur.get("lease_until", 0)) > now)):
        return False
    _table().put({**(cur or {"pk": f"EVENT#{key}", "sk": "-", "created_at": _now()}), "status": "processing",
                  "lease_until": now + LEASE_SECONDS, "ttl": now + EVENT_TTL})
    return True


def finish(key: str) -> None:
    cur = _table().get(f"EVENT#{key}", "-") or {"pk": f"EVENT#{key}", "sk": "-"}
    _table().put({**cur, "status": "done", "finished_at": _now(), "ttl": int(time.time()) + EVENT_TTL})


def fail(key: str, error: str) -> None:
    cur = _table().get(f"EVENT#{key}", "-") or {"pk": f"EVENT#{key}", "sk": "-"}
    _table().put({**cur, "status": "failed", "error": error[:300], "lease_until": 0})


# ── threads the bot started (check-ins, recaps) or answered ─────────────────

def note_thread(channel: str, root_ts: str, **fields: Any) -> None:
    pk, sk = f"THREAD#{channel}#{root_ts}", "-"
    cur = _table().get(pk, sk) or {"pk": pk, "sk": sk, "created_at": _now()}
    _table().put({**cur, **fields, "ttl": int(time.time()) + THREAD_TTL})


def get_thread(channel: str, root_ts: str) -> dict:
    return _table().get(f"THREAD#{channel}#{root_ts}", "-") or {}


# ── spend (per member per UTC day) ──────────────────────────────────────────

def add_spend(user_id: str, usd: float) -> float:
    day = datetime.now(UTC).date().isoformat()
    return _table().add(f"SPEND#{day}", user_id, "usd", usd, int(time.time()) + 86400 * 40)


def spend_today(user_id: str) -> float:
    day = datetime.now(UTC).date().isoformat()
    return float((_table().get(f"SPEND#{day}", user_id) or {}).get("usd", 0))

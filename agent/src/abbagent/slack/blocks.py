"""Block Kit for check-ins, recaps and confirmations. Button values are JSON the worker re-validates."""

from __future__ import annotations

import json


def _button(text: str, action_id: str, value: dict, style: str | None = None) -> dict:
    b = {"type": "button", "text": {"type": "plain_text", "text": text[:75]}, "action_id": action_id,
         "value": json.dumps(value)[:2000]}
    if style:
        b["style"] = style
    return b


def checkin_blocks(c: dict) -> list[dict]:
    """c = app op `checkin` result: text, date, items[{key,name,unit}], missed[{key,name,date,unit}]."""
    blocks: list[dict] = [{"type": "section", "text": {"type": "mrkdwn", "text": c["text"]}}]
    for it in c.get("items", []):
        blocks.append({
            "type": "actions",
            "block_id": f"ci:{it['key']}"[:255],
            "elements": [
                _button(f"✓ {it['name']}", "done", {"goal": it["key"], "name": it["name"], "date": c["date"], "unit": it.get("unit")}, "primary"),
                _button("Not today", "skip", {"goal": it["key"], "name": it["name"], "date": c["date"]}),
            ],
        })
    for it in c.get("missed", []):
        blocks.append({
            "type": "actions",
            "block_id": f"mi:{it['key']}"[:255],
            "elements": [
                _button(f"✓ Did {it['name']} {it['date'][5:]}", "done", {"goal": it["key"], "name": it["name"], "date": it["date"], "unit": it.get("unit")}, "primary"),
                _button("Didn't", "skip", {"goal": it["key"], "name": it["name"], "date": it["date"]}),
            ],
        })
    return blocks


def resolved(blocks: list[dict], block_id: str, note: str) -> list[dict]:
    """Replace one button row with a context line (after a button was used)."""
    out = []
    for b in blocks:
        if b.get("block_id") == block_id:
            out.append({"type": "context", "block_id": block_id, "elements": [{"type": "mrkdwn", "text": note}]})
        else:
            out.append(b)
    return out


def away_confirm(dates: list[str]) -> list[dict]:
    label = ", ".join(dates)
    return [
        {"type": "section", "text": {"type": "mrkdwn", "text": f"Mark *{label}* as Away? That pauses check-offs and lowers this week's targets, and clears anything already logged on those days."}},
        {"type": "actions", "block_id": "away", "elements": [
            _button("Mark Away", "away_confirm", {"dates": dates}, "primary"),
            _button("Cancel", "away_cancel", {"dates": dates}),
        ]},
    ]

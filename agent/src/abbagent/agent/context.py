"""Turn context and the code-rendered header the model reads before the member's message (no Strands import)."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo


@dataclass
class TurnContext:
    user_id: str
    display_name: str
    tz: str
    text: str
    now: datetime = field(default_factory=lambda: datetime.now(UTC))
    thread: dict = field(default_factory=dict)
    actions: list[dict] = field(default_factory=list)       # buttons the worker adds to the reply
    mutations: list[dict] = field(default_factory=list)     # writes this turn (op + summary), for logs/evals
    calls: list[str] = field(default_factory=list)

    @property
    def local(self) -> datetime:
        return self.now.astimezone(ZoneInfo(self.tz))

    @property
    def today(self) -> date:
        return self.local.date()


def calendar_line(today: date) -> str:
    """Explicit dates so the model never computes them: last 6 days, today, next 13."""
    days = []
    for off in range(-6, 14):
        d = today + timedelta(days=off)
        tag = " (today)" if off == 0 else " (yesterday)" if off == -1 else " (tomorrow)" if off == 1 else ""
        days.append(f"{d.strftime('%a')} {d.isoformat()}{tag}")
    return "[calendar — use these dates, never compute your own: " + " · ".join(days) + "]"


def goal_line(g: dict) -> str:
    parts = [f"{g['name']} (goal: \"{g['key']}\")"]
    if len(g.get("groups") or []) > 1:
        parts.append(f"in groups {', '.join(g['groups'])} — logged once for all")
    parts.append(f"{g['completedDaysThisWeek']}/{g['targetDaysThisWeek']} days this week")
    parts.append("done today" if g.get("doneToday") else "not done today")
    if g.get("measure"):
        m = g["measure"]
        parts.append(f"tracks {m['unit']} (needs an amount when logged)")
        if g.get("amountToday"):
            parts.append(f"{g['amountToday']} {m['unit']} today")
        if g.get("pace"):
            parts.append(g["pace"])
    if g.get("plannedDates"):
        parts.append("planned this week: " + ", ".join(g["plannedDates"]))
    if g.get("snoozedUntil"):
        parts.append(f"not asked about until {g['snoozedUntil']}")
    return "• " + " · ".join(parts)


def header(ctx: TurnContext, overview: dict) -> str:
    local = ctx.local
    lines = [
        f"[member: {ctx.display_name} · local time {local.strftime('%A %Y-%m-%d %H:%M')} {ctx.tz}]",
        calendar_line(ctx.today),
    ]
    if overview.get("away"):
        lines.append("[today is marked Away — nothing can be checked off today]")
    if overview.get("awayDates"):
        lines.append("[Away days this week: " + ", ".join(overview["awayDates"]) + "]")
    goals = overview.get("goals") or []
    lines.append("[goals today (from the app):\n" + ("\n".join(goal_line(g) for g in goals) or "none") + "]")
    t = ctx.thread or {}
    if t.get("kind") == "checkin":
        lines.append(f"[this thread is the daily check-in for {t.get('date')}; it asked about: "
                     + (", ".join(t.get("asked") or []) or "nothing") + "]")
    elif t.get("kind") == "recap":
        lines.append("[this thread is the weekly recap]")
    if t.get("pending"):
        p = t["pending"]
        lines.append(f"[waiting for an amount: {p.get('unit')} for \"{p.get('goal')}\" on {p.get('date')} — a bare number "
                     "in this message is that amount]")
    return "\n".join(lines)

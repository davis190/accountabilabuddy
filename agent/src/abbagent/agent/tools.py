"""Strands tools bound to one member. Each is a thin call to the app's agent operations (apps/api agentHandler);
the app enforces every rule and its error message goes back to the model verbatim."""

from __future__ import annotations

import json
import re

from strands import tool

from abbagent import appapi
from abbagent.agent.context import TurnContext

WRITES = {"log_goal", "unlog_goal", "set_plan", "clear_plan", "snooze", "unsnooze"}


def _out(ctx: TurnContext, op: str, **args) -> str:
    r = appapi.try_call(op, ctx.user_id, **args)
    if r["ok"] and op in WRITES and not (op == "log_goal" and r["result"].get("needsAmount")):
        ctx.mutations.append({"op": op, "args": args})
    return json.dumps(r["result"] if r["ok"] else {"error": r["error"]}, default=str)


NUMBER = re.compile(r"(?<![\w.])\d+(?:\.\d+)?")


def amount_problem(text: str, amount: float | None) -> str | None:
    """The model never converts or adds amounts: when the member typed digits, a logged amount must be one of
    those numbers exactly (each run its own entry). Word amounts ("four and a half") have no digits and pass."""
    if amount is None:
        return None
    typed = {float(n) for n in NUMBER.findall(text.replace(",", ""))}
    if not typed or any(abs(t - amount) < 1e-9 for t in typed):
        return None
    return ("not saved: the amount must be a number the member typed, unchanged — never convert units or add "
            "amounts up. If they gave another unit, ask for the goal's unit; for several runs log each amount.")


def build_tools(ctx: TurnContext) -> list:
    @tool
    def log_goal(goal: str, date: str = "", amount: float | None = None, no_amount: bool = False) -> str:
        """Check a goal off for a day the member says they did it (today unless they name a past day).

        Args:
            goal: the goal's name as listed in the header (e.g. "run").
            date: YYYY-MM-DD from the calendar line; empty = today. Never a future date.
            amount: how much, for goals that track an amount (e.g. 4.2 for miles). Only a number the member gave.
            no_amount: true only when the member says they don't know or won't give the amount.
        Returns needsAmount=true (nothing saved) when an amount is required — then ask for it.
        """
        if problem := amount_problem(ctx.text, amount):
            return json.dumps({"error": problem})
        return _out(ctx, "log_goal", goal=goal, date=date or None, amount=amount, noAmount=no_amount or None)

    @tool
    def unlog_goal(goal: str, date: str = "") -> str:
        """Undo a check-off (and that day's amounts) when the member says it didn't happen or was a mistake."""
        return _out(ctx, "unlog_goal", goal=goal, date=date or None)

    @tool
    def set_plan(goal: str, dates: list[str], note: str = "") -> str:
        """Record the days the member says they WILL do a goal ("I'll run Wednesday and Friday").

        The check-in then asks about this goal only on those days for the weeks they fall in. Dates come from the
        calendar line: today or later, at most 13 days ahead.
        """
        return _out(ctx, "set_plan", goal=goal, dates=dates, note=note or None)

    @tool
    def clear_plan(goal: str, week_of: str = "") -> str:
        """Drop a plan so the check-in goes back to asking until the weekly target is met. week_of: any date in that week."""
        return _out(ctx, "clear_plan", goal=goal, weekOf=week_of or None)

    @tool
    def snooze_goal(goal: str, resume_on: str, note: str = "") -> str:
        """Stop asking about a goal for a while.

        Args:
            goal: the goal's name from the header.
            resume_on: the FIRST day to ask about it again, from the calendar line ("skip it this week" → next week's
                Monday; "don't ask until Thursday" → that Thursday).
        """
        return _out(ctx, "snooze", goal=goal, until=resume_on, note=note or None)

    @tool
    def unsnooze_goal(goal: str) -> str:
        """Start asking about a snoozed goal again."""
        return _out(ctx, "unsnooze", goal=goal)

    @tool
    def get_progress(goal: str) -> str:
        """Totals, pace toward the target, average needed per week and recent weeks for a goal that tracks an amount."""
        return _out(ctx, "progress", goal=goal)

    @tool
    def get_day(date: str) -> str:
        """Goal status for another day (YYYY-MM-DD from the calendar line)."""
        return _out(ctx, "overview", date=date)

    @tool
    def propose_away(dates: list[str]) -> str:
        """Offer to mark days Away (travel/sick): shows a Confirm button; nothing changes until the member taps it.
        Only days in the current week (Mon–Sun) can be Away."""
        ctx.actions.append({"type": "away", "dates": sorted(set(dates))})
        return json.dumps({"shown": "confirm button", "dates": sorted(set(dates))})

    return [log_goal, unlog_goal, set_plan, clear_plan, snooze_goal, unsnooze_goal, get_progress, get_day, propose_away]

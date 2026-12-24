from datetime import UTC, datetime

from abbagent.agent.context import TurnContext, calendar_line, header


def test_calendar_names_today_and_weekdays():
    ctx = TurnContext(user_id="u", display_name="Ada", tz="America/Chicago", text="hi",
                      now=datetime(2026, 12, 25, 3, 0, tzinfo=UTC))      # Dec 24, 9 PM in Chicago
    line = calendar_line(ctx.today)
    assert "Thu 2026-12-24 (today)" in line and "Wed 2026-12-23 (yesterday)" in line and "Fri 2026-12-25 (tomorrow)" in line


def test_header_carries_goals_plans_and_pending_amount():
    ctx = TurnContext(user_id="u", display_name="Ada", tz="UTC", text="4", now=datetime(2026, 12, 24, 12, tzinfo=UTC),
                      thread={"kind": "checkin", "date": "2026-12-24", "asked": ["Run"],
                              "pending": {"goal": "run", "date": "2026-12-24", "unit": "miles"}})
    overview = {"goals": [{"key": "run", "name": "Run", "groups": ["A", "B"], "completedDaysThisWeek": 1,
                           "targetDaysThisWeek": 3, "doneToday": False, "measure": {"unit": "miles"},
                           "pace": "10 / 1,000 miles — 5 miles behind pace", "plannedDates": ["2026-12-26"]}]}
    h = header(ctx, overview)
    assert 'Run (goal: "run")' in h and "logged once for all" in h and "planned this week: 2026-12-26" in h
    assert "needs an amount" in h and "waiting for an amount: miles" in h and "daily check-in for 2026-12-24" in h


def test_amount_must_be_a_typed_number():
    from abbagent.agent.tools import amount_problem

    assert amount_problem("ran 4.2 miles", 4.2) is None
    assert amount_problem("about four and a half", 4.5) is None
    assert amount_problem("ran 3 this morning and 2 tonight", 3) is None
    assert amount_problem("ran a 5k", 3.1) is not None
    assert amount_problem("ran 3 this morning and 2 tonight", 5) is not None
    assert amount_problem("ran 1,200 meters", 0.75) is not None
    assert amount_problem("did it", None) is None

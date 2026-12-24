/**
 * What the Slack check-in asks about on a day: deterministic rules, no model.
 *
 * Goals are grouped across groups by name ("Run" in two groups is one thing to ask about; logging it logs in
 * both — owner decision 2026-12-24). For each such goal on `date`:
 *  - done (checked in any of its groups), Away, snoozed, or not active → not asked;
 *  - a plan for this week exists → asked only on the planned days;
 *  - otherwise → asked until this week's (Away-adjusted) target is met.
 * A planned day that passed without a check-off is mentioned once, the next day ("you planned to run yesterday").
 */
import type { GoalPlan, GoalSnooze } from './types.js';
import { addDays } from './week.js';

/** Normalized goal name used to merge the same goal across groups. */
export function goalKey(name: string): string {
  return name.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
}

export interface CheckInGoalInput {
  key: string;
  name: string;
  /** Checked on `date` in any of its groups. */
  doneToday: boolean;
  /** Days completed this week (max across its groups). */
  completedDaysThisWeek: number;
  /** Away-adjusted weekly target (max across its groups). */
  targetDaysThisWeek: number;
  /** Dates this week with a check-off. */
  completedDates: string[];
  plan?: Pick<GoalPlan, 'plannedDates'>;
  snooze?: Pick<GoalSnooze, 'until'>;
}

export type AskReason = 'planned_today' | 'below_target' | 'daily';
export type SkipReason = 'done' | 'away' | 'snoozed' | 'not_planned_today' | 'target_met';

export interface CheckInDecision {
  key: string;
  name: string;
  ask: boolean;
  reason: AskReason | SkipReason;
  /** A planned date (yesterday) that passed with no check-off. */
  missedPlannedDate?: string;
}

export function decideCheckIn(goal: CheckInGoalInput, date: string, away: boolean): CheckInDecision {
  const base = { key: goal.key, name: goal.name };
  const yesterday = addDays(date, -1);
  const missed =
    goal.plan?.plannedDates.includes(yesterday) && !goal.completedDates.includes(yesterday)
      ? { missedPlannedDate: yesterday }
      : {};
  if (goal.doneToday) return { ...base, ask: false, reason: 'done', ...missed };
  if (away) return { ...base, ask: false, reason: 'away', ...missed };
  if (goal.snooze && date < goal.snooze.until) return { ...base, ask: false, reason: 'snoozed' };
  if (goal.plan) {
    return goal.plan.plannedDates.includes(date)
      ? { ...base, ask: true, reason: 'planned_today', ...missed }
      : { ...base, ask: false, reason: 'not_planned_today', ...missed };
  }
  if (goal.targetDaysThisWeek >= 7) return { ...base, ask: true, reason: 'daily' };
  if (goal.completedDaysThisWeek >= goal.targetDaysThisWeek) {
    return { ...base, ask: false, reason: 'target_met' };
  }
  return { ...base, ask: true, reason: 'below_target' };
}

/** Wall-clock HH:MM for `now` in an IANA timezone. */
export function localTimeInTimezone(timezone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const h = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const m = parts.find((p) => p.type === 'minute')?.value ?? '00';
  return `${h}:${m}`;
}

function minutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/**
 * A daily send is due once local time reaches `at` and for `graceMinutes` after (so a late tick or a deploy
 * still sends, but linking at 11 PM doesn't trigger an 8 PM check-in). Callers dedupe per local date.
 */
export function isDueAt(localTime: string, at: string, graceMinutes = 120): boolean {
  const diff = minutes(localTime) - minutes(at);
  return diff >= 0 && diff < graceMinutes;
}

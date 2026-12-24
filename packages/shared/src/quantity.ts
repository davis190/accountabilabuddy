/**
 * Quantity goals: amounts logged toward a period target (e.g. 1,000 miles a year).
 *
 * Pace is linear over calendar days (owner decision 2026-12-24): by the end of day N of a D-day period you
 * "should" have target × N / D. Away days don't change the pace line. All numbers here are computed by code;
 * the web and the Slack agent only display them.
 */
import type { GoalMeasure, MeasurePeriod, QuantityEntry, Weekday } from './types.js';
import { addDays, parseLocalDate, weekStartDate } from './week.js';
import { ValidationError, requireLocalDate, requireString } from './validation.js';

export const MEASURE_PERIODS: MeasurePeriod[] = ['week', 'month', 'year', 'custom'];
export const MAX_AMOUNT = 100_000;

export interface PeriodRange {
  start: string;
  end: string;
}

export type PaceStatus = 'not_started' | 'ahead' | 'on_pace' | 'behind' | 'reached' | 'ended';

export interface QuantityProgress {
  unit: string;
  period: MeasurePeriod;
  periodStart: string;
  periodEnd: string;
  asOf: string;
  total: number;
  target: number;
  remaining: number;
  percent: number;
  daysTotal: number;
  /** Days from the period start through `asOf`, inclusive (0 before the start). */
  daysElapsed: number;
  /** Days left after `asOf`. */
  daysRemaining: number;
  /** Where linear pace puts you at the end of `asOf`. */
  expectedByNow: number;
  /** total − expectedByNow (negative = behind). */
  aheadBy: number;
  /** aheadBy expressed in days of pace (negative = behind). */
  aheadByDays: number;
  status: PaceStatus;
  /** Per-week average still needed to finish on target, counting from tomorrow. 0 once reached. */
  neededPerWeek: number;
  /** Average per week so far this period. */
  currentPerWeek: number;
  /** End-of-period total if the current average holds. */
  projectedTotal: number;
}

export function round(value: number, places = 1): number {
  const f = 10 ** places;
  return Math.round(value * f) / f;
}

export function daysBetweenInclusive(start: string, end: string): number {
  const ms = parseLocalDate(end).getTime() - parseLocalDate(start).getTime();
  return Math.round(ms / 86_400_000) + 1;
}

function monthEnd(localDate: string): string {
  const d = parseLocalDate(localDate);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
  return last.toISOString().slice(0, 10);
}

/** The period containing `onDate` (custom: always its fixed range). */
export function periodFor(measure: GoalMeasure, onDate: string, weekStartsOn: Weekday = 'monday'): PeriodRange {
  switch (measure.period) {
    case 'week': {
      const start = weekStartDate(onDate, weekStartsOn);
      return { start, end: addDays(start, 6) };
    }
    case 'month': {
      const start = `${onDate.slice(0, 7)}-01`;
      return { start, end: monthEnd(start) };
    }
    case 'year': {
      const y = onDate.slice(0, 4);
      return { start: `${y}-01-01`, end: `${y}-12-31` };
    }
    case 'custom':
      return { start: measure.startDate!, end: measure.endDate! };
  }
}

export function sumEntries(entries: Pick<QuantityEntry, 'amount' | 'localDate'>[], range?: PeriodRange): number {
  const total = entries
    .filter((e) => !range || (e.localDate >= range.start && e.localDate <= range.end))
    .reduce((acc, e) => acc + e.amount, 0);
  return round(total, 2);
}

/** Within half a day of pace counts as on pace. */
const ON_PACE_DAYS = 0.5;

export function quantityProgress(
  measure: GoalMeasure,
  entries: Pick<QuantityEntry, 'amount' | 'localDate'>[],
  asOf: string,
  weekStartsOn: Weekday = 'monday',
): QuantityProgress {
  const range = periodFor(measure, asOf, weekStartsOn);
  const target = measure.targetAmount;
  const total = sumEntries(entries, range);
  const daysTotal = daysBetweenInclusive(range.start, range.end);
  const daysElapsed =
    asOf < range.start ? 0 : asOf > range.end ? daysTotal : daysBetweenInclusive(range.start, asOf);
  const daysRemaining = daysTotal - daysElapsed;
  const perDay = target / daysTotal;
  const expectedByNow = perDay * daysElapsed;
  const aheadBy = total - expectedByNow;
  const aheadByDays = perDay > 0 ? aheadBy / perDay : 0;
  const remaining = Math.max(0, target - total);

  let status: PaceStatus;
  if (total >= target) status = 'reached';
  else if (daysElapsed === 0) status = 'not_started';
  else if (daysRemaining === 0) status = 'ended';
  else if (aheadByDays >= ON_PACE_DAYS) status = 'ahead';
  else if (aheadByDays <= -ON_PACE_DAYS) status = 'behind';
  else status = 'on_pace';

  const currentPerWeek = daysElapsed > 0 ? (total / daysElapsed) * 7 : 0;
  const neededPerWeek =
    remaining === 0 ? 0 : daysRemaining > 0 ? (remaining / daysRemaining) * 7 : remaining;
  const projectedTotal = daysElapsed > 0 ? (total / daysElapsed) * daysTotal : 0;

  return {
    unit: measure.unit,
    period: measure.period,
    periodStart: range.start,
    periodEnd: range.end,
    asOf,
    total,
    target,
    remaining: round(remaining, 2),
    percent: target > 0 ? round((total / target) * 100, 1) : 0,
    daysTotal,
    daysElapsed,
    daysRemaining,
    expectedByNow: round(expectedByNow, 2),
    aheadBy: round(aheadBy, 2),
    aheadByDays: round(aheadByDays, 1),
    status,
    neededPerWeek: round(neededPerWeek, 2),
    currentPerWeek: round(currentPerWeek, 2),
    projectedTotal: round(projectedTotal, 1),
  };
}

export interface SeriesPoint {
  start: string;
  end: string;
  total: number;
}

/** Totals per week (group week) from the week containing `from` through the week containing `to`. */
export function weeklySeries(
  entries: Pick<QuantityEntry, 'amount' | 'localDate'>[],
  from: string,
  to: string,
  weekStartsOn: Weekday = 'monday',
): SeriesPoint[] {
  const out: SeriesPoint[] = [];
  for (let s = weekStartDate(from, weekStartsOn); s <= to; s = addDays(s, 7)) {
    const range = { start: s, end: addDays(s, 6) };
    out.push({ ...range, total: sumEntries(entries, range) });
  }
  return out;
}

export function monthlySeries(
  entries: Pick<QuantityEntry, 'amount' | 'localDate'>[],
  from: string,
  to: string,
): SeriesPoint[] {
  const out: SeriesPoint[] = [];
  for (let s = `${from.slice(0, 7)}-01`; s <= to; s = addDays(monthEnd(s), 1)) {
    const range = { start: s, end: monthEnd(s) };
    out.push({ ...range, total: sumEntries(entries, range) });
  }
  return out;
}

/** Running total by day with the linear pace line, for the cumulative chart. Stops at `asOf`. */
export function cumulativeSeries(
  measure: GoalMeasure,
  entries: Pick<QuantityEntry, 'amount' | 'localDate'>[],
  asOf: string,
  weekStartsOn: Weekday = 'monday',
): Array<{ date: string; total: number; pace: number }> {
  const range = periodFor(measure, asOf, weekStartsOn);
  const daysTotal = daysBetweenInclusive(range.start, range.end);
  const byDate = new Map<string, number>();
  for (const e of entries) byDate.set(e.localDate, (byDate.get(e.localDate) ?? 0) + e.amount);
  const out: Array<{ date: string; total: number; pace: number }> = [];
  let running = 0;
  const last = asOf < range.end ? asOf : range.end;
  for (let d = range.start, i = 1; d <= last; d = addDays(d, 1), i += 1) {
    running += byDate.get(d) ?? 0;
    out.push({ date: d, total: round(running, 2), pace: round((measure.targetAmount * i) / daysTotal, 2) });
  }
  return out;
}

export function requireAmount(value: unknown, field = 'amount'): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > MAX_AMOUNT) {
    throw new ValidationError(`Invalid ${field}`, { [field]: `must be a number above 0 and at most ${MAX_AMOUNT}` });
  }
  return round(value, 2);
}

/** Validate a measure from a request body; `null` / `false` clears it (returns null). */
export function parseMeasure(value: unknown): GoalMeasure | null {
  if (value === null || value === false) return null;
  if (typeof value !== 'object' || value === undefined) {
    throw new ValidationError('Invalid measure', { measure: 'must be an object or null' });
  }
  const v = value as Record<string, unknown>;
  const unit = requireString(v.unit, 'measure.unit', 1, 20).replace(/[<>&]/g, '');
  const period = v.period as MeasurePeriod;
  if (!MEASURE_PERIODS.includes(period)) {
    throw new ValidationError('Invalid measure.period', { 'measure.period': `must be one of ${MEASURE_PERIODS.join(', ')}` });
  }
  const targetAmount = requireAmount(v.targetAmount, 'measure.targetAmount');
  const measure: GoalMeasure = { unit, period, targetAmount };
  if (period === 'custom') {
    measure.startDate = requireLocalDate(v.startDate, 'measure.startDate');
    measure.endDate = requireLocalDate(v.endDate, 'measure.endDate');
    if (measure.endDate < measure.startDate) {
      throw new ValidationError('Invalid measure.endDate', { 'measure.endDate': 'must be on or after the start date' });
    }
    if (daysBetweenInclusive(measure.startDate, measure.endDate) > 3660) {
      throw new ValidationError('Invalid measure.endDate', { 'measure.endDate': 'range must be at most 10 years' });
    }
  }
  return measure;
}

export function periodLabel(measure: GoalMeasure): string {
  switch (measure.period) {
    case 'week':
      return 'this week';
    case 'month':
      return 'this month';
    case 'year':
      return 'this year';
    case 'custom':
      return `${measure.startDate} – ${measure.endDate}`;
  }
}

function fmt(n: number): string {
  return Number.isInteger(n) ? n.toLocaleString('en-US') : n.toLocaleString('en-US', { maximumFractionDigits: 1 });
}

/** One plain-language line, shared by the web, the check-in and the recap. */
export function paceSentence(p: QuantityProgress): string {
  const u = p.unit;
  const head = `${fmt(p.total)} / ${fmt(p.target)} ${u}`;
  switch (p.status) {
    case 'reached':
      return `${head} — target reached!`;
    case 'not_started':
      return `${head} — starts ${p.periodStart}`;
    case 'ended':
      return `${head} — period ended ${fmt(p.remaining)} ${u} short`;
    case 'on_pace':
      return `${head} — on pace · ${fmt(p.neededPerWeek)} ${u}/week to finish`;
    case 'ahead':
      return `${head} — ${fmt(p.aheadBy)} ${u} ahead of pace · ${fmt(p.neededPerWeek)} ${u}/week to finish`;
    case 'behind':
      return `${head} — ${fmt(-p.aheadBy)} ${u} behind pace · need ${fmt(p.neededPerWeek)} ${u}/week (averaging ${fmt(p.currentPerWeek)})`;
  }
}

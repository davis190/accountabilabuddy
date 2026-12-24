import {
  addMonthsClamped,
  countedEntries,
  cumulativeSeries,
  monthlySeries,
  paceSentence,
  parseMeasure,
  periodFor,
  quantityProgress,
  weeklySeries,
} from '../quantity.js';
import { decideCheckIn, goalKey, isDueAt, localTimeInTimezone } from '../checkins.js';
import type { GoalMeasure } from '../types.js';

const yearly: GoalMeasure = { unit: 'miles', period: 'year', targetAmount: 1000 };
const e = (localDate: string, amount: number) => ({ localDate, amount });

describe('periods', () => {
  it('resolves week, month, year and custom ranges', () => {
    expect(periodFor({ ...yearly, period: 'week' }, '2026-12-24')).toEqual({ start: '2026-12-21', end: '2026-12-27' });
    expect(periodFor({ ...yearly, period: 'month' }, '2027-02-10')).toEqual({ start: '2027-02-01', end: '2027-02-28' });
    expect(periodFor(yearly, '2027-06-01')).toEqual({ start: '2027-01-01', end: '2027-12-31' });
    expect(
      periodFor({ ...yearly, period: 'custom', startDate: '2027-03-01', endDate: '2027-05-31' }, '2027-01-01'),
    ).toEqual({ start: '2027-03-01', end: '2027-05-31' });
  });
});

describe('quantityProgress', () => {
  it('is linear over calendar days and reports behind with the weekly average needed', () => {
    // Day 73 of 365 → pace 200 mi. 150 logged → 50 behind.
    const entries = [e('2027-01-10', 100), e('2027-03-01', 50), e('2026-12-31', 999)];
    const p = quantityProgress(yearly, entries, '2027-03-14');
    expect(p.total).toBe(150);
    expect(p.daysElapsed).toBe(73);
    expect(p.expectedByNow).toBe(200);
    expect(p.aheadBy).toBe(-50);
    expect(p.aheadByDays).toBeCloseTo(-18.2, 1);
    expect(p.status).toBe('behind');
    expect(p.remaining).toBe(850);
    expect(p.neededPerWeek).toBeCloseTo((850 / 292) * 7, 2);
    expect(p.currentPerWeek).toBeCloseTo((150 / 73) * 7, 2);
    expect(paceSentence(p)).toContain('50 miles behind pace');
  });

  it('marks ahead, on pace, reached and not started', () => {
    expect(quantityProgress(yearly, [e('2027-01-02', 10)], '2027-01-02').status).toBe('ahead');
    expect(quantityProgress(yearly, [e('2027-01-01', 2.74)], '2027-01-01').status).toBe('on_pace');
    expect(quantityProgress(yearly, [e('2027-05-01', 1000)], '2027-05-01').status).toBe('reached');
    const custom: GoalMeasure = { unit: 'km', period: 'custom', targetAmount: 100, startDate: '2027-03-01', endDate: '2027-03-31' };
    expect(quantityProgress(custom, [], '2027-02-01').status).toBe('not_started');
    expect(quantityProgress(custom, [], '2027-04-02').status).toBe('ended');
  });
});

describe('series', () => {
  it('buckets by week, month and running total with pace', () => {
    const entries = [e('2026-12-21', 3), e('2026-12-23', 4), e('2026-12-29', 5)];
    expect(weeklySeries(entries, '2026-12-21', '2027-01-03').map((p) => p.total)).toEqual([7, 5]);
    expect(monthlySeries(entries, '2026-12-01', '2027-01-15').map((p) => p.total)).toEqual([12, 0]);
    const week: GoalMeasure = { unit: 'mi', period: 'week', targetAmount: 14 };
    const cum = cumulativeSeries(week, entries, '2026-12-23');
    expect(cum).toEqual([
      { date: '2026-12-21', total: 3, pace: 2 },
      { date: '2026-12-22', total: 3, pace: 4 },
      { date: '2026-12-23', total: 7, pace: 6 },
    ]);
  });
});

describe('parseMeasure', () => {
  it('validates and clears', () => {
    expect(parseMeasure(null)).toBeNull();
    expect(parseMeasure({ unit: 'miles', period: 'year', targetAmount: 1000 })).toEqual(yearly);
    expect(() => parseMeasure({ unit: 'miles', period: 'decade', targetAmount: 1 })).toThrow();
    expect(() => parseMeasure({ unit: 'miles', period: 'year', targetAmount: 0 })).toThrow();
    expect(() =>
      parseMeasure({ unit: 'mi', period: 'custom', targetAmount: 5, startDate: '2027-02-01', endDate: '2027-01-01' }),
    ).toThrow();
  });
});

describe('check-in decisions', () => {
  const run = {
    key: goalKey('  Run '),
    name: 'Run',
    doneToday: false,
    completedDaysThisWeek: 0,
    targetDaysThisWeek: 3,
    completedDates: [] as string[],
  };

  it('merges names case- and space-insensitively', () => {
    expect(goalKey('No  food after Dinner')).toBe('no food after dinner');
  });

  it('asks on planned days only once a plan exists ("Wed and Fri")', () => {
    const plan = { plannedDates: ['2026-12-23', '2026-12-25'] };
    expect(decideCheckIn({ ...run, plan }, '2026-12-22', false)).toMatchObject({ ask: false, reason: 'not_planned_today' });
    expect(decideCheckIn({ ...run, plan }, '2026-12-23', false)).toMatchObject({ ask: true, reason: 'planned_today' });
    expect(decideCheckIn({ ...run, plan }, '2026-12-24', false)).toMatchObject({
      ask: false,
      missedPlannedDate: '2026-12-23',
    });
  });

  it('asks until the weekly target is met, every day for daily goals, and respects done/away/snooze', () => {
    expect(decideCheckIn(run, '2026-12-22', false).ask).toBe(true);
    expect(decideCheckIn({ ...run, completedDaysThisWeek: 3 }, '2026-12-22', false).reason).toBe('target_met');
    expect(decideCheckIn({ ...run, targetDaysThisWeek: 7, completedDaysThisWeek: 9 }, '2026-12-22', false).ask).toBe(true);
    expect(decideCheckIn({ ...run, doneToday: true }, '2026-12-22', false).reason).toBe('done');
    expect(decideCheckIn(run, '2026-12-22', true).reason).toBe('away');
    expect(decideCheckIn({ ...run, snooze: { until: '2026-12-28' } }, '2026-12-22', false).reason).toBe('snoozed');
    expect(decideCheckIn({ ...run, snooze: { until: '2026-12-22' } }, '2026-12-22', false).ask).toBe(true);
  });

  it('is due from the chosen time for a grace window', () => {
    expect(isDueAt('20:00', '20:00')).toBe(true);
    expect(isDueAt('21:59', '20:00')).toBe(true);
    expect(isDueAt('22:00', '20:00')).toBe(false);
    expect(isDueAt('19:59', '20:00')).toBe(false);
    expect(localTimeInTimezone('America/Chicago', new Date('2026-12-24T02:30:00Z'))).toBe('20:30');
  });
});

describe('start date on repeating periods', () => {
  const year = { unit: 'miles', period: 'year' as const, targetAmount: 1000, startDate: '2027-01-05' };
  const entries = [
    { localDate: '2027-01-02', amount: 10 },
    { localDate: '2027-01-05', amount: 4 },
    { localDate: '2027-01-06', amount: 6 },
  ];

  it('a year runs from the start date to the day before its anniversary, then repeats', () => {
    expect(periodFor(year, '2027-02-01')).toEqual({ start: '2027-01-05', end: '2028-01-04' });
    expect(periodFor(year, '2028-01-04')).toEqual({ start: '2027-01-05', end: '2028-01-04' });
    expect(periodFor(year, '2028-01-05')).toEqual({ start: '2028-01-05', end: '2029-01-04' });
    const p = quantityProgress(year, entries, '2027-01-06');
    expect(p.total).toBe(10);
    expect(p.daysTotal).toBe(365);
    expect(p.daysElapsed).toBe(2);
  });

  it('a month from Dec 24 ends Jan 23, then Jan 24 – Feb 23', () => {
    const month = { unit: 'pages', period: 'month' as const, targetAmount: 300, startDate: '2026-12-24' };
    expect(periodFor(month, '2026-12-24')).toEqual({ start: '2026-12-24', end: '2027-01-23' });
    expect(periodFor(month, '2027-01-23')).toEqual({ start: '2026-12-24', end: '2027-01-23' });
    expect(periodFor(month, '2027-01-24')).toEqual({ start: '2027-01-24', end: '2027-02-23' });
    expect(periodFor(month, '2027-06-30')).toEqual({ start: '2027-06-24', end: '2027-07-23' });
  });

  it('month-end start days clamp to shorter months', () => {
    const month = { unit: 'pages', period: 'month' as const, targetAmount: 300, startDate: '2027-01-31' };
    expect(periodFor(month, '2027-02-10')).toEqual({ start: '2027-01-31', end: '2027-02-27' });
    expect(periodFor(month, '2027-02-28')).toEqual({ start: '2027-02-28', end: '2027-03-30' });
    expect(periodFor(month, '2027-03-31')).toEqual({ start: '2027-03-31', end: '2027-04-29' });
    expect(addMonthsClamped('2028-02-29', 12)).toBe('2029-02-28');
  });

  it('weeks stay group weeks; the start date only starts the first one late', () => {
    const week = { unit: 'miles', period: 'week' as const, targetAmount: 20, startDate: '2026-12-24' }; // a Thursday
    expect(periodFor(week, '2026-12-20')).toEqual({ start: '2026-12-24', end: '2026-12-27' });
    expect(periodFor(week, '2026-12-26')).toEqual({ start: '2026-12-24', end: '2026-12-27' });
    expect(periodFor(week, '2026-12-28')).toEqual({ start: '2026-12-28', end: '2027-01-03' });
  });

  it('before the start date it is not started, pointing at the first period', () => {
    expect(periodFor(year, '2026-12-24')).toEqual({ start: '2027-01-05', end: '2028-01-04' });
    const p = quantityProgress(year, [{ localDate: '2026-12-24', amount: 3 }], '2026-12-24');
    expect(p.status).toBe('not_started');
    expect(p.total).toBe(0);
    expect(paceSentence(p)).toContain('starts 2027-01-05');
  });

  it('charts: group weeks, and months counted from the start date', () => {
    const counted = countedEntries(year, entries);
    expect(weeklySeries(counted, '2027-01-05', '2027-01-20').map((w) => [w.start, w.total])).toEqual([
      ['2027-01-04', 10],
      ['2027-01-11', 0],
      ['2027-01-18', 0],
    ]);
    expect(monthlySeries(counted, '2027-01-05', '2027-03-10', '2027-01-05').map((m) => [m.start, m.end, m.total])).toEqual([
      ['2027-01-05', '2027-02-04', 10],
      ['2027-02-05', '2027-03-04', 0],
      ['2027-03-05', '2027-04-04', 0],
    ]);
  });

  it('countedEntries drops amounts before the start', () => {
    expect(countedEntries(year, entries).map((e) => e.localDate)).toEqual(['2027-01-05', '2027-01-06']);
    expect(countedEntries({ ...year, startDate: undefined }, entries)).toHaveLength(3);
  });

  it('parses an optional start date on repeating periods', () => {
    expect(parseMeasure({ unit: 'miles', period: 'year', targetAmount: 1000, startDate: '2027-01-05' })).toEqual(year);
    expect(parseMeasure({ unit: 'miles', period: 'year', targetAmount: 1000, startDate: '' })).toEqual({
      unit: 'miles',
      period: 'year',
      targetAmount: 1000,
    });
    expect(() => parseMeasure({ unit: 'miles', period: 'year', targetAmount: 1000, startDate: 'Jan 5' })).toThrow();
  });
});

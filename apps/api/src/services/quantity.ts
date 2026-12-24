import { randomBytes } from 'node:crypto';
import {
  addDays,
  countedEntries,
  cumulativeSeries,
  monthlySeries,
  optionalString,
  paceSentence,
  periodFor,
  quantityProgress,
  requireAmount,
  requireLocalDate,
  stripHtml,
  sumEntries,
  todayInTimezone,
  weeklySeries,
  type Goal,
  type Group,
  type QuantityEntry,
  type QuantityProgress,
} from '@accountabilabuddy/shared';
import { badRequest, notFound } from '../errors.js';
import type { Store } from '../store/types.js';
import { requireActiveMembership } from './authz.js';
import { deleteCompletion, putCompletion } from './completions.js';

export function newEntryId(localDate: string): string {
  return `${localDate}_${randomBytes(6).toString('hex')}`;
}

async function measuredGoal(store: Store, groupId: string, userId: string, goalId: string): Promise<Goal> {
  const goal = await store.getGoal(groupId, userId, goalId);
  if (!goal || goal.userId !== userId) throw notFound('Goal not found');
  if (!goal.measure) throw badRequest('This goal does not track an amount');
  return goal;
}

/** Entries in the goal's current period plus whatever a chart needs (a year back for short periods). */
async function periodEntries(store: Store, group: Group, goal: Goal, asOf: string) {
  const range = periodFor(goal.measure!, asOf, group.weekStartsOn);
  return store.listQuantityEntries(group.groupId, goal.userId, goal.goalId, range.start, range.end);
}

export async function progressFor(store: Store, group: Group, goal: Goal, asOf: string): Promise<QuantityProgress | null> {
  if (!goal.measure) return null;
  const entries = await periodEntries(store, group, goal, asOf);
  return quantityProgress(goal.measure, entries, asOf, group.weekStartsOn);
}

export async function amountOn(store: Store, goal: Goal, date: string): Promise<number> {
  const rows = await store.listQuantityEntries(goal.groupId, goal.userId, goal.goalId, date, date);
  return sumEntries(rows);
}

/** Log an amount: also checks the day off (same rules — no future, no Away, goal active). */
export async function logEntry(
  store: Store,
  groupId: string,
  userId: string,
  goalId: string,
  body: Record<string, unknown>,
  source: 'web' | 'slack' = 'web',
) {
  const { group } = await requireActiveMembership(store, groupId, userId);
  const goal = await measuredGoal(store, groupId, userId, goalId);
  const localDate = requireLocalDate(body.localDate, 'localDate');
  const amount = requireAmount(body.amount);
  const note = optionalString(body.note, 'note', 120);
  const checkoff = await putCompletion(store, groupId, userId, localDate, goalId);
  const now = new Date().toISOString();
  const entry: QuantityEntry = {
    entryId: newEntryId(localDate),
    groupId,
    userId,
    goalId,
    localDate,
    amount,
    note: note ? stripHtml(note) : undefined,
    source,
    createdAt: now,
    updatedAt: now,
  };
  await store.putQuantityEntry(entry);
  const progress = await progressFor(store, group, goal, localDate);
  return { entry, progress, paceSentence: progress ? paceSentence(progress) : null, ...checkoff };
}

export async function updateEntry(
  store: Store,
  groupId: string,
  userId: string,
  goalId: string,
  entryId: string,
  body: Record<string, unknown>,
) {
  const { group } = await requireActiveMembership(store, groupId, userId);
  const goal = await measuredGoal(store, groupId, userId, goalId);
  const entry = await store.getQuantityEntry(groupId, userId, goalId, entryId);
  if (!entry) throw notFound('Entry not found');
  const next: QuantityEntry = { ...entry, updatedAt: new Date().toISOString() };
  if (body.amount !== undefined) next.amount = requireAmount(body.amount);
  if (body.note !== undefined) {
    const note = optionalString(body.note, 'note', 120);
    next.note = note ? stripHtml(note) : undefined;
  }
  await store.putQuantityEntry(next);
  const progress = await progressFor(store, group, goal, entry.localDate);
  return { entry: next, progress };
}

/** Delete one amount. The day's check-off stays (you still did it); uncheck the day to remove both. */
export async function deleteEntry(store: Store, groupId: string, userId: string, goalId: string, entryId: string) {
  const { group } = await requireActiveMembership(store, groupId, userId);
  const goal = await measuredGoal(store, groupId, userId, goalId);
  const entry = await store.getQuantityEntry(groupId, userId, goalId, entryId);
  if (!entry) throw notFound('Entry not found');
  await store.deleteQuantityEntry(groupId, userId, goalId, entryId);
  const progress = await progressFor(store, group, goal, entry.localDate);
  return { deleted: true, progress };
}

/** Uncheck a day and remove its amounts. */
export async function uncheckWithEntries(store: Store, groupId: string, userId: string, localDate: string, goalId: string) {
  const goal = await store.getGoal(groupId, userId, goalId);
  if (goal?.measure && goal.userId === userId) {
    const rows = await store.listQuantityEntries(groupId, userId, goalId, localDate, localDate);
    for (const r of rows) await store.deleteQuantityEntry(groupId, userId, goalId, r.entryId);
  }
  return deleteCompletion(store, groupId, userId, localDate, goalId);
}

/** Goal page: progress, pace, charts and entries. Visible to every active member of the group. */
export async function getGoalDetail(
  store: Store,
  groupId: string,
  viewerId: string,
  memberId: string,
  goalId: string,
  asOfParam?: string,
) {
  const { group } = await requireActiveMembership(store, groupId, viewerId);
  const membership = await store.getMembership(groupId, memberId);
  if (!membership) throw notFound('Member not found');
  const goal = await store.getGoal(groupId, memberId, goalId);
  if (!goal) throw notFound('Goal not found');
  const member = await store.getUser(memberId);
  const today = todayInTimezone(membership.timezone || member?.timezone || 'UTC');
  const asOf = asOfParam ? requireLocalDate(asOfParam, 'asOf') : today;

  const base = {
    groupId,
    userId: memberId,
    displayName: membership.status === 'active' ? member?.displayName ?? 'Member' : 'Former member',
    goal: { goalId: goal.goalId, name: goal.name, icon: goal.icon, targetDaysPerWeek: goal.targetDaysPerWeek, measure: goal.measure, archivedAt: goal.archivedAt },
    today,
    asOf,
    readOnly: memberId !== viewerId,
  };
  if (!goal.measure) return { ...base, progress: null };

  const measure = goal.measure;
  const range = periodFor(measure, asOf, group.weekStartsOn);
  const chartEnd = asOf < range.end ? asOf : range.end;
  // Weekly bars: the whole period for month/year/custom; the last 12 weeks for weekly goals (not before the
  // start date: amounts before it are kept but never counted or charted).
  let weeklyFrom = measure.period === 'week' ? addDays(range.start, -77) : range.start;
  if (measure.startDate && measure.period !== 'custom' && weeklyFrom < measure.startDate) weeklyFrom = measure.startDate;
  const from = weeklyFrom < range.start ? weeklyFrom : range.start;
  const entries = countedEntries(measure, await store.listQuantityEntries(groupId, memberId, goalId, from, range.end));
  const inPeriod = entries.filter((e) => e.localDate >= range.start && e.localDate <= range.end);
  // First period after a start date: show what was logged before it, marked as not counted.
  const uncounted =
    measure.startDate && measure.period !== 'custom' && range.start === measure.startDate
      ? await store.listQuantityEntries(groupId, memberId, goalId, '0000-01-01', addDays(measure.startDate, -1))
      : [];
  const progress = quantityProgress(goal.measure, inPeriod, asOf, group.weekStartsOn);
  return {
    ...base,
    progress,
    paceSentence: paceSentence(progress),
    weekly: weeklySeries(entries, weeklyFrom, chartEnd, group.weekStartsOn),
    monthly:
      measure.period === 'year' || measure.period === 'custom'
        ? monthlySeries(inPeriod, range.start, chartEnd, measure.period === 'year' ? measure.startDate : undefined)
        : [],
    cumulative: cumulativeSeries(measure, inPeriod, asOf, group.weekStartsOn),
    entries: [
      ...[...inPeriod].sort((a, b) => b.entryId.localeCompare(a.entryId)),
      ...[...uncounted].sort((a, b) => b.entryId.localeCompare(a.entryId)).map((e) => ({ ...e, counted: false })),
    ],
  };
}

/**
 * Everything the Slack agent can read or change, as plain operations on one member.
 *
 * The Python agent (agent/, AgentCore) calls these through the internal Lambda (agentHandler.ts). The member is
 * always resolved from the verified Slack sender → linked account, never chosen by the model. Every write goes
 * through the same services as the web app, so the rules (no future dates, Away, idempotent check-offs,
 * snapshots) live in one place.
 *
 * Goals are merged across groups by name (shared/checkins.goalKey): logging "Run" logs it in every group that
 * has a "Run" goal (owner decision 2026-12-24).
 */
import { createHash, randomInt } from 'node:crypto';
import {
  addDays,
  decideCheckIn,
  goalKey,
  isGoalActiveOnDate,
  paceSentence,
  countedEntries,
  periodFor,
  quantityProgress,
  requireAmount,
  requireLocalDate,
  requireLocalTime,
  todayInTimezone,
  weekStartDate,
  weeklySeries,
  type Goal,
  type Group,
  type Membership,
  type SlackLink,
  type User,
} from '@accountabilabuddy/shared';
import { AppError, badRequest, notFound } from '../errors.js';
import type { Store } from '../store/types.js';
import { markAway } from './away.js';
import { getMyDay, putCompletion } from './completions.js';
import { logEntry, uncheckWithEntries } from './quantity.js';

export const LINK_CODE_MINUTES = 10;
/** How far ahead plans and snoozes may reach. */
const PLAN_HORIZON_DAYS = 13;
const SNOOZE_HORIZON_DAYS = 90;

interface Member {
  user: User;
  timezone: string;
  today: string;
  groups: Array<{ group: Group; membership: Membership; goals: Goal[] }>;
}

async function member(store: Store, userId: string): Promise<Member> {
  const user = await store.getUser(userId);
  if (!user || user.accountStatus !== 'active') throw notFound('Account not found');
  const timezone = user.timezone || 'UTC';
  const groups = [];
  for (const membership of await store.listMembershipsByUser(userId)) {
    if (membership.status !== 'active') continue;
    const group = await store.getGroup(membership.groupId);
    if (!group || group.status !== 'active') continue;
    groups.push({ group, membership, goals: await store.listGoals(group.groupId, userId) });
  }
  return { user, timezone, today: todayInTimezone(timezone), groups };
}

interface ClusterMember {
  group: Group;
  goal: Goal;
}

/** Active goals on `date`, merged by name across groups. */
function clusters(m: Member, date: string): Map<string, ClusterMember[]> {
  const out = new Map<string, ClusterMember[]>();
  for (const { group, goals } of m.groups) {
    for (const goal of goals) {
      if (!isGoalActiveOnDate(goal, date)) continue;
      const key = goalKey(goal.name);
      out.set(key, [...(out.get(key) ?? []), { group, goal }]);
    }
  }
  return out;
}

function cluster(m: Member, key: string, date: string): ClusterMember[] {
  const found = clusters(m, date).get(goalKey(key));
  if (!found) {
    const known = [...clusters(m, date).values()].map((c) => c[0]!.goal.name);
    throw new AppError(404, 'unknown_goal', `No active goal "${key}" on ${date}. Goals: ${known.join(', ') || 'none'}`);
  }
  return found;
}

function requireDate(m: Member, value: unknown): string {
  if (value === undefined || value === null || value === '') return m.today;
  return requireLocalDate(value, 'date');
}

// ── Reads ────────────────────────────────────────────────────────────────

export interface GoalStatus {
  key: string;
  name: string;
  groups: string[];
  doneToday: boolean;
  completedDaysThisWeek: number;
  targetDaysThisWeek: number;
  completedDates: string[];
  measure?: { unit: string; period: string; targetAmount: number };
  amountToday?: number;
  pace?: string;
  plannedDates?: string[];
  snoozedUntil?: string;
  decision: ReturnType<typeof decideCheckIn>;
}

/** Status of every goal on `date`, merged across groups, with the check-in decision. */
export async function overview(store: Store, userId: string, dateParam?: unknown) {
  const m = await member(store, userId);
  const date = requireDate(m, dateParam);
  const snoozes = await store.listGoalSnoozes(userId);
  const byKey = new Map<string, GoalStatus>();
  let away = false;
  const awayDates = new Set<string>();

  for (const { group } of m.groups) {
    const day = await getMyDay(store, group.groupId, userId, date);
    away = away || day.away;
    day.awayDates.forEach((d) => awayDates.add(d));
    const weekStart = weekStartDate(date, group.weekStartsOn);
    const completions = await store.listCompletionsForWeek(group.groupId, userId, weekStart);
    const plans = await store.listGoalPlans(userId, weekStart);
    for (const g of day.goals) {
      const key = goalKey(g.name);
      const plan = plans.find((p) => p.groupId === group.groupId && p.goalId === g.goalId);
      const snooze = snoozes.find((s) => s.groupId === group.groupId && s.goalId === g.goalId && s.until > date);
      const dates = completions.filter((c) => c.goalId === g.goalId).map((c) => c.localDate);
      const prev = byKey.get(key);
      const next: GoalStatus = {
        key,
        name: prev?.name ?? g.name,
        groups: [...(prev?.groups ?? []), group.name],
        doneToday: Boolean(prev?.doneToday) || g.checked,
        completedDaysThisWeek: Math.max(prev?.completedDaysThisWeek ?? 0, g.completedDaysThisWeek),
        targetDaysThisWeek: Math.max(prev?.targetDaysThisWeek ?? 0, g.targetDaysPerWeek),
        completedDates: [...new Set([...(prev?.completedDates ?? []), ...dates])].sort(),
        measure: prev?.measure ?? (g.measure ? { unit: g.measure.unit, period: g.measure.period, targetAmount: g.measure.targetAmount } : undefined),
        amountToday: prev?.amountToday ?? g.amountToday,
        pace: prev?.pace ?? g.paceSentence ?? undefined,
        plannedDates: prev?.plannedDates ?? plan?.plannedDates,
        snoozedUntil: prev?.snoozedUntil ?? snooze?.until,
        decision: undefined as never,
      };
      byKey.set(key, next);
    }
  }
  const goals = [...byKey.values()].map((g) => ({
    ...g,
    decision: decideCheckIn(
      {
        ...g,
        plan: g.plannedDates ? { plannedDates: g.plannedDates } : undefined,
        snooze: g.snoozedUntil ? { until: g.snoozedUntil } : undefined,
      },
      date,
      away,
    ),
  }));
  return {
    displayName: m.user.displayName,
    timezone: m.timezone,
    today: m.today,
    date,
    weekday: new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' }),
    away,
    awayDates: [...awayDates].sort(),
    groups: m.groups.map((g) => g.group.name),
    goals,
  };
}

/** Pace and recent weeks for one goal (first group that tracks an amount). */
export async function progress(store: Store, userId: string, key: string, dateParam?: unknown) {
  const m = await member(store, userId);
  const date = requireDate(m, dateParam);
  const members = cluster(m, key, date);
  const measured = members.find((c) => c.goal.measure);
  if (!measured) return { key: goalKey(key), measured: false, name: members[0]!.goal.name };
  const { group, goal } = measured;
  const range = periodFor(goal.measure!, date, group.weekStartsOn);
  const from = addDays(weekStartDate(date, group.weekStartsOn), -49);
  const entries = countedEntries(
    goal.measure!,
    await store.listQuantityEntries(group.groupId, userId, goal.goalId, from < range.start ? from : range.start, range.end),
  );
  const p = quantityProgress(goal.measure!, entries.filter((e) => e.localDate >= range.start), date, group.weekStartsOn);
  return {
    key: goalKey(key),
    measured: true,
    name: goal.name,
    group: group.name,
    progress: p,
    pace: paceSentence(p),
    lastWeeks: weeklySeries(entries, from, date, group.weekStartsOn).map((w) => ({ weekOf: w.start, total: w.total })),
    recentEntries: entries.slice(-10).map((e) => ({ date: e.localDate, amount: e.amount })),
  };
}

// ── Writes ───────────────────────────────────────────────────────────────

/**
 * Check a goal off on `date` in every group that has it. A goal that tracks an amount needs one unless the
 * member said they don't know it (`noAmount`): then nothing is written and `needsAmount` comes back, so the
 * agent asks — the model never decides that an amount is optional.
 */
export async function logGoal(
  store: Store,
  userId: string,
  args: { goal: string; date?: string; amount?: number; noAmount?: boolean },
) {
  const m = await member(store, userId);
  const date = requireDate(m, args.date);
  if (date > m.today) throw badRequest(`${date} is in the future; plans go through set_plan`);
  const members = cluster(m, args.goal, date);
  const measured = members.find((c) => c.goal.measure);
  const hasAmount = args.amount !== undefined && args.amount !== null;
  if (measured && !hasAmount && !args.noAmount) {
    return { logged: false, needsAmount: true, unit: measured.goal.measure!.unit, goal: measured.goal.name, date };
  }
  const amount = hasAmount ? requireAmount(args.amount) : undefined;
  const results = [];
  for (const { group, goal } of members) {
    if (goal.measure && amount !== undefined) {
      const r = await logEntry(store, group.groupId, userId, goal.goalId, { localDate: date, amount }, 'slack');
      results.push({ group: group.name, amount, pace: r.paceSentence, weekPoints: r.week.pointsEarned, weekTarget: r.week.weeklyPointTarget });
    } else {
      const r = await putCompletion(store, group.groupId, userId, date, goal.goalId);
      results.push({ group: group.name, alreadyChecked: !r.completion.created, weekPoints: r.week.pointsEarned, weekTarget: r.week.weeklyPointTarget });
    }
  }
  return { logged: true, goal: members[0]!.goal.name, date, results };
}

/** Uncheck a day in every group (and remove that day's amounts). */
export async function unlogGoal(store: Store, userId: string, args: { goal: string; date?: string }) {
  const m = await member(store, userId);
  const date = requireDate(m, args.date);
  const members = cluster(m, args.goal, date);
  for (const { group, goal } of members) await uncheckWithEntries(store, group.groupId, userId, date, goal.goalId);
  return { unlogged: true, goal: members[0]!.goal.name, date, groups: members.map((c) => c.group.name) };
}

/**
 * "I'll run Wednesday and Friday": the check-in asks about this goal only on those days for the weeks they fall
 * in (replacing any plan for those weeks). Dates must be today … today+13.
 */
export async function setPlan(store: Store, userId: string, args: { goal: string; dates: string[]; note?: string }) {
  const m = await member(store, userId);
  if (!Array.isArray(args.dates) || args.dates.length === 0) {
    throw badRequest('dates must list at least one day (use snooze for "not this week")');
  }
  const dates = [...new Set(args.dates.map((d) => requireLocalDate(d, 'dates')))].sort();
  const last = addDays(m.today, PLAN_HORIZON_DAYS);
  for (const d of dates) {
    if (d < m.today) throw badRequest(`${d} has passed; plans are for today or later`);
    if (d > last) throw badRequest(`${d} is too far ahead (plans reach ${last})`);
  }
  const members = cluster(m, args.goal, m.today);
  const now = new Date().toISOString();
  const weeks = new Set<string>();
  for (const { group, goal } of members) {
    const byWeek = new Map<string, string[]>();
    for (const d of dates) {
      const w = weekStartDate(d, group.weekStartsOn);
      byWeek.set(w, [...(byWeek.get(w) ?? []), d]);
    }
    for (const [weekStart, planned] of byWeek) {
      weeks.add(weekStart);
      // Keep days already done this week in the plan so "done Monday, next Thursday" reads right.
      await store.putGoalPlan({
        userId,
        groupId: group.groupId,
        goalId: goal.goalId,
        weekStartDate: weekStart,
        plannedDates: planned,
        note: args.note?.slice(0, 200),
        source: 'slack',
        updatedAt: now,
      });
    }
  }
  return { planned: true, goal: members[0]!.goal.name, dates, weeks: [...weeks].sort(), groups: members.map((c) => c.group.name) };
}

export async function clearPlan(store: Store, userId: string, args: { goal: string; weekOf?: string }) {
  const m = await member(store, userId);
  const date = requireDate(m, args.weekOf);
  const members = cluster(m, args.goal, m.today);
  for (const { group, goal } of members) {
    await store.deleteGoalPlan(userId, weekStartDate(date, group.weekStartsOn), group.groupId, goal.goalId);
  }
  return { cleared: true, goal: members[0]!.goal.name };
}

/** "Don't ask me about X until Monday": no check-in question before `until` (exclusive). */
export async function snooze(store: Store, userId: string, args: { goal: string; until: string; note?: string }) {
  const m = await member(store, userId);
  const until = requireLocalDate(args.until, 'until');
  if (until <= m.today) throw badRequest('until must be after today');
  if (until > addDays(m.today, SNOOZE_HORIZON_DAYS)) throw badRequest(`until is too far ahead (max ${SNOOZE_HORIZON_DAYS} days)`);
  const members = cluster(m, args.goal, m.today);
  const now = new Date().toISOString();
  for (const { group, goal } of members) {
    await store.putGoalSnooze({ userId, groupId: group.groupId, goalId: goal.goalId, until, note: args.note?.slice(0, 200), updatedAt: now });
  }
  return { snoozed: true, goal: members[0]!.goal.name, until };
}

export async function unsnooze(store: Store, userId: string, args: { goal: string }) {
  const m = await member(store, userId);
  const members = cluster(m, args.goal, m.today);
  for (const { group, goal } of members) await store.deleteGoalSnooze(userId, group.groupId, goal.goalId);
  return { unsnoozed: true, goal: members[0]!.goal.name };
}

/** Away days. Only reached from the Confirm button — it clears that day's check-offs and amounts. */
export async function setAway(store: Store, userId: string, args: { dates: string[] }) {
  const done = [];
  for (const d of args.dates ?? []) done.push((await markAway(store, userId, requireLocalDate(d, 'dates'))).localDate ?? d);
  return { away: true, dates: done };
}

// ── Check-in and recap text (rendered here so Slack and tests see the same words) ──

export async function checkIn(store: Store, userId: string, dateParam?: unknown) {
  const o = await overview(store, userId, dateParam);
  const ask = o.goals.filter((g) => g.decision.ask);
  const missed = o.goals.filter((g) => g.decision.missedPlannedDate && !g.completedDates.includes(g.decision.missedPlannedDate));
  if (o.away || (!ask.length && !missed.length)) return { due: false, date: o.date, text: '', items: [], missed: [] };
  const lines = [`*${o.weekday} check-in*`];
  for (const g of ask) {
    const week = `${g.completedDaysThisWeek}/${g.targetDaysThisWeek} this week`;
    const why = g.decision.reason === 'planned_today' ? ' · you planned today' : '';
    lines.push(`• *${g.name}* — ${week}${why}${g.pace ? `\n    ${g.pace}` : ''}`);
  }
  for (const g of missed) lines.push(`• You planned *${g.name}* yesterday — did it happen?`);
  lines.push('_Reply in this thread — e.g. “ran 4.2”, “not today, I’ll go Friday”, “skip stretching this week”._');
  return {
    due: true,
    date: o.date,
    text: lines.join('\n'),
    items: ask.map((g) => ({ key: g.key, name: g.name, unit: g.measure?.unit ?? null })),
    missed: missed.map((g) => ({ key: g.key, name: g.name, date: g.decision.missedPlannedDate!, unit: g.measure?.unit ?? null })),
  };
}

/** Monday recap of the week that just ended, per group. */
export async function recap(store: Store, userId: string, dateParam?: unknown) {
  const m = await member(store, userId);
  const date = requireDate(m, dateParam);
  const lines: string[] = [];
  for (const { group } of m.groups) {
    const weekStart = addDays(weekStartDate(date, group.weekStartsOn), -7);
    const { getMemberWeekDetail } = await import('./completions.js');
    const w = await getMemberWeekDetail(store, group.groupId, userId, userId, weekStart);
    lines.push(`*${group.name}* · week of ${weekStart}: *${w.pointsEarned} / ${w.weeklyPointTarget}* points${w.awayDates.length ? ` (${w.awayDates.length} Away)` : ''}`);
    for (const g of w.goals) {
      const goal = (await store.getGoal(group.groupId, userId, g.goalId))!;
      if (!isGoalActiveOnDate(goal, weekStart) && !g.completedDays) continue;
      let line = `• ${g.name}: ${g.completedDays}/${g.targetDays} days`;
      if (goal.measure) {
        const rows = countedEntries(
          goal.measure,
          await store.listQuantityEntries(group.groupId, userId, goal.goalId, weekStart, addDays(weekStart, 6)),
        );
        const total = Math.round(rows.reduce((a, r) => a + r.amount, 0) * 10) / 10;
        const range = periodFor(goal.measure, addDays(weekStart, 6), group.weekStartsOn);
        const inPeriod = await store.listQuantityEntries(group.groupId, userId, goal.goalId, range.start, range.end);
        const p = quantityProgress(goal.measure, inPeriod, addDays(weekStart, 6), group.weekStartsOn);
        line += ` · ${total} ${goal.measure.unit}\n    ${paceSentence(p)}`;
      }
      lines.push(line);
    }
  }
  if (!lines.length) return { due: false, text: '' };
  return { due: true, text: ['*Weekly recap*', ...lines].join('\n') };
}

// ── Slack linking ────────────────────────────────────────────────────────

export function hashCode(code: string): string {
  return createHash('sha256').update(`abb-slack-link:${code}`).digest('hex');
}

export async function createLinkCode(store: Store, userId: string, now = new Date()) {
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const expires = new Date(now.getTime() + LINK_CODE_MINUTES * 60_000);
  await store.putSlackLinkCode({ codeHash: hashCode(code), userId, expiresAt: expires.toISOString(), ttl: Math.floor(expires.getTime() / 1000) + 3600 });
  return { code, expiresAt: expires.toISOString(), command: `/buddy link ${code}` };
}

/** `/buddy link 123456` from a verified Slack user in the allowed workspace. */
export async function linkSlack(store: Store, args: { code: string; teamId: string; slackUserId: string }, now = new Date()) {
  const code = String(args.code ?? '').trim();
  if (!/^\d{6}$/.test(code)) throw badRequest('That code should be 6 digits');
  const row = await store.takeSlackLinkCode(hashCode(code));
  if (!row || row.expiresAt < now.toISOString()) throw badRequest('That code expired or was already used — make a new one in Settings');
  const existing = await store.getSlackLinkBySlackUser(args.teamId, args.slackUserId);
  if (existing && existing.userId !== row.userId) {
    throw badRequest('This Slack account is already linked to another Accountabilabuddy account — disconnect it there first');
  }
  const previous = await store.getSlackLink(row.userId);
  if (previous && previous.slackUserId !== args.slackUserId) await store.deleteSlackLink(previous);
  const stamp = now.toISOString();
  const link: SlackLink = {
    userId: row.userId,
    teamId: args.teamId,
    slackUserId: args.slackUserId,
    channelId: previous?.slackUserId === args.slackUserId ? previous.channelId : undefined,
    checkInEnabled: previous?.checkInEnabled ?? true,
    checkInLocalTime: previous?.checkInLocalTime ?? '20:00',
    weeklyRecapEnabled: previous?.weeklyRecapEnabled ?? true,
    paused: false,
    linkedAt: previous?.linkedAt ?? stamp,
    updatedAt: stamp,
  };
  await store.putSlackLink(link);
  const user = await store.getUser(row.userId);
  return { link, displayName: user?.displayName ?? 'there' };
}

/** Who is this Slack user? null when not linked (or the account is gone). */
export async function resolveSlackUser(store: Store, args: { teamId: string; slackUserId: string }) {
  const link = await store.getSlackLinkBySlackUser(args.teamId, args.slackUserId);
  if (!link) return { linked: false as const };
  const user = await store.getUser(link.userId);
  if (!user || user.accountStatus !== 'active') return { linked: false as const };
  return { linked: true as const, userId: link.userId, displayName: user.displayName, timezone: user.timezone, link };
}

export async function setChannel(store: Store, userId: string, args: { channelId: string }) {
  const link = await store.getSlackLink(userId);
  if (!link) throw notFound('Not linked');
  if (!/^[CG][A-Z0-9]{6,}$/.test(args.channelId ?? '')) throw badRequest('Invalid channel id');
  const next = { ...link, channelId: args.channelId, updatedAt: new Date().toISOString() };
  await store.putSlackLink(next);
  return { link: next };
}

export async function updateSlackPrefs(store: Store, userId: string, body: Record<string, unknown>) {
  const link = await store.getSlackLink(userId);
  if (!link) throw notFound('Slack is not connected');
  const next: SlackLink = { ...link, updatedAt: new Date().toISOString() };
  for (const k of ['checkInEnabled', 'weeklyRecapEnabled', 'paused'] as const) {
    if (body[k] !== undefined) {
      if (typeof body[k] !== 'boolean') throw badRequest(`${k} must be true or false`);
      next[k] = body[k] as boolean;
    }
  }
  if (body.checkInLocalTime !== undefined) next.checkInLocalTime = requireLocalTime(body.checkInLocalTime, 'checkInLocalTime');
  await store.putSlackLink(next);
  return { link: next };
}

export async function unlinkSlack(store: Store, userId: string) {
  const link = await store.getSlackLink(userId);
  if (link) await store.deleteSlackLink(link);
  return { unlinked: Boolean(link), channelId: link?.channelId };
}

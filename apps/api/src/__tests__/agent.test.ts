import { addDays, todayInTimezone, weekStartDate } from '@accountabilabuddy/shared';
import { dispatch } from '../agentHandler.js';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { dueSlackJobs } from '../scheduler.js';
import { processDailyReminders } from '../services/notifications.js';
import { MemoryStore } from '../store/memory.js';

const TZ = 'America/Chicago';
const USER = 'user_a';

describe('agent operations', () => {
  const store = new MemoryStore();
  const config = loadConfig({ AUTH_MODE: 'dev', SLACK_ENABLED: 'true' });
  const app = createApp(store, config);
  const headers = { Authorization: `Bearer dev:${USER}|a@example.com|Ada`, 'Content-Type': 'application/json' };
  const http = async (path: string, method = 'GET', body?: unknown) => {
    const res = await app.request(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  const op = async (name: string, args: Record<string, unknown> = {}, userId: string | undefined = USER) =>
    (await dispatch(store, { op: name, userId, args })) as { ok: boolean; result?: any; error?: any };
  const today = () => todayInTimezone(TZ);
  let groups: string[] = [];

  beforeEach(async () => {
    await store.reset();
    await http('/v1/me');
    await http('/v1/me', 'PATCH', { timezone: TZ });
    groups = [];
    for (const name of ['Runners', 'Family']) {
      const g = (await http('/v1/groups', 'POST', { name })).body.group.groupId as string;
      groups.push(g);
      await http(`/v1/groups/${g}/goals`, 'POST', {
        name: name === 'Runners' ? 'Run' : 'run ',
        targetDaysPerWeek: 3,
        activeFrom: addDays(today(), -30),
        ...(name === 'Runners' ? { measure: { unit: 'miles', period: 'year', targetAmount: 1000 } } : {}),
      });
    }
    await http(`/v1/groups/${groups[0]}/goals`, 'POST', { name: 'Stretch', targetDaysPerWeek: 7, activeFrom: addDays(today(), -30) });
    await http(`/v1/groups/${groups[0]}/goals`, 'POST', { name: 'Lift', targetDaysPerWeek: 2, activeFrom: addDays(today(), -30) });
  });

  it('merges same-named goals across groups and asks about them', async () => {
    const o = (await op('overview')).result;
    const run = o.goals.find((g: any) => g.key === 'run');
    expect(run.groups).toEqual(['Runners', 'Family']);
    expect(run.measure.unit).toBe('miles');
    expect(run.decision.ask).toBe(true);
  });

  it('needs an amount for a measured goal, then logs it in every group', async () => {
    const first = await op('log_goal', { goal: 'Run' });
    expect(first.result).toMatchObject({ logged: false, needsAmount: true, unit: 'miles' });
    const second = await op('log_goal', { goal: 'RUN', amount: 4.2 });
    expect(second.result.logged).toBe(true);
    expect(second.result.results).toHaveLength(2);
    expect(second.result.results[0].pace).toContain('4.2');
    const o = (await op('overview')).result;
    expect(o.goals.find((g: any) => g.key === 'run')).toMatchObject({ doneToday: true, amountToday: 4.2 });
    for (const g of groups) {
      const day = (await http(`/v1/groups/${g}/days/${today()}/me`)).body;
      expect(day.goals.find((x: any) => x.name.trim().toLowerCase() === 'run').checked).toBe(true);
    }
    // "I don't know how far" → checked without an amount.
    expect((await op('log_goal', { goal: 'Run', date: addDays(today(), -1), noAmount: true })).result.logged).toBe(true);
    // Unlog removes it everywhere.
    await op('unlog_goal', { goal: 'run' });
    expect((await op('overview')).result.goals.find((g: any) => g.key === 'run').doneToday).toBe(false);
  });

  it('refuses future logs, past plans and unknown goals with a readable error', async () => {
    expect((await op('log_goal', { goal: 'Run', date: addDays(today(), 1), amount: 1 })).error.message).toContain('future');
    expect((await op('set_plan', { goal: 'Run', dates: [addDays(today(), -1)] })).error.message).toContain('passed');
    expect((await op('set_plan', { goal: 'Run', dates: [addDays(today(), 30)] })).error.message).toContain('too far');
    const unknown = await op('log_goal', { goal: 'Swim' });
    expect(unknown.error.code).toBe('unknown_goal');
    expect(unknown.error.message).toContain('Stretch');
    expect((await op('overview', {}, '')).error.code).toBe('no_user');
  });

  it('plans ("Lift tomorrow") change what the check-in asks; snoozes silence a goal', async () => {
    const tomorrow = addDays(today(), 1);
    const plan = await op('set_plan', { goal: 'lift', dates: [tomorrow] });
    expect(plan.result.planned).toBe(true);
    const onPlanned = (await op('overview', { date: tomorrow })).result.goals.find((g: any) => g.key === 'lift');
    expect(onPlanned.decision).toMatchObject({ ask: true, reason: 'planned_today' });
    const now = (await op('overview')).result.goals.find((g: any) => g.key === 'lift');
    const sameWeek = weekStartDate(today()) === weekStartDate(tomorrow);
    expect(now.decision.reason).toBe(sameWeek ? 'not_planned_today' : 'below_target');

    await op('snooze', { goal: 'stretch', until: addDays(today(), 3) });
    const check = (await op('checkin')).result;
    expect(check.items.map((i: any) => i.key)).not.toContain('stretch');
    expect(check.items.find((i: any) => i.key === 'run')).toMatchObject({ unit: 'miles' });
    expect(check.text).toContain('check-in');
    await op('unsnooze', { goal: 'stretch' });
    expect((await op('checkin')).result.items.map((i: any) => i.key)).toContain('stretch');
  });

  it('links Slack with a one-time code and schedules one check-in per day', async () => {
    const code = (await http('/v1/me/slack/link-code', 'POST')).body;
    expect(code.command).toMatch(/^\/buddy link \d{6}$/);
    const linked = await op('link_slack', { code: code.code, teamId: 'T1', slackUserId: 'U1' }, undefined);
    expect(linked.result.link.userId).toBe(USER);
    expect((await op('link_slack', { code: code.code, teamId: 'T1', slackUserId: 'U1' }, undefined)).error.message).toContain('expired');
    const who = (await op('resolve_slack_user', { teamId: 'T1', slackUserId: 'U1' }, undefined)).result;
    expect(who).toMatchObject({ linked: true, userId: USER });
    expect((await op('resolve_slack_user', { teamId: 'T1', slackUserId: 'U2' }, undefined)).result.linked).toBe(false);

    // No channel yet → nothing scheduled.
    const at8pm = new Date(`${today()}T20:05:00-06:00`);
    expect(await dueSlackJobs(store, at8pm)).toHaveLength(0);
    await op('set_channel', { channelId: 'C0123ABCD' });
    const jobs = await dueSlackJobs(store, at8pm);
    expect(jobs).toEqual([expect.objectContaining({ kind: 'checkin', channelId: 'C0123ABCD', date: today() })]);
    expect(await dueSlackJobs(store, new Date(at8pm.getTime() + 15 * 60_000))).toHaveLength(0);

    await http('/v1/me/slack', 'PATCH', { paused: true });
    expect((await http('/v1/me/slack')).body).toMatchObject({ enabled: true, linked: true, link: { paused: true } });
    await http('/v1/me/slack', 'DELETE');
    expect((await op('resolve_slack_user', { teamId: 'T1', slackUserId: 'U1' }, undefined)).result.linked).toBe(false);
  });

  it('weekly recap reports last week with amounts and pace', async () => {
    const lastWeek = addDays(weekStartDate(today()), -7);
    await op('log_goal', { goal: 'Run', date: addDays(lastWeek, 1), amount: 5 });
    const r = (await op('recap')).result;
    expect(r.due).toBe(true);
    expect(r.text).toContain('Runners');
    expect(r.text).toMatch(/5 miles/);
  });
});

describe('email reminders run on the member’s local time', () => {
  it('sends once inside the window and not outside it', async () => {
    const store = new MemoryStore();
    const app = createApp(store, loadConfig({ AUTH_MODE: 'dev' }));
    const headers = { Authorization: 'Bearer dev:user_r|r@example.com|Rae', 'Content-Type': 'application/json' };
    const g = ((await (await app.request('/v1/groups', { method: 'POST', headers, body: JSON.stringify({ name: 'G' }) })).json()) as any).group.groupId;
    await app.request(`/v1/groups/${g}/membership/me`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ dailyReminderEnabled: true, dailyReminderLocalTime: '20:00', timezone: 'America/Chicago' }),
    });
    const m = (await store.listAllActiveMemberships())[0]!;
    await store.putMembership({ ...m, timezone: 'America/Chicago', dailyReminderEnabled: true, dailyReminderLocalTime: '20:00' });
    const config = loadConfig({ AUTH_MODE: 'dev' });
    expect((await processDailyReminders(store, config, new Date('2027-01-04T19:00:00-06:00'))).sent).toBe(0);
    expect((await processDailyReminders(store, config, new Date('2027-01-04T20:10:00-06:00'))).sent).toBe(1);
    expect((await processDailyReminders(store, config, new Date('2027-01-04T20:25:00-06:00'))).sent).toBe(0);
  });
});

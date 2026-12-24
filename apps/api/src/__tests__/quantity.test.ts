import { loadConfig } from '../config.js';
import { createApp } from '../app.js';
import { MemoryStore } from '../store/memory.js';

function auth(userId = 'user_a', name = 'Ada') {
  return { Authorization: `Bearer dev:${userId}|${userId}@example.com|${name}`, 'Content-Type': 'application/json' };
}

describe('quantity goals', () => {
  const store = new MemoryStore();
  const app = createApp(store, loadConfig({ AUTH_MODE: 'dev', APP_ORIGIN: 'http://localhost:5173' }));
  const call = async (path: string, method = 'GET', body?: unknown, user = 'user_a') => {
    const res = await app.request(path, { method, headers: auth(user), body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };

  beforeEach(() => store.reset());

  async function setup() {
    const group = (await call('/v1/groups', 'POST', { name: 'Runners' })).body.group;
    const goal = (
      await call(`/v1/groups/${group.groupId}/goals`, 'POST', {
        name: 'Run',
        targetDaysPerWeek: 3,
        activeFrom: '2026-01-01',
        measure: { unit: 'miles', period: 'year', targetAmount: 1000 },
      })
    ).body.goal;
    return { groupId: group.groupId as string, goalId: goal.goalId as string };
  }

  it('logs amounts, checks the day off, and reports pace', async () => {
    const { groupId, goalId } = await setup();
    const first = await call(`/v1/groups/${groupId}/goals/${goalId}/entries`, 'POST', { localDate: '2026-03-02', amount: 4.25 });
    expect(first.status).toBe(201);
    expect(first.body.completion.created).toBe(true);
    const second = await call(`/v1/groups/${groupId}/goals/${goalId}/entries`, 'POST', { localDate: '2026-03-02', amount: 2 });
    expect(second.body.completion.created).toBe(false); // still one point that day
    expect(second.body.week.pointsEarned).toBe(1);
    expect(second.body.progress.total).toBe(6.25);

    const day = await call(`/v1/groups/${groupId}/days/2026-03-02/me`);
    const run = day.body.goals[0];
    expect(run.checked).toBe(true);
    expect(run.amountToday).toBe(6.25);
    expect(run.progress.status).toBe('behind');

    const detail = await call(`/v1/groups/${groupId}/members/user_a/goals/${goalId}?asOf=2026-03-08`);
    expect(detail.body.progress.total).toBe(6.25);
    expect(detail.body.weekly.length).toBeGreaterThan(9);
    expect(detail.body.monthly.map((m: { total: number }) => m.total)).toEqual([0, 0, 6.25]);
    expect(detail.body.cumulative.at(-1).date).toBe('2026-03-08');
    expect(detail.body.entries).toHaveLength(2);

    const week = await call(`/v1/groups/${groupId}/weeks/2026-03-02`);
    expect(week.body.members[0].goalProgress[0]).toMatchObject({ unit: 'miles', weekAmount: 6.25 });
  });

  it('a start date keeps earlier amounts but leaves them out of totals and charts', async () => {
    const { groupId, goalId } = await setup();
    const patched = await call(`/v1/groups/${groupId}/goals/${goalId}`, 'PATCH', {
      measure: { unit: 'miles', period: 'year', targetAmount: 1000, startDate: '2026-03-04' },
    });
    expect(patched.status).toBe(200);
    expect(patched.body.goal.measure.startDate).toBe('2026-03-04');
    await call(`/v1/groups/${groupId}/goals/${goalId}/entries`, 'POST', { localDate: '2026-03-02', amount: 5 });
    await call(`/v1/groups/${groupId}/goals/${goalId}/entries`, 'POST', { localDate: '2026-03-05', amount: 3 });

    const detail = await call(`/v1/groups/${groupId}/members/user_a/goals/${goalId}?asOf=2026-03-08`);
    expect(detail.body.progress).toMatchObject({ total: 3, periodStart: '2026-03-04', periodEnd: '2027-03-03' });
    expect(detail.body.weekly.map((w: { total: number }) => w.total)).toEqual([3]);
    expect(detail.body.monthly.map((m: { total: number }) => m.total)).toEqual([3]);
    expect(detail.body.cumulative[0].date).toBe('2026-03-04');
    expect(detail.body.entries.map((e: { amount: number; counted?: boolean }) => [e.amount, e.counted ?? true])).toEqual([
      [3, true],
      [5, false],
    ]);

    const day = await call(`/v1/groups/${groupId}/days/2026-03-02/me`);
    expect(day.body.goals[0].checked).toBe(true); // the day still counts for points
    const week = await call(`/v1/groups/${groupId}/weeks/2026-03-02`);
    expect(week.body.members[0].goalProgress[0].weekAmount).toBe(3);
  });

  it('edits and deletes entries; unchecking the day removes its amounts', async () => {
    const { groupId, goalId } = await setup();
    const { entry } = (await call(`/v1/groups/${groupId}/goals/${goalId}/entries`, 'POST', { localDate: '2026-03-02', amount: 3 })).body;
    const edited = await call(`/v1/groups/${groupId}/goals/${goalId}/entries/${entry.entryId}`, 'PATCH', { amount: 5 });
    expect(edited.body.progress.total).toBe(5);
    await call(`/v1/groups/${groupId}/goals/${goalId}/entries`, 'POST', { localDate: '2026-03-03', amount: 1 });
    const del = await call(`/v1/groups/${groupId}/goals/${goalId}/entries/${entry.entryId}`, 'DELETE');
    expect(del.body.progress.total).toBe(1);
    expect((await call(`/v1/groups/${groupId}/days/2026-03-02/me`)).body.goals[0].checked).toBe(true);

    await call(`/v1/groups/${groupId}/completions/2026-03-03/${goalId}`, 'DELETE');
    const after = await call(`/v1/groups/${groupId}/members/user_a/goals/${goalId}?asOf=2026-03-08`);
    expect(after.body.progress.total).toBe(0);
  });

  it('rejects bad amounts, future dates and goals without a measure; others in the group can read', async () => {
    const { groupId, goalId } = await setup();
    expect((await call(`/v1/groups/${groupId}/goals/${goalId}/entries`, 'POST', { localDate: '2026-03-02', amount: -1 })).status).toBe(400);
    expect((await call(`/v1/groups/${groupId}/goals/${goalId}/entries`, 'POST', { localDate: '2099-01-01', amount: 1 })).status).toBe(400);
    const plain = (await call(`/v1/groups/${groupId}/goals`, 'POST', { name: 'Stretch', activeFrom: '2026-01-01' })).body.goal;
    expect((await call(`/v1/groups/${groupId}/goals/${plain.goalId}/entries`, 'POST', { localDate: '2026-03-02', amount: 1 })).status).toBe(400);

    // Another member joins and can see the goal page read-only; an outsider can't.
    const invite = (await call(`/v1/groups/${groupId}/invitations`, 'POST', {})).body;
    await call(`/v1/invitations/${invite.token}/accept`, 'POST', {}, 'user_b');
    const seen = await call(`/v1/groups/${groupId}/members/user_a/goals/${goalId}`, 'GET', undefined, 'user_b');
    expect(seen.status).toBe(200);
    expect(seen.body.readOnly).toBe(true);
    expect((await call(`/v1/groups/${groupId}/members/user_a/goals/${goalId}`, 'GET', undefined, 'user_c')).status).toBe(403);

    // Clearing the measure turns it back into a plain goal.
    const cleared = await call(`/v1/groups/${groupId}/goals/${goalId}`, 'PATCH', { measure: null });
    expect(cleared.body.goal.measure).toBeUndefined();
  });
});

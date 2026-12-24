/**
 * Evals only (agent/evals): the real agent operations on an in-memory store, over stdin/stdout JSON lines.
 *
 * Each line: {"op": ..., "userId"?, "args"?} → one line {ok, result|error}. Extra ops:
 *   __reset                      fresh store
 *   __seed {timezone, groups:[{name, goals:[{name, targetDaysPerWeek, measure?, done?: [{daysAgo, amount?}]}]}]}
 *   __state                      plans, snoozes, entries and completions for the eval user (for checks)
 * Never deployed: the Lambda bundle's handler is agentHandler.ts.
 */
import { createInterface } from 'node:readline';
import { addDays, todayInTimezone } from '@accountabilabuddy/shared';
import { dispatch } from './agentHandler.js';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { MemoryStore } from './store/memory.js';

const USER = 'user_eval';
let store = new MemoryStore();
let app = createApp(store, loadConfig({ AUTH_MODE: 'dev' }));
const headers = { Authorization: `Bearer dev:${USER}|eval@example.com|Eve`, 'Content-Type': 'application/json' };

async function http(path: string, method = 'GET', body?: unknown) {
  const res = await app.request(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const json = (await res.json()) as any;
  if (res.status >= 400) throw new Error(`${method} ${path}: ${json.message}`);
  return json;
}

interface SeedGoal {
  name: string;
  targetDaysPerWeek?: number;
  measure?: unknown;
  done?: Array<{ daysAgo: number; amount?: number }>;
}

async function seed(args: { timezone?: string; groups: Array<{ name: string; goals: SeedGoal[] }> }) {
  const tz = args.timezone ?? 'America/Chicago';
  await http('/v1/me');
  await http('/v1/me', 'PATCH', { timezone: tz });
  const today = todayInTimezone(tz);
  for (const g of args.groups) {
    const groupId = (await http('/v1/groups', 'POST', { name: g.name })).group.groupId;
    for (const goal of g.goals) {
      const created = (
        await http(`/v1/groups/${groupId}/goals`, 'POST', {
          name: goal.name,
          targetDaysPerWeek: goal.targetDaysPerWeek ?? 3,
          activeFrom: addDays(today, -60),
          measure: goal.measure,
        })
      ).goal;
      for (const d of goal.done ?? []) {
        const date = addDays(today, -d.daysAgo);
        if (d.amount !== undefined) {
          await http(`/v1/groups/${groupId}/goals/${created.goalId}/entries`, 'POST', { localDate: date, amount: d.amount });
        } else {
          await http(`/v1/groups/${groupId}/completions/${date}/${created.goalId}`, 'PUT');
        }
      }
    }
  }
  return { userId: USER, today };
}

function snapshot() {
  return {
    plans: [...store.plans.values()].map((p) => ({ goalId: p.goalId, groupId: p.groupId, plannedDates: p.plannedDates })),
    snoozes: [...store.snoozes.values()].map((s) => ({ goalId: s.goalId, until: s.until })),
    entries: [...store.entries.values()].map((e) => ({ goalId: e.goalId, groupId: e.groupId, localDate: e.localDate, amount: e.amount })),
    completions: [...store.completions.values()].map((c) => ({ goalId: c.goalId, groupId: c.groupId, localDate: c.localDate })),
    away: [...store.awayDays.values()].map((a) => a.localDate),
    goals: [...store.goals.values()].map((g) => ({ goalId: g.goalId, groupId: g.groupId, name: g.name })),
  };
}

const rl = createInterface({ input: process.stdin });
for await (const line of rl) {
  if (!line.trim()) continue;
  const msg = JSON.parse(line);
  let out: unknown;
  try {
    if (msg.op === '__reset') {
      store = new MemoryStore();
      app = createApp(store, loadConfig({ AUTH_MODE: 'dev' }));
      out = { ok: true, result: {} };
    } else if (msg.op === '__seed') {
      out = { ok: true, result: await seed(msg.args) };
    } else if (msg.op === '__state') {
      out = { ok: true, result: snapshot() };
    } else {
      out = await dispatch(store, msg);
    }
  } catch (e) {
    out = { ok: false, error: { status: 500, code: 'bridge', message: (e as Error).message } };
  }
  process.stdout.write(`${JSON.stringify(out)}\n`);
}

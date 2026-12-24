/**
 * Internal Lambda for the Slack agent (no HTTP route; only the agent's roles may invoke it).
 *
 * Event: { op, userId?, args? }. `userId` comes from the worker, which resolved it from the verified Slack
 * sender (op "resolve_slack_user") — never from the model. Returns { ok: true, result } or
 * { ok: false, error: { status, code, message } } so the agent can tell the member what went wrong.
 */
import { ValidationError } from '@accountabilabuddy/shared';
import { AppError } from './errors.js';
import * as agent from './services/agent.js';
import { createStore, type Store } from './store/index.js';

type Args = Record<string, any>;
type Op = (store: Store, userId: string, args: Args) => Promise<unknown>;

const USER_OPS: Record<string, Op> = {
  overview: (s, u, a) => agent.overview(s, u, a.date),
  progress: (s, u, a) => agent.progress(s, u, a.goal, a.date),
  log_goal: (s, u, a) => agent.logGoal(s, u, a as never),
  unlog_goal: (s, u, a) => agent.unlogGoal(s, u, a as never),
  set_plan: (s, u, a) => agent.setPlan(s, u, a as never),
  clear_plan: (s, u, a) => agent.clearPlan(s, u, a as never),
  snooze: (s, u, a) => agent.snooze(s, u, a as never),
  unsnooze: (s, u, a) => agent.unsnooze(s, u, a as never),
  set_away: (s, u, a) => agent.setAway(s, u, a as never),
  checkin: (s, u, a) => agent.checkIn(s, u, a.date),
  recap: (s, u, a) => agent.recap(s, u, a.date),
  set_channel: (s, u, a) => agent.setChannel(s, u, a as never),
  update_slack_prefs: (s, u, a) => agent.updateSlackPrefs(s, u, a),
  unlink_slack: (s, u) => agent.unlinkSlack(s, u),
};

const PUBLIC_OPS: Record<string, (store: Store, args: Args) => Promise<unknown>> = {
  link_slack: (s, a) => agent.linkSlack(s, a as never),
  resolve_slack_user: (s, a) => agent.resolveSlackUser(s, a as never),
};

export async function dispatch(store: Store, event: { op?: string; userId?: string; args?: Args }) {
  const op = event.op ?? '';
  const args = event.args ?? {};
  try {
    if (PUBLIC_OPS[op]) return { ok: true, result: await PUBLIC_OPS[op](store, args) };
    if (!USER_OPS[op]) return { ok: false, error: { status: 400, code: 'unknown_op', message: `Unknown op ${op}` } };
    if (!event.userId) return { ok: false, error: { status: 400, code: 'no_user', message: 'userId required' } };
    return { ok: true, result: await USER_OPS[op](store, event.userId, args) };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: { status: e.status, code: e.code, message: e.message } };
    if (e instanceof ValidationError) {
      return { ok: false, error: { status: 400, code: 'bad_request', message: e.message, fields: e.fields } };
    }
    console.error(JSON.stringify({ event: 'agent_op_failed', op, error: (e as Error).name }));
    throw e;
  }
}

let store: Store | undefined;

export const handler = async (event: { op?: string; userId?: string; args?: Args }) => {
  store ??= createStore();
  const started = Date.now();
  const out = await dispatch(store, event);
  console.log(JSON.stringify({ event: 'agent_op', op: event.op, ok: out.ok, ms: Date.now() - started }));
  return out;
};

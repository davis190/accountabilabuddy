import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { shortDate } from '../components/Charts';
import { useAuth } from '../auth';
import { InstallHint } from '../components/InstallHint';
import { deviceTimeZone, localToday, timeZoneOptions } from '../lib/dates';
import type { Measure } from './GoalPage';
import { SlackSection } from '../components/SlackSection';

interface Goal {
  goalId: string;
  name: string;
  targetDaysPerWeek: number;
  archivedAt?: string;
  measure?: Measure;
}

const PERIODS: Array<{ value: Measure['period']; label: string }> = [
  { value: 'week', label: 'Per week' },
  { value: 'month', label: 'Per month' },
  { value: 'year', label: 'Per year' },
  { value: 'custom', label: 'Between two dates' },
];

/** "Track an amount" fields: unit + target per period. `undefined` = plain check-off goal. */
function MeasureFields({ value, onChange }: { value?: Measure; onChange: (m?: Measure) => void }) {
  const year = new Date().getFullYear();
  return (
    <div className="form-stack measure-fields">
      <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
        <input
          type="checkbox"
          checked={Boolean(value)}
          onChange={(e) => onChange(e.target.checked ? { unit: 'miles', period: 'year', targetAmount: 500 } : undefined)}
        />
        Track an amount (miles, pages…) toward a target
      </label>
      {value && (
        <>
          <div className="measure-row">
            <label>
              Target
              <input
                type="number"
                min={0}
                step="any"
                value={value.targetAmount}
                onChange={(e) => onChange({ ...value, targetAmount: Number(e.target.value) })}
              />
            </label>
            <label>
              Unit
              <input value={value.unit} maxLength={20} onChange={(e) => onChange({ ...value, unit: e.target.value })} />
            </label>
            <label>
              Period
              <select
                value={value.period}
                onChange={(e) => {
                  const period = e.target.value as Measure['period'];
                  onChange(
                    period === 'custom'
                      ? { ...value, period, startDate: value.startDate ?? `${year}-01-01`, endDate: value.endDate ?? `${year}-12-31` }
                      : { unit: value.unit, targetAmount: value.targetAmount, period, startDate: value.period === 'custom' ? undefined : value.startDate },
                  );
                }}
              >
                {PERIODS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {value.period !== 'custom' && (
            <div className="measure-row">
              <label>
                Start counting on <span className="muted">(optional)</span>
                <input
                  type="date"
                  value={value.startDate ?? ''}
                  onChange={(e) => onChange({ ...value, startDate: e.target.value || undefined })}
                />
              </label>
            </div>
          )}
          {value.period === 'custom' && (
            <div className="measure-row">
              <label>
                From
                <input type="date" value={value.startDate} onChange={(e) => onChange({ ...value, startDate: e.target.value })} />
              </label>
              <label>
                To
                <input type="date" value={value.endDate} onChange={(e) => onChange({ ...value, endDate: e.target.value })} />
              </label>
            </div>
          )}
          <p className="muted" style={{ margin: 0, fontSize: '0.85rem' }}>
            Checking this goal off asks how many {value.unit || 'units'}. Your group can see the totals.
            {value.period !== 'custom' && value.startDate ? ` ${startDateNote(value.period, value.startDate)}` : ''}
          </p>
        </>
      )}
    </div>
  );
}

/** What a start date does, in words: "Each year runs Jan 5 – Jan 4 and starts over. …" */
function startDateNote(period: Measure['period'], startDate: string): string {
  const before = 'Amounts logged before it are kept but not counted.';
  if (period === 'week') return `Counting starts ${shortDate(startDate)}; weeks follow your group's week. ${before}`;
  const [y, m, d] = startDate.split('-').map(Number);
  const next = new Date(Date.UTC(y!, m! - 1 + (period === 'month' ? 1 : 12), 1));
  const last = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
  next.setUTCDate(Math.min(d!, last) - 1);
  const end = next.toISOString().slice(0, 10);
  return `Each ${period} runs ${shortDate(startDate)} – ${shortDate(end)} and then starts over. ${before}`;
}

export function SettingsPage() {
  const { activeGroupId, memberships, user, refreshMe, signOut, setActiveGroupId } = useAuth();
  const groupId = activeGroupId ?? memberships[0]?.groupId;
  const navigate = useNavigate();
  const [goals, setGoals] = useState<Goal[]>([]);
  const [recommended, setRecommended] = useState(1);
  const [target, setTarget] = useState(1);
  const [newGoal, setNewGoal] = useState<{ name: string; targetDaysPerWeek: number; measure?: Measure }>({
    name: '',
    targetDaysPerWeek: 2,
  });
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [dailyEnabled, setDailyEnabled] = useState(false);
  const [dailyTime, setDailyTime] = useState('20:00');
  const [weeklyEnabled, setWeeklyEnabled] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savingGoalId, setSavingGoalId] = useState<string | null>(null);
  const [timezone, setTimezone] = useState(() => user?.timezone ?? deviceTimeZone());

  useEffect(() => {
    if (user?.timezone) setTimezone(user.timezone);
  }, [user?.timezone]);

  async function reload() {
    if (!groupId) return;
    const goalsRes = await api<{ goals: Goal[]; recommendedWeeklyTarget: number }>(
      `/v1/groups/${groupId}/goals/me`,
    );
    setGoals(goalsRes.goals.filter((g) => !g.archivedAt));
    setRecommended(goalsRes.recommendedWeeklyTarget);
    const detail = await api<{
      roster: Array<{ userId: string; weeklyPointTarget: number }>;
      group: { groupId: string };
    }>(`/v1/groups/${groupId}`);
    const me = detail.roster.find((r) => r.userId === user?.userId);
    if (me) setTarget(me.weeklyPointTarget);
  }

  useEffect(() => {
    reload().catch((e) => setError(e instanceof Error ? e.message : 'Failed to load'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId, user?.userId]);

  if (!groupId) return null;

  async function addGoal() {
    setError(null);
    try {
      await api(`/v1/groups/${groupId}/goals`, {
        method: 'POST',
        body: JSON.stringify({
          ...newGoal,
          activeFrom: localToday(user?.timezone),
        }),
      });
      setNewGoal({ name: '', targetDaysPerWeek: 2 });
      await reload();
      await refreshMe();
      setMessage('Goal added — it will show on Today');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not add goal');
    }
  }

  async function saveGoal(goal: Goal) {
    setError(null);
    setSavingGoalId(goal.goalId);
    try {
      await api(`/v1/groups/${groupId}/goals/${goal.goalId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: goal.name.trim(),
          targetDaysPerWeek: goal.targetDaysPerWeek,
          measure: goal.measure ?? null,
        }),
      });
      await reload();
      await refreshMe();
      setMessage('Goal updated — check Today for the change');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update goal');
    } finally {
      setSavingGoalId(null);
    }
  }

  async function removeGoal(goal: Goal) {
    if (!confirm(`Remove “${goal.name}”? Past check-offs stay in history.`)) return;
    setError(null);
    setSavingGoalId(goal.goalId);
    try {
      await api(`/v1/groups/${groupId}/goals/${goal.goalId}`, { method: 'DELETE' });
      await reload();
      await refreshMe();
      setMessage('Goal removed from Today');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not remove goal');
    } finally {
      setSavingGoalId(null);
    }
  }

  async function saveTarget() {
    setError(null);
    try {
      await api(`/v1/groups/${groupId}/membership/me`, {
        method: 'PATCH',
        body: JSON.stringify({ weeklyPointTarget: target }),
      });
      await refreshMe();
      await reload();
      setMessage('Weekly target saved — open Today to see it');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save target');
    }
  }

  async function saveTimezone() {
    setError(null);
    try {
      await api('/v1/me', { method: 'PATCH', body: JSON.stringify({ timezone }) });
      await refreshMe();
      setMessage('Timezone saved');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save timezone');
    }
  }

  async function saveReminders() {
    await api(`/v1/groups/${groupId}/membership/me`, {
      method: 'PATCH',
      body: JSON.stringify({
        dailyReminderEnabled: dailyEnabled,
        dailyReminderLocalTime: dailyTime,
        weeklyCheckInEnabled: weeklyEnabled,
        weeklyCheckInDay: 'sunday',
        weeklyCheckInLocalTime: '18:00',
      }),
    });
    setMessage('Reminder preferences saved');
  }

  async function createInvite() {
    const res = await api<{ url: string }>(`/v1/groups/${groupId}/invitations`, {
      method: 'POST',
      body: '{}',
    });
    setInviteUrl(res.url);
  }

  async function leave() {
    if (!confirm('Leave this group? You will lose access to its history.')) return;
    await api(`/v1/groups/${groupId}/members/me`, { method: 'DELETE' });
    await refreshMe();
    const remaining = memberships.filter((m) => m.groupId !== groupId);
    if (remaining[0]) setActiveGroupId(remaining[0].groupId);
    navigate(remaining.length ? '/app/today' : '/onboarding');
  }

  return (
    <div className="stack-gap">
      <h2 className="section-title">Settings</h2>
      {error && <div className="error-banner">{error}</div>}
      {message && <p className="pill">{message}</p>}
      <InstallHint />

      <section className="panel form-stack">
        <h3 style={{ margin: 0 }}>Timezone</h3>
        <p className="muted" style={{ margin: 0 }}>
          Decides when your day rolls over and when reminders arrive, in every group.
        </p>
        <label>
          Your timezone
          <select value={timezone} onChange={(e) => setTimezone(e.target.value)}>
            {timeZoneOptions(timezone).map((tz) => (
              <option key={tz} value={tz}>
                {tz.replace(/_/g, ' ')}
              </option>
            ))}
          </select>
        </label>
        {timezone !== deviceTimeZone() && (
          <button
            className="btn btn-secondary"
            type="button"
            onClick={() => setTimezone(deviceTimeZone())}
          >
            Use this device’s timezone ({deviceTimeZone().replace(/_/g, ' ')})
          </button>
        )}
        <button
          className="btn btn-primary"
          type="button"
          disabled={!user || timezone === user.timezone}
          onClick={() => void saveTimezone()}
        >
          Save timezone
        </button>
      </section>

      <section className="panel stack-gap">
        <h3 style={{ margin: 0 }}>Your goals</h3>
        <p className="muted" style={{ margin: 0 }}>
          Frequency is a planning target — extra days still earn points. Edits apply on Today
          right away.
        </p>
        {goals.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            No goals yet — add one below.
          </p>
        ) : (
          <div className="stack-gap">
            {goals.map((g) => (
              <div key={g.goalId} className="form-stack" style={{ gap: '0.5rem' }}>
                <label>
                  Name
                  <input
                    value={g.name}
                    maxLength={60}
                    onChange={(e) =>
                      setGoals((list) =>
                        list.map((x) =>
                          x.goalId === g.goalId ? { ...x, name: e.target.value } : x,
                        ),
                      )
                    }
                  />
                </label>
                <label>
                  Days / week
                  <input
                    type="number"
                    min={1}
                    max={7}
                    value={g.targetDaysPerWeek}
                    onChange={(e) =>
                      setGoals((list) =>
                        list.map((x) =>
                          x.goalId === g.goalId
                            ? { ...x, targetDaysPerWeek: Number(e.target.value) }
                            : x,
                        ),
                      )
                    }
                  />
                </label>
                <MeasureFields
                  value={g.measure}
                  onChange={(measure) =>
                    setGoals((list) => list.map((x) => (x.goalId === g.goalId ? { ...x, measure } : x)))
                  }
                />
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <button
                    className="btn btn-secondary"
                    type="button"
                    disabled={savingGoalId === g.goalId || !g.name.trim()}
                    onClick={() => void saveGoal(g)}
                  >
                    {savingGoalId === g.goalId ? 'Saving…' : 'Save goal'}
                  </button>
                  <button
                    className="btn btn-secondary"
                    type="button"
                    disabled={savingGoalId === g.goalId}
                    onClick={() => void removeGoal(g)}
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="form-stack">
          <label>
            New goal
            <input
              value={newGoal.name}
              onChange={(e) => setNewGoal((g) => ({ ...g, name: e.target.value }))}
              maxLength={60}
            />
          </label>
          <label>
            Days / week
            <input
              type="number"
              min={1}
              max={7}
              value={newGoal.targetDaysPerWeek}
              onChange={(e) =>
                setNewGoal((g) => ({ ...g, targetDaysPerWeek: Number(e.target.value) }))
              }
            />
          </label>
          <MeasureFields value={newGoal.measure} onChange={(measure) => setNewGoal((g) => ({ ...g, measure }))} />
          <button
            className="btn btn-primary"
            type="button"
            disabled={!newGoal.name.trim()}
            onClick={() => void addGoal()}
          >
            Add goal
          </button>
        </div>
      </section>

      <section className="panel form-stack">
        <h3 style={{ margin: 0 }}>Weekly point target</h3>
        <p className="muted" style={{ margin: 0 }}>
          Suggested from your goals: {recommended}
        </p>
        <label>
          Target (1–100)
          <input
            type="number"
            min={1}
            max={100}
            value={target}
            onChange={(e) => setTarget(Number(e.target.value))}
          />
        </label>
        <button className="btn btn-secondary" type="button" onClick={() => void saveTarget()}>
          Save target
        </button>
      </section>

      <section className="panel form-stack">
        <h3 style={{ margin: 0 }}>Reminders</h3>
        <p className="muted" style={{ margin: 0 }}>
          Optional email nudges for this group only. Off until you opt in.
        </p>
        <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <input
            type="checkbox"
            checked={dailyEnabled}
            onChange={(e) => setDailyEnabled(e.target.checked)}
          />
          Daily reminder
        </label>
        <label>
          Daily time
          <input type="time" value={dailyTime} onChange={(e) => setDailyTime(e.target.value)} />
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <input
            type="checkbox"
            checked={weeklyEnabled}
            onChange={(e) => setWeeklyEnabled(e.target.checked)}
          />
          Weekly check-in (Sunday evening)
        </label>
        <button className="btn btn-secondary" type="button" onClick={() => void saveReminders()}>
          Save reminders
        </button>
        <button
          className="btn btn-secondary"
          type="button"
          onClick={() =>
            void api(`/v1/groups/${groupId}/notifications/test`, { method: 'POST' })
              .then(() => setMessage('Test email queued (check API logs in dev)'))
              .catch((e) => setError(e instanceof Error ? e.message : 'Test failed'))
          }
        >
          Send test notification
        </button>
      </section>

      <SlackSection onMessage={setMessage} onError={setError} />

      <section className="panel stack-gap">
        <h3 style={{ margin: 0 }}>Invite</h3>
        <p className="muted" style={{ margin: 0 }}>
          Before someone joins, they see that members can view full daily history in this group.
        </p>
        <button className="btn btn-primary" type="button" onClick={() => void createInvite()}>
          Create invitation link
        </button>
        {inviteUrl && (
          <p style={{ wordBreak: 'break-all', margin: 0 }}>
            <code>{inviteUrl}</code>
          </p>
        )}
      </section>

      <section className="panel stack-gap">
        <h3 style={{ margin: 0 }}>Privacy</h3>
        <p className="muted" style={{ margin: 0 }}>
          Members of <strong>this</strong> group can see your goals and full daily check-off history
          here. Nothing from other groups is shared.
        </p>
        <button className="btn btn-secondary" type="button" onClick={() => navigate('/onboarding')}>
          Create or join another group
        </button>
        <button className="btn btn-secondary" type="button" onClick={() => void leave()}>
          Leave this group
        </button>
        <button className="btn btn-secondary" type="button" onClick={signOut}>
          Sign out
        </button>
      </section>
    </div>
  );
}

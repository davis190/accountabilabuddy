import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { BarChart, CumulativeChart, PaceMeter, fmt, shortDate } from '../components/Charts';
import { localToday } from '../lib/dates';

export interface Measure {
  unit: string;
  period: 'week' | 'month' | 'year' | 'custom';
  targetAmount: number;
  startDate?: string;
  endDate?: string;
}

export interface Progress {
  unit: string;
  period: Measure['period'];
  periodStart: string;
  periodEnd: string;
  total: number;
  target: number;
  remaining: number;
  percent: number;
  daysTotal: number;
  daysElapsed: number;
  daysRemaining: number;
  expectedByNow: number;
  aheadBy: number;
  aheadByDays: number;
  status: 'not_started' | 'ahead' | 'on_pace' | 'behind' | 'reached' | 'ended';
  neededPerWeek: number;
  currentPerWeek: number;
  projectedTotal: number;
}

interface Entry {
  entryId: string;
  localDate: string;
  amount: number;
  note?: string;
  source?: string;
  /** false = before the goal's start date: kept, not counted. */
  counted?: boolean;
}

interface GoalDetail {
  displayName: string;
  readOnly: boolean;
  today: string;
  goal: { goalId: string; name: string; targetDaysPerWeek: number; measure?: Measure };
  progress: Progress | null;
  paceSentence?: string;
  weekly?: Array<{ start: string; end: string; total: number }>;
  monthly?: Array<{ start: string; end: string; total: number }>;
  cumulative?: Array<{ date: string; total: number; pace: number }>;
  entries?: Entry[];
}

const STATUS: Record<Progress['status'], { label: string; icon: string; cls: string }> = {
  ahead: { label: 'Ahead of pace', icon: '▲', cls: 'good' },
  on_pace: { label: 'On pace', icon: '●', cls: 'good' },
  behind: { label: 'Behind pace', icon: '▼', cls: 'warn' },
  reached: { label: 'Target reached', icon: '★', cls: 'good' },
  not_started: { label: 'Not started yet', icon: '○', cls: '' },
  ended: { label: 'Period ended', icon: '■', cls: '' },
};

export function periodName(m: Measure): string {
  if (m.period === 'custom') return `${m.startDate} – ${m.endDate}`;
  if (!m.startDate) return `per ${m.period}`;
  return m.period === 'week'
    ? `per week, counting from ${shortDate(m.startDate)}`
    : `per ${m.period}, rolling from ${shortDate(m.startDate)}`;
}

export function GoalPage() {
  const { userId = '', goalId = '' } = useParams();
  const { activeGroupId, memberships, user } = useAuth();
  const groupId = activeGroupId ?? memberships[0]?.groupId;
  const [data, setData] = useState<GoalDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [editAmount, setEditAmount] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [adding, setAdding] = useState({ date: localToday(user?.timezone), amount: '' });

  const load = useCallback(async () => {
    if (!groupId) return;
    try {
      setData(await api<GoalDetail>(`/v1/groups/${groupId}/members/${userId}/goals/${goalId}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load goal');
    }
  }, [groupId, userId, goalId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Not saved');
    }
  }

  if (!data) return error ? <div className="error-banner">{error}</div> : <p className="muted">Loading…</p>;
  const { goal, progress: p } = data;
  const unit = goal.measure?.unit ?? '';
  const base = `/v1/groups/${groupId}/goals/${goalId}/entries`;

  return (
    <div className="stack-gap">
      <div>
        <Link to={data.readOnly ? '/app/week' : '/app/today'} className="muted">
          ← Back
        </Link>
        <h2 className="section-title">{goal.name}</h2>
        <p className="muted" style={{ margin: 0 }}>
          {data.readOnly ? `${data.displayName} · ` : ''}
          {goal.measure ? `${fmt(goal.measure.targetAmount)} ${unit} ${periodName(goal.measure)} · ` : ''}
          {goal.targetDaysPerWeek} days/week
        </p>
      </div>
      {error && <div className="error-banner">{error}</div>}

      {!p ? (
        <div className="panel muted">This goal doesn’t track an amount. Add one in Settings to see totals and pace.</div>
      ) : (
        <>
          <div className="panel stack-gap">
            <div className="progress-row">
              <strong>
                {fmt(p.total)} / {fmt(p.target)} {unit}
              </strong>
              <span className={`status-pill ${STATUS[p.status].cls}`}>
                <span aria-hidden>{STATUS[p.status].icon}</span> {STATUS[p.status].label}
              </span>
            </div>
            <PaceMeter total={p.total} target={p.target} expected={p.expectedByNow} />
            <p className="muted" style={{ margin: 0, fontSize: '0.9rem' }}>
              {data.paceSentence}. Pace marker = where an even pace puts you today ({fmt(p.expectedByNow)} {unit}).
            </p>
          </div>

          <div className="stat-grid">
            <Stat label={p.status === 'behind' || p.status === 'on_pace' || p.status === 'ahead' ? 'Needed per week' : 'Remaining'} value={p.status === 'reached' ? '0' : fmt(p.status === 'ended' ? p.remaining : p.neededPerWeek)} unit={unit} />
            <Stat label="Averaging per week" value={fmt(p.currentPerWeek)} unit={unit} />
            <Stat label={p.aheadBy >= 0 ? 'Ahead of pace' : 'Behind pace'} value={fmt(Math.abs(p.aheadBy))} unit={`${unit} · ${fmt(Math.abs(p.aheadByDays))} days`} />
            <Stat label="On track for" value={fmt(p.projectedTotal)} unit={`${unit} by ${shortDate(p.periodEnd)}`} />
          </div>

          {data.weekly && data.weekly.length > 0 && (
            <div className="panel">
              <BarChart
                caption={`${unit[0]?.toUpperCase()}${unit.slice(1)} per week`}
                unit={unit}
                points={data.weekly.map((w) => ({ label: shortDate(w.start), detail: `Week of ${shortDate(w.start)}`, value: w.total }))}
                reference={
                  p.status === 'reached' || p.status === 'ended'
                    ? undefined
                    : { label: 'Needed', value: p.neededPerWeek }
                }
              />
            </div>
          )}

          {data.cumulative && data.cumulative.length > 1 && (
            <div className="panel">
              <CumulativeChart
                caption={`Running total vs. even pace to ${fmt(p.target)}`}
                unit={unit}
                target={p.target}
                periodEnd={p.periodEnd}
                points={data.cumulative}
              />
            </div>
          )}

          {data.monthly && data.monthly.length > 1 && (
            <div className="panel">
              <BarChart
                caption={`${unit[0]?.toUpperCase()}${unit.slice(1)} per month`}
                unit={unit}
                points={data.monthly.map((m) => ({
                  label: shortDate(m.start).split(' ')[0]!,
                  detail: shortDate(m.start).split(' ')[0]!,
                  value: m.total,
                }))}
              />
            </div>
          )}

          <div className="panel stack-gap">
            <h3 style={{ margin: 0 }}>Log</h3>
            {!data.readOnly && (
              <div className="entry-add">
                <input type="date" value={adding.date} max={data.today} onChange={(e) => setAdding((a) => ({ ...a, date: e.target.value }))} aria-label="Date" />
                <input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="any"
                  placeholder={unit}
                  value={adding.amount}
                  onChange={(e) => setAdding((a) => ({ ...a, amount: e.target.value }))}
                  aria-label={`Amount in ${unit}`}
                />
                <button
                  className="btn btn-primary"
                  type="button"
                  disabled={!(Number(adding.amount) > 0)}
                  onClick={() =>
                    void run(async () => {
                      await api(base, { method: 'POST', body: JSON.stringify({ localDate: adding.date, amount: Number(adding.amount) }) });
                      setAdding((a) => ({ ...a, amount: '' }));
                    })
                  }
                >
                  Add
                </button>
              </div>
            )}
            {!data.entries?.length ? (
              <p className="muted" style={{ margin: 0 }}>Nothing logged this period yet.</p>
            ) : (
              <ul className="entry-list">
                {(showAll ? data.entries : data.entries.slice(0, 15)).map((e, i, shown) => (
                  <li key={e.entryId} className={e.counted === false ? 'entry-uncounted' : undefined}>
                    {e.counted === false && shown[i - 1]?.counted !== false && (
                      <span className="entry-divider">Before {shortDate(goal.measure!.startDate!)} · not counted</span>
                    )}
                    <span>{shortDate(e.localDate)}</span>
                    {editing === e.entryId ? (
                      <span className="entry-edit">
                        <input type="number" inputMode="decimal" step="any" value={editAmount} onChange={(ev) => setEditAmount(ev.target.value)} aria-label="New amount" />
                        <button
                          className="btn btn-secondary"
                          type="button"
                          disabled={!(Number(editAmount) > 0)}
                          onClick={() =>
                            void run(async () => {
                              await api(`${base}/${e.entryId}`, { method: 'PATCH', body: JSON.stringify({ amount: Number(editAmount) }) });
                              setEditing(null);
                            })
                          }
                        >
                          Save
                        </button>
                      </span>
                    ) : (
                      <strong>
                        {fmt(e.amount)} {unit}
                        {e.source === 'slack' ? <span className="muted"> · Slack</span> : null}
                      </strong>
                    )}
                    {!data.readOnly && editing !== e.entryId && (
                      <span className="entry-actions">
                        <button type="button" className="link-btn" onClick={() => { setEditing(e.entryId); setEditAmount(String(e.amount)); }}>
                          Edit
                        </button>
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() => {
                            if (confirm(`Delete ${fmt(e.amount)} ${unit} on ${shortDate(e.localDate)}? The day stays checked off.`)) {
                              void run(() => api(`${base}/${e.entryId}`, { method: 'DELETE' }));
                            }
                          }}
                        >
                          Delete
                        </button>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {!showAll && (data.entries?.length ?? 0) > 15 && (
              <button type="button" className="btn btn-secondary" onClick={() => setShowAll(true)}>
                Show all {data.entries!.length} entries
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Stat({ label, value, unit }: { label: string; value: string; unit: string }) {
  return (
    <div className="stat-tile">
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      <span className="stat-unit">{unit}</span>
    </div>
  );
}

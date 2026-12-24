import { useEffect, useState } from 'react';
import { api } from '../api';

interface SlackState {
  enabled: boolean;
  linked: boolean;
  link?: {
    checkInEnabled: boolean;
    checkInLocalTime: string;
    weeklyRecapEnabled: boolean;
    paused: boolean;
    channelId?: string;
  };
}

/** Connect Slack: a one-time code typed as `/buddy link <code>`; then check-in time + weekly recap. */
export function SlackSection({ onMessage, onError }: { onMessage: (m: string) => void; onError: (m: string) => void }) {
  const [state, setState] = useState<SlackState | null>(null);
  const [code, setCode] = useState<{ command: string; expiresAt: string } | null>(null);
  const [prefs, setPrefs] = useState({ checkInEnabled: true, checkInLocalTime: '20:00', weeklyRecapEnabled: true, paused: false });

  async function load() {
    const s = await api<SlackState>('/v1/me/slack');
    setState(s);
    if (s.link) setPrefs({ ...s.link });
  }

  useEffect(() => {
    load().catch(() => setState({ enabled: false, linked: false }));
  }, []);

  if (!state?.enabled) return null;

  async function act(fn: () => Promise<unknown>, msg: string) {
    try {
      await fn();
      await load();
      onMessage(msg);
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Not saved');
    }
  }

  return (
    <section className="panel form-stack">
      <h3 style={{ margin: 0 }}>Slack check-ins</h3>
      {!state.linked ? (
        <>
          <p className="muted" style={{ margin: 0 }}>
            Get one check-in a day in your own private Slack channel. Reply in plain words — “ran 4.2 miles”, “I’ll run
            Wednesday and Friday” — and the buddy logs it or stops asking until then. Also a weekly recap on Monday morning.
          </p>
          {code ? (
            <div className="pill" style={{ display: 'block' }}>
              In Slack, send <code>{code.command}</code> (works until{' '}
              {new Date(code.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}).
              <button type="button" className="link-btn" onClick={() => void act(load, 'Refreshed')}>
                I did it
              </button>
            </div>
          ) : (
            <button
              className="btn btn-primary"
              type="button"
              onClick={() =>
                void api<{ command: string; expiresAt: string }>('/v1/me/slack/link-code', { method: 'POST' })
                  .then(setCode)
                  .catch((e) => onError(e instanceof Error ? e.message : 'Could not create a code'))
              }
            >
              Connect Slack
            </button>
          )}
        </>
      ) : (
        <>
          <p className="muted" style={{ margin: 0 }}>
            Connected{state.link?.channelId ? '' : ' — your channel is being set up'}. Check-ins cover your goals in every group;
            a goal with the same name in two groups is asked about (and logged) once for both.
          </p>
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <input type="checkbox" checked={prefs.checkInEnabled} onChange={(e) => setPrefs((p) => ({ ...p, checkInEnabled: e.target.checked }))} />
            Daily check-in
          </label>
          <label>
            Check-in time
            <input type="time" value={prefs.checkInLocalTime} onChange={(e) => setPrefs((p) => ({ ...p, checkInLocalTime: e.target.value }))} />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <input type="checkbox" checked={prefs.weeklyRecapEnabled} onChange={(e) => setPrefs((p) => ({ ...p, weeklyRecapEnabled: e.target.checked }))} />
            Weekly recap (Monday 8 AM)
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <input type="checkbox" checked={prefs.paused} onChange={(e) => setPrefs((p) => ({ ...p, paused: e.target.checked }))} />
            Pause everything
          </label>
          <button
            className="btn btn-secondary"
            type="button"
            onClick={() => void act(() => api('/v1/me/slack', { method: 'PATCH', body: JSON.stringify(prefs) }), 'Slack preferences saved')}
          >
            Save Slack preferences
          </button>
          <button
            className="btn btn-secondary"
            type="button"
            onClick={() => {
              if (confirm('Disconnect Slack? Check-ins stop; your channel stays in Slack.')) {
                void act(() => api('/v1/me/slack', { method: 'DELETE' }), 'Slack disconnected');
              }
            }}
          >
            Disconnect Slack
          </button>
        </>
      )}
    </section>
  );
}

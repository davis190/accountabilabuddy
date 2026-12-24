import { useMemo, useState, type PointerEvent } from 'react';

/** Small SVG charts for quantity goals. One series each, so no legend; reference lines are dashed and named. */

const W = 560;
const PAD = { top: 18, right: 56, bottom: 26, left: 40 };
const SERIES = 'var(--teal-bright)';

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const exp = 10 ** Math.floor(Math.log10(v));
  const f = v / exp;
  const step = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return step * exp;
}

export function fmt(n: number): string {
  return n.toLocaleString('en-US', { maximumFractionDigits: 1 });
}

function ticks(max: number): number[] {
  return [0, max / 2, max];
}

function shortDate(d: string): string {
  const [y, m, day] = d.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, day!)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export interface BarPoint {
  label: string;
  detail: string;
  value: number;
}

export function BarChart({
  points,
  unit,
  reference,
  height = 180,
  caption,
}: {
  points: BarPoint[];
  unit: string;
  reference?: { label: string; value: number };
  height?: number;
  caption: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const dataMax = Math.max(...points.map((p) => p.value), 0);
  // A reference far above every bar would flatten them; then it's stated in the caption instead.
  const refOnScale = reference && reference.value > 0 && (dataMax === 0 || reference.value <= dataMax * 2) ? reference : undefined;
  const max = niceMax(Math.max(dataMax, refOnScale?.value ?? 0));
  const plotW = W - PAD.left - PAD.right;
  const plotH = height - PAD.top - PAD.bottom;
  const band = plotW / Math.max(points.length, 1);
  const barW = Math.min(24, Math.max(4, band - 2));
  const y = (v: number) => PAD.top + plotH - (v / max) * plotH;
  const labelEvery = Math.ceil(points.length / 6);
  const last = points.length - 1;

  return (
    <figure className="chart">
      <figcaption className="chart-caption">
        {caption}
        {reference && reference.value > 0 && !refOnScale && (
          <span className="muted chart-caption-note">
            {' '}
            · {reference.label.toLowerCase()} {fmt(reference.value)} {unit}/week from here
          </span>
        )}
      </figcaption>
      <div className="chart-wrap">
        <svg viewBox={`0 0 ${W} ${height}`} role="img" aria-label={caption} onPointerLeave={() => setHover(null)}>
          {ticks(max).map((t) => (
            <g key={t}>
              <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} className="chart-grid" />
              <text x={PAD.left - 6} y={y(t) + 4} textAnchor="end" className="chart-tick">
                {fmt(t)}
              </text>
            </g>
          ))}
          {points.map((p, i) => {
            const x = PAD.left + i * band + (band - barW) / 2;
            const h = Math.max(0, y(0) - y(p.value));
            const r = Math.min(4, h);
            return (
              <g key={p.label + i}>
                {h > 0 && (
                  <path
                    d={`M${x},${y(0)} V${y(p.value) + r} Q${x},${y(p.value)} ${x + r},${y(p.value)} H${x + barW - r} Q${x + barW},${y(p.value)} ${x + barW},${y(p.value) + r} V${y(0)} Z`}
                    fill={SERIES}
                    opacity={hover === null || hover === i ? 1 : 0.55}
                  />
                )}
                {i % labelEvery === 0 && (
                  <text x={x + barW / 2} y={height - 8} textAnchor="middle" className="chart-tick">
                    {p.label}
                  </text>
                )}
                {i === last && p.value > 0 && (
                  <text x={x + barW / 2} y={y(p.value) - 5} textAnchor="middle" className="chart-value">
                    {fmt(p.value)}
                  </text>
                )}
                <rect
                  x={PAD.left + i * band}
                  y={PAD.top}
                  width={band}
                  height={plotH}
                  fill="transparent"
                  onPointerEnter={() => setHover(i)}
                  onFocus={() => setHover(i)}
                  tabIndex={0}
                  aria-label={`${p.detail}: ${fmt(p.value)} ${unit}`}
                />
              </g>
            );
          })}
          {refOnScale && (
            <g pointerEvents="none">
              <line x1={PAD.left} x2={W - PAD.right} y1={y(refOnScale.value)} y2={y(refOnScale.value)} className="chart-ref" />
              <text x={W - PAD.right} y={y(refOnScale.value) - 5} textAnchor="end" className="chart-ref-label">
                {refOnScale.label} {fmt(refOnScale.value)}/wk
              </text>
            </g>
          )}
          <line x1={PAD.left} x2={W - PAD.right} y1={y(0)} y2={y(0)} className="chart-axis" />
        </svg>
        {hover !== null && points[hover] && (
          <div
            className="chart-tooltip"
            style={{ left: `${((PAD.left + hover * band + band / 2) / W) * 100}%` }}
            role="status"
          >
            <strong>
              {fmt(points[hover]!.value)} {unit}
            </strong>
            <span>{points[hover]!.detail}</span>
          </div>
        )}
      </div>
      <TableView
        headers={['Period', `Total (${unit})`]}
        rows={points.map((p) => [p.detail, fmt(p.value)])}
        extra={reference ? `${reference.label}: ${fmt(reference.value)} ${unit}` : undefined}
      />
    </figure>
  );
}

export function CumulativeChart({
  points,
  unit,
  target,
  periodEnd,
  caption,
  height = 200,
}: {
  points: Array<{ date: string; total: number; pace: number }>;
  unit: string;
  target: number;
  periodEnd: string;
  caption: string;
  height?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const plotW = W - PAD.left - PAD.right;
  const plotH = height - PAD.top - PAD.bottom;
  const max = niceMax(Math.max(target, ...points.map((p) => p.total)));
  // x spans the whole period so the pace line ends at the target on the last day.
  const totalDays = useMemo(() => {
    if (!points[0]) return 1;
    const a = Date.parse(`${points[0].date}T00:00:00Z`);
    const b = Date.parse(`${periodEnd}T00:00:00Z`);
    return Math.max(1, Math.round((b - a) / 86_400_000) + 1);
  }, [points, periodEnd]);
  const x = (i: number) => PAD.left + (totalDays <= 1 ? plotW : (i / (totalDays - 1)) * plotW);
  const y = (v: number) => PAD.top + plotH - (v / max) * plotH;
  if (!points.length) return null;
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i)},${y(p.total)}`).join(' ');
  const area = `${line} L${x(points.length - 1)},${y(0)} L${x(0)},${y(0)} Z`;
  const lastI = points.length - 1;
  const last = points[lastI]!;

  function onMove(e: PointerEvent<SVGSVGElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    const i = Math.round(((px - PAD.left) / plotW) * (totalDays - 1));
    setHover(Math.max(0, Math.min(lastI, i)));
  }

  const h = hover !== null ? points[hover] : null;

  return (
    <figure className="chart">
      <figcaption className="chart-caption">{caption}</figcaption>
      <div className="chart-wrap">
        <svg viewBox={`0 0 ${W} ${height}`} role="img" aria-label={caption} onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
          {ticks(max).map((t) => (
            <g key={t}>
              <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} className="chart-grid" />
              <text x={PAD.left - 6} y={y(t) + 4} textAnchor="end" className="chart-tick">
                {fmt(t)}
              </text>
            </g>
          ))}
          <text x={PAD.left} y={height - 8} className="chart-tick">
            {shortDate(points[0]!.date)}
          </text>
          <text x={W - PAD.right} y={height - 8} textAnchor="end" className="chart-tick">
            {shortDate(periodEnd)}
          </text>
          <line x1={x(0)} y1={y(0)} x2={x(totalDays - 1)} y2={y(target)} className="chart-ref" />
          <text x={W - PAD.right + 4} y={y(target) + 4} className="chart-ref-label">
            Pace
          </text>
          <path d={area} fill={SERIES} opacity={0.1} />
          <path d={line} fill="none" stroke={SERIES} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          <circle cx={x(lastI)} cy={y(last.total)} r={5} fill={SERIES} stroke="var(--paper-2)" strokeWidth={2} />
          <text x={x(lastI) + 8} y={y(last.total) - 8} className="chart-value">
            {fmt(last.total)}
          </text>
          {h && hover !== null && (
            <g pointerEvents="none">
              <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={y(0)} className="chart-crosshair" />
              <circle cx={x(hover)} cy={y(h.total)} r={4} fill={SERIES} stroke="var(--paper-2)" strokeWidth={2} />
            </g>
          )}
          <line x1={PAD.left} x2={W - PAD.right} y1={y(0)} y2={y(0)} className="chart-axis" />
        </svg>
        {h && hover !== null && (
          <div className="chart-tooltip" style={{ left: `${(x(hover) / W) * 100}%` }} role="status">
            <strong>
              {fmt(h.total)} {unit}
            </strong>
            <span>
              {shortDate(h.date)} · pace {fmt(h.pace)} · {h.total >= h.pace ? `+${fmt(h.total - h.pace)}` : `−${fmt(h.pace - h.total)}`}
            </span>
          </div>
        )}
      </div>
      <TableView
        headers={['Date', `Total (${unit})`, `Pace (${unit})`]}
        rows={points.filter((_, i) => i === lastI || i % 7 === 0).map((p) => [p.date, fmt(p.total), fmt(p.pace)])}
      />
    </figure>
  );
}

function TableView({ headers, rows, extra }: { headers: string[]; rows: string[][]; extra?: string }) {
  return (
    <details className="chart-table">
      <summary>Show as table</summary>
      <table>
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {extra && <p className="muted">{extra}</p>}
    </details>
  );
}

export function PaceMeter({ total, target, expected }: { total: number; target: number; expected: number }) {
  const pct = target > 0 ? Math.min(100, (total / target) * 100) : 0;
  const pacePct = target > 0 ? Math.min(100, (expected / target) * 100) : 0;
  return (
    <div className="pace-meter" role="img" aria-label={`${fmt(total)} of ${fmt(target)}; pace says ${fmt(expected)} by today`}>
      <div className="pace-fill" style={{ width: `${pct}%` }} />
      <div className="pace-marker" style={{ left: `${pacePct}%` }} title={`Pace today: ${fmt(expected)}`} />
    </div>
  );
}

export { shortDate };

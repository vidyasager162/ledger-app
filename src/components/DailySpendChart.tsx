import { useEffect, useMemo, useRef, useState } from 'react';
import { dayLabel, money, moneyCompact, todayISO } from '../format';

interface Props {
  daily: { date: string; debit: number }[];
  average: number;
}

const PAD = { top: 12, right: 4, bottom: 22, left: 40 };

/** Round the max up to a "nice" number so the axis ticks read cleanly. */
function niceMax(v: number) {
  if (v <= 0) return 100_00;
  const exp = Math.pow(10, Math.floor(Math.log10(v)));
  const f = v / exp;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nice * exp;
}

/**
 * Rendered at the container's real pixel width (not a scaled viewBox) so tick labels
 * stay legible on a 360px phone screen as well as on desktop.
 */
export function DailySpendChart({ daily, average }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(640);
  const [hover, setHover] = useState<number | null>(null);
  const today = todayISO();

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setW(Math.round(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Dismiss the tooltip when tapping anywhere outside the chart.
  useEffect(() => {
    if (hover === null) return;
    const off = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setHover(null);
    };
    document.addEventListener('pointerdown', off);
    return () => document.removeEventListener('pointerdown', off);
  }, [hover]);

  const H = W < 480 ? 160 : 200;
  const max = useMemo(() => niceMax(Math.max(...daily.map((d) => d.debit))), [daily]);
  const ticks = [0, max / 2, max];

  const innerW = Math.max(10, W - PAD.left - PAD.right);
  const innerH = H - PAD.top - PAD.bottom;
  const slot = innerW / daily.length;
  const gap = slot > 8 ? 2 : 1;
  const barW = Math.max(1, slot - gap);
  const y = (v: number) => PAD.top + innerH - (v / max) * innerH;
  const labelEvery = W < 400 ? 7 : 5;

  const hovered = hover !== null ? daily[hover] : null;
  const tipX = hover !== null ? Math.min(Math.max(PAD.left + (hover + 0.5) * slot, 56), W - 56) : 0;

  const pick = (clientX: number) => {
    const rect = wrapRef.current!.getBoundingClientRect();
    const i = Math.floor((clientX - rect.left - PAD.left) / slot);
    setHover(i >= 0 && i < daily.length ? i : null);
  };

  return (
    <div className="chart-wrap" ref={wrapRef}>
      <svg
        width={W}
        height={H}
        className="chart"
        role="img"
        aria-label="Daily spending bar chart"
        onPointerMove={(e) => pick(e.clientX)}
        onPointerDown={(e) => pick(e.clientX)}
        onPointerLeave={(e) => e.pointerType === 'mouse' && setHover(null)}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} className={t === 0 ? 'axis' : 'grid'} />
            <text x={PAD.left - 6} y={y(t)} className="tick" textAnchor="end" dominantBaseline="middle">
              {moneyCompact(t)}
            </text>
          </g>
        ))}

        {daily.map((d, i) => {
          const x = PAD.left + i * slot + gap / 2;
          const top = y(d.debit);
          const h = Math.max(0, y(0) - top);
          const r = Math.min(4, barW / 2, h);
          return (
            <g key={d.date}>
              {h > 0 && (
                <path
                  className={hover === i ? 'bar active' : d.date > today ? 'bar future' : 'bar'}
                  // rounded top corners, square at the baseline
                  d={`M${x},${y(0)} V${top + r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${y(0)} Z`}
                />
              )}
              {(i === 0 || (i + 1) % labelEvery === 0) && (
                <text x={x + barW / 2} y={H - 5} className="tick" textAnchor="middle">
                  {i + 1}
                </text>
              )}
            </g>
          );
        })}

        {average > 0 && <line x1={PAD.left} x2={W - PAD.right} y1={y(average)} y2={y(average)} className="avg-line" />}
      </svg>

      {hovered && (
        <div className="chart-tip" style={{ left: tipX }}>
          <div className="muted small">{dayLabel(hovered.date)}</div>
          <strong>{money(hovered.debit)}</strong>
        </div>
      )}
    </div>
  );
}

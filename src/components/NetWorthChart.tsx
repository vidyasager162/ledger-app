import { useEffect, useRef, useState } from 'react';
import type { NetWorthPoint } from '../types';
import { moneyCompact, monthLabel, signedMoney } from '../format';

const PAD = { top: 12, right: 12, bottom: 22, left: 52 };

/** Round tick values covering min..max. A line doesn't need to start at zero, so small changes stay visible. */
export function niceTicks(min: number, max: number): number[] {
  const span = max - min || Math.abs(max) || 100_00;
  const raw = span / 3;
  const exp = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * exp).find((s) => s >= raw)!;
  const first = Math.floor(min / step);
  const last = Math.max(Math.ceil(max / step), first + 1);
  return Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step);
}

/** Net worth at each month end. Drawn at the container's real width so labels stay readable on phones. */
export function NetWorthChart({ points }: { points: NetWorthPoint[] }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(320);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setW(Math.round(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (hover === null) return;
    const off = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setHover(null);
    };
    document.addEventListener('pointerdown', off);
    return () => document.removeEventListener('pointerdown', off);
  }, [hover]);

  const H = W < 480 ? 180 : 220;
  const values = points.map((p) => p.total);
  const ticks = niceTicks(Math.min(...values), Math.max(...values));
  const [lo, hi] = [ticks[0], ticks.at(-1)!];
  const innerW = Math.max(10, W - PAD.left - PAD.right);
  const innerH = H - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (i / (points.length - 1)) * innerW;
  const y = (v: number) => PAD.top + innerH - ((v - lo) / (hi - lo)) * innerH;
  const labelEvery = Math.ceil(points.length / Math.max(2, Math.floor(innerW / 56)));

  const pick = (clientX: number) => {
    const px = clientX - wrapRef.current!.getBoundingClientRect().left;
    const i = Math.round(((px - PAD.left) / innerW) * (points.length - 1));
    setHover(Math.min(points.length - 1, Math.max(0, i)));
  };

  const dot = hover ?? points.length - 1;
  const h = hover === null ? null : points[hover];

  return (
    <div className="chart-wrap" ref={wrapRef}>
      <svg
        width={W}
        height={H}
        className="chart"
        role="img"
        aria-label={`Net worth from ${signedMoney(values[0])} in ${monthLabel(points[0].month)} to ${signedMoney(values.at(-1)!)} now`}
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
        {points.map((p, i) =>
          // Count back from the latest month, so "now" is always labelled.
          (points.length - 1 - i) % labelEvery === 0 ? (
            <text key={p.month} x={x(i)} y={H - 5} className="tick" textAnchor={i === points.length - 1 ? 'end' : 'middle'}>
              {monthLabel(p.month, true)}
            </text>
          ) : null,
        )}
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={H - PAD.bottom} className="axis" />}
        <polyline className="line" points={points.map((p, i) => `${x(i)},${y(p.total)}`).join(' ')} />
        <circle className="dot" cx={x(dot)} cy={y(points[dot].total)} r={5} />
      </svg>

      {h && (
        <div className="chart-tip" style={{ left: Math.min(Math.max(x(hover!), 80), W - 80) }}>
          <div className="muted small">{monthLabel(h.month)}</div>
          <strong>{signedMoney(h.total)}</strong>
          <div className="muted small">
            Own {moneyCompact(h.assets)} · Owe {moneyCompact(h.debts)}
          </div>
        </div>
      )}
    </div>
  );
}

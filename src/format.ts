let currency = 'INR';
let fmt = makeFormatter(currency, 2);
let fmtShort = makeFormatter(currency, 0);

function makeFormatter(cur: string, digits: number) {
  return new Intl.NumberFormat(cur === 'INR' ? 'en-IN' : undefined, {
    style: 'currency',
    currency: cur,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function setCurrency(cur: string) {
  currency = cur;
  fmt = makeFormatter(cur, 2);
  fmtShort = makeFormatter(cur, 0);
}

export const getCurrency = () => currency;

/** Minor units → "₹1,234.50". Drops ".00" for whole amounts. */
export function money(minor: number, opts: { short?: boolean } = {}) {
  const major = minor / 100;
  if (opts.short || Number.isInteger(major)) return fmtShort.format(Math.round(major));
  return fmt.format(major);
}

/** Whole units with a proper minus sign, for totals that can go below zero. */
export const signedMoney = (v: number) => (v < 0 ? '−' : '') + money(Math.abs(v), { short: true });

/** Compact axis label: ₹1.2k, ₹15k, ₹1.5L for INR. */
export function moneyCompact(minor: number): string {
  if (minor < 0) return `−${moneyCompact(-minor)}`;
  const major = minor / 100;
  const sym = fmtShort.formatToParts(0).find((p) => p.type === 'currency')?.value ?? '';
  if (currency === 'INR' && major >= 10000000) return `${sym}${+(major / 10000000).toFixed(2)}Cr`;
  if (currency === 'INR' && major >= 100000) return `${sym}${+(major / 100000).toFixed(1)}L`;
  if (currency !== 'INR' && major >= 1000000) return `${sym}${+(major / 1000000).toFixed(2)}M`;
  if (major >= 1000) return `${sym}${+(major / 1000).toFixed(1)}k`;
  return `${sym}${Math.round(major)}`;
}

/**
 * Parse what the user typed into minor units. Accepts "250", "250.5", "1,200",
 * and simple sums like "120+45.5-10" for splitting/adding up receipts.
 */
export function parseAmount(input: string): number | null {
  const s = input.replace(/[,\s]/g, '');
  if (!/^[+-]?\d*\.?\d+([+-]\d*\.?\d+)*$/.test(s)) return null;
  const total = (s.match(/[+-]?\d*\.?\d+/g) ?? []).reduce((a, n) => a + parseFloat(n), 0);
  const minor = Math.round(total * 100);
  return minor > 0 ? minor : null;
}

/** Like parseAmount, but zero is a valid balance (a loan that's paid off). */
export const parseBalance = (input: string) => (/^0+(\.0*)?$/.test(input.trim()) ? 0 : parseAmount(input));

export const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const currentMonth = () => todayISO().slice(0, 7);

export function shiftMonth(month: string, delta: number) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function monthLabel(month: string, short = false) {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, short ? { month: 'short', year: '2-digit' } : { month: 'long', year: 'numeric' });
}

export function dayLabel(date: string) {
  const today = todayISO();
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const yest = new Date();
  yest.setDate(yest.getDate() - 1);
  if (date === today) return 'Today';
  if (dt.toDateString() === yest.toDateString()) return 'Yesterday';
  return dt.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}

/** "today", "3 Dec", or "3 Dec 2025" for another year. */
export function dateLabel(date: string) {
  const today = todayISO();
  if (date === today) return 'today';
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(date.slice(0, 4) !== today.slice(0, 4) ? { year: 'numeric' as const } : {}),
  });
}

/** For dates ahead: "today", "tomorrow", "2 Jan", or "2 Jan 2028" when it's far off. */
export function futureLabel(date: string) {
  const [y, m, d] = date.split('-').map(Number);
  const [ty, tm, td] = todayISO().split('-').map(Number);
  const days = Math.round((Date.UTC(y, m - 1, d) - Date.UTC(ty, tm - 1, td)) / 86_400_000);
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(days > 300 ? { year: 'numeric' as const } : {}),
  });
}

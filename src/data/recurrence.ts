// Pure date maths for recurring transactions. Dates are YYYY-MM-DD strings, computed in UTC
// so time zones and daylight saving never shift a day.

import type { Frequency, RecurringRule } from '../types';

const MONTH_STEP: Record<Exclude<Frequency, 'weekly'>, number> = { monthly: 1, quarterly: 3, yearly: 12 };

const iso = (y: number, m0: number, d: number) => new Date(Date.UTC(y, m0, d)).toISOString().slice(0, 10);
const parts = (date: string) => date.split('-').map(Number) as [number, number, number];

export function isRealDate(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const [y, m, d] = parts(date);
  return iso(y, m - 1, d) === date;
}

export function addDays(date: string, n: number) {
  const [y, m, d] = parts(date);
  return iso(y, m - 1, d + n);
}

/** The nth occurrence. Always counted from the anchor, so 31 Jan gives 28 Feb and then 31 Mar. */
function nth(anchor: string, frequency: Frequency, n: number) {
  return frequency === 'weekly' ? addDays(anchor, 7 * n) : monthsAfter(anchor, n * MONTH_STEP[frequency]);
}

/** Same day `n` months on, or that month's last day if it's shorter. */
export function monthsAfter(anchor: string, n: number) {
  const [y, m, d] = parts(anchor);
  const lastDay = new Date(Date.UTC(y, m + n, 0)).getUTCDate();
  return iso(y, m - 1 + n, Math.min(d, lastDay));
}

type Schedule = Pick<RecurringRule, 'startDate' | 'frequency' | 'endDate'>;

/** Occurrences from `from` to `to`, both inclusive. */
export function occurrences(s: Schedule, from: string, to: string): string[] {
  const out: string[] = [];
  const last = s.endDate && s.endDate < to ? s.endDate : to;
  for (let n = 0; n < 20_000; n++) {
    const date = nth(s.startDate, s.frequency, n);
    if (date > last) break;
    if (date >= from) out.push(date);
  }
  return out;
}

/**
 * Which period an occurrence belongs to: a week (its Monday), a month, or a year. A rule posts at most
 * once per period, so moving rent from the 5th to the 10th never charges the same month twice.
 */
function periodKey(date: string, frequency: Frequency) {
  if (frequency === 'yearly') return date.slice(0, 4);
  if (frequency !== 'weekly') return date.slice(0, 7);
  const [y, m, d] = parts(date);
  const sinceMonday = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
  return addDays(date, -sinceMonday);
}

const PREFIX = 'rec:';

/** Same rule + same period = same id on every device, so two devices can't add it twice. */
export const occurrenceId = (ruleId: string, date: string, frequency: Frequency) =>
  `${PREFIX}${ruleId}:${periodKey(date, frequency)}`;

export const isRecurringTxnId = (id: string) => id.startsWith(PREFIX);
/** Added on a schedule: by a recurring rule or an EMI plan. */
export const isScheduledTxnId = (id: string) => /^(rec|emi):/.test(id);

/** Average cost per month in minor units, for comparing weekly and yearly items. */
export function monthlyEquivalent(amount: number, frequency: Frequency) {
  if (frequency === 'weekly') return Math.round((amount * 52) / 12);
  return Math.round(amount / MONTH_STEP[frequency]);
}

function ordinal(n: number) {
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${suffix}`;
}

export function describeSchedule(startDate: string, frequency: Frequency) {
  const [y, m, d] = parts(startDate);
  const local = new Date(y, m - 1, d);
  if (frequency === 'weekly') return `Every ${local.toLocaleDateString(undefined, { weekday: 'long' })}`;
  if (frequency === 'yearly') return `Every year on ${local.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;
  const day = d > 28 ? `${ordinal(d)} (or last day)` : ordinal(d);
  return `${frequency === 'monthly' ? 'Every month' : 'Every 3 months'} on the ${day}`;
}

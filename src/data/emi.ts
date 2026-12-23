// Pure maths for credit card EMIs. Amounts are integer minor units; every instalment is rounded
// to the paisa and the last one absorbs the rounding, so the parts always add up exactly.

import type { EmiInput, EmiItem, EmiPlan, EmiSchedule, Instalment } from '../types';
import { monthsAfter } from './recurrence';

const PREFIX = 'emi:';
/** Same plan + same instalment = same id on every device, so two devices can't add it twice. */
export const emiTxnId = (planId: string, part: number | 'fee' | 'close') => `${PREFIX}${planId}:${part}`;
export const isEmiTxnId = (id: string) => id.startsWith(PREFIX);

/** What `months` equal payments of `emi` are worth today at monthly rate `i`. */
const presentValue = (emi: number, i: number, months: number) => (i === 0 ? emi * months : (emi * (1 - (1 + i) ** -months)) / i);

type Terms = Pick<EmiInput, 'principal' | 'rateType' | 'annualRate' | 'months' | 'gstRate' | 'fee' | 'firstDate'>;

/**
 * reducing: interest each month on what's still owed (how card statements work it out).
 * flat:     interest on the full amount for the whole period, spread evenly.
 * no_cost:  the EMIs add up to the price. The seller's discount covers the interest, so the bank lends
 *           less than the price, but it still charges interest inside each EMI and you pay GST on that.
 */
export function emiSchedule(p: Terms): EmiSchedule {
  const { months: n } = p;
  const i = p.annualRate / 1200;
  const gstOn = (v: number) => Math.round((v * p.gstRate) / 100);
  const flatInterest = p.rateType === 'flat' ? Math.round((p.principal * p.annualRate * n) / 1200) : 0;

  const emi = Math.round(
    p.rateType === 'reducing' ? p.principal / presentValue(1, i, n) : (p.principal + flatInterest) / n,
  );

  // No-cost fixes the payments, not the loan: work back from the last payment to what must be owed before each one.
  const owed = [0];
  if (p.rateType === 'no_cost')
    for (let k = n; k >= 1; k--) owed.unshift(Math.round((owed[0] + (k === n ? p.principal - emi * (n - 1) : emi)) / (1 + i)));
  const loan = p.rateType === 'no_cost' ? owed[0] : p.principal;

  const instalments: Instalment[] = [];
  let balance = loan;
  let interestLeft = flatInterest;
  for (let k = 1; k <= n; k++) {
    const last = k === n;
    let interest: number;
    let principal: number;
    if (p.rateType === 'no_cost') {
      principal = balance - owed[k];
      interest = (last ? p.principal - emi * (n - 1) : emi) - principal;
    } else if (p.rateType === 'flat') {
      interest = last ? interestLeft : Math.min(interestLeft, Math.round(flatInterest / n));
      principal = last ? balance : Math.min(balance, emi - interest);
    } else {
      interest = Math.round(balance * i);
      principal = last ? balance : Math.min(balance, emi - interest);
    }
    balance -= principal;
    interestLeft -= interest;
    const gst = gstOn(interest);
    instalments.push({ n: k, date: monthsAfter(p.firstDate, k - 1), principal, interest, gst, total: principal + interest + gst, balance });
  }

  const sum = (key: 'interest' | 'gst' | 'total') => instalments.reduce((a, x) => a + x[key], 0);
  const feeGst = gstOn(p.fee);
  const total = sum('total') + p.fee + feeGst;
  return {
    emi,
    loan,
    instalments,
    interest: sum('interest'),
    interestGst: sum('gst'),
    fee: p.fee,
    feeGst,
    total,
    extra: total - p.principal,
    effectiveRate: yearlyRate(p.principal, instalments.map((x, k) => x.total + (k === 0 ? p.fee + feeGst : 0))),
    reducingEquivalent: p.rateType === 'flat' ? yearlyRate(p.principal, instalments.map((x) => x.principal + x.interest)) : null,
  };
}

/** The reducing-balance rate (% a year) at which these monthly payments repay `amount`. */
function yearlyRate(amount: number, payments: number[]) {
  const worth = (i: number) => payments.reduce((a, v, k) => a + v / (1 + i) ** (k + 1), 0);
  if (worth(0) <= amount) return 0;
  let lo = 0;
  let hi = 1;
  while (worth(hi) > amount && hi < 1000) hi *= 2;
  for (let step = 0; step < 60; step++) {
    const mid = (lo + hi) / 2;
    if (worth(mid) > amount) lo = mid;
    else hi = mid;
  }
  return lo * 1200;
}

/** Where a plan stands on `today`, by its schedule. */
export function emiProgress(plan: EmiPlan, today: string): EmiItem {
  const schedule = emiSchedule(plan);
  const until = plan.closedOn && plan.closedOn < today ? plan.closedOn : today;
  const done = schedule.instalments.filter((x) => x.date <= until);
  const ahead = plan.closedOn ? [] : schedule.instalments.slice(done.length);
  return {
    ...plan,
    schedule,
    paidCount: done.length,
    next: ahead[0] ?? null,
    outstanding: plan.closedOn ? 0 : (done.at(-1)?.balance ?? schedule.loan),
    remaining: ahead.reduce((a, x) => a + x.total, 0),
  };
}

/** Principal still owed on a date: what closing early costs before the bank's charges. */
export const outstandingOn = (s: EmiSchedule, date: string) => s.instalments.filter((x) => x.date <= date).at(-1)?.balance ?? s.loan;

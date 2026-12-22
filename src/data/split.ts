// Sharing a transaction. `amount` on a transaction is always the full amount that moved;
// a split lists what the OTHER people's shares are. Your share is whatever is left, so the
// parts always add up exactly.

import type { Split, SplitPerson } from '../types';

type Shareable = { amount: number; split?: Split };

export const othersShare = (t: Shareable) => t.split?.people.reduce((a, p) => a + p.amount, 0) ?? 0;

/** What this transaction really cost (or earned) you. Every total and budget uses this. */
export const myShare = (t: Shareable) => t.amount - othersShare(t);

/** One person's part of an equal split among `others` people and you. Leftover paise stay with you. */
export const equalPart = (amount: number, others: number) => Math.floor(amount / (others + 1));

export const personLabel = (p: { name: string }, index: number) => p.name || `Person ${index + 1}`;

/** Clean and check a split against its transaction amount. Throws a message fit to show the user. */
export function normalizeSplit(split: Split | undefined, amount: number): Split | undefined {
  if (!split || !split.people.length) return undefined;
  const equal = split.mode === 'equal';
  const people: SplitPerson[] = split.people.map((p) => ({
    name: p.name.trim().slice(0, 40),
    amount: equal ? equalPart(amount, split.people.length) : p.amount,
  }));
  if (people.some((p) => !Number.isInteger(p.amount) || p.amount <= 0))
    throw new Error(equal ? 'The amount is too small to split that many ways' : 'Enter an amount for each person');
  if (people.reduce((a, p) => a + p.amount, 0) > amount) throw new Error('The shares add up to more than the total');
  return { mode: equal ? 'equal' : 'custom', people };
}

/** For data read from the repo: a split that doesn't make sense is ignored rather than trusted. */
export function parseSplit(raw: any, amount: number): Split | undefined {
  if (!raw || !Array.isArray(raw.people) || (raw.mode !== 'equal' && raw.mode !== 'custom')) return undefined;
  try {
    return normalizeSplit(
      { mode: raw.mode, people: raw.people.map((p: any) => ({ name: typeof p?.name === 'string' ? p.name : '', amount: p?.amount })) },
      amount,
    );
  } catch {
    return undefined;
  }
}

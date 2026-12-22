// Net worth = everything you own minus everything you owe, from balances you enter yourself.
// Transactions never change it: balances are the truth, so a forgotten expense can't make it drift.

import { ACCOUNT_KINDS, type Account, type AccountItem, type Balance, type NetWorth, type NetWorthPoint } from '../types';
import { shiftMonth } from '../format';

export const isDebt = (a: Pick<Account, 'kind'>) => ACCOUNT_KINDS[a.kind].debt;

/** One balance per account per day, so recording twice on a day corrects the first. */
export const balanceId = (accountId: string, date: string) => `${accountId}:${date}`;

function pointAt(accounts: AccountItem[], month: string, cutoff: string): NetWorthPoint {
  let assets = 0;
  let debts = 0;
  for (const a of accounts) {
    // The latest balance on or before the cutoff still holds until a newer one replaces it.
    const b = a.history.find((h) => h.date <= cutoff);
    if (!b) continue;
    if (isDebt(a)) debts += b.amount;
    else assets += b.amount;
  }
  return { month, assets, debts, total: assets - debts };
}

export function computeNetWorth(accounts: Account[], balances: Balance[], today: string): NetWorth {
  const items: AccountItem[] = accounts.map((a) => ({
    ...a,
    history: balances.filter((b) => b.accountId === a.id).sort((x, y) => y.date.localeCompare(x.date)),
  }));
  items.sort(
    (a, b) =>
      Number(isDebt(a)) - Number(isDebt(b)) ||
      (b.history[0]?.amount ?? 0) - (a.history[0]?.amount ?? 0) ||
      a.name.localeCompare(b.name),
  );

  const dates = items.flatMap((a) => a.history.map((h) => h.date)).sort();
  const history: NetWorthPoint[] = [];
  if (dates.length) {
    const thisMonth = today.slice(0, 7);
    for (let m = dates[0].slice(0, 7); m <= thisMonth; m = shiftMonth(m, 1)) history.push(pointAt(items, m, `${m}-31`));
  }
  return { accounts: items, history, lastUpdated: dates.at(-1) ?? null };
}

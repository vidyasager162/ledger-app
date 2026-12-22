// Who owes whom, worked out from shared transactions and recorded payments. Nothing here is stored,
// so editing or deleting a shared transaction always corrects the balance.

import type { PeopleSummary, PersonBalance, Settlement, Transaction } from '../types';

export const personKey = (name: string) => name.trim().toLowerCase();

export function computePeople(txns: Transaction[], settlements: Settlement[], today: string): PeopleSummary {
  const people = new Map<string, PersonBalance>();
  // Spelling can vary ("asha", "Asha"). Show the newest one from a shared transaction, the same on every device.
  const spelling = new Map<string, string>();
  let unnamed = 0;
  const add = (name: string, entry: PersonBalance['entries'][number]) => {
    const key = personKey(name);
    if (!people.has(key)) people.set(key, { key, name: name.trim(), balance: 0, entries: [] });
    const p = people.get(key)!;
    // Sorts by source, then date; on a tie the capitalised form wins.
    const rank = `${entry.payment ? 0 : 1}${entry.date}`;
    const best = spelling.get(key);
    if (!best || rank > best || (rank === best && name.trim() < p.name)) {
      spelling.set(key, rank);
      p.name = name.trim();
    }
    p.balance += entry.amount;
    p.entries.push(entry);
  };

  for (const t of txns) {
    if (t.date > today) continue;
    // You paid a shared bill: they owe you. You received shared money: you owe them.
    const sign = t.type === 'debit' ? 1 : -1;
    for (const p of t.split?.people ?? []) {
      if (!p.name.trim()) unnamed += sign * p.amount;
      else add(p.name, { id: t.id, date: t.date, label: t.name, amount: sign * p.amount, payment: false });
    }
  }
  for (const s of settlements)
    add(s.person, {
      id: s.id,
      date: s.date,
      label: s.direction === 'in' ? 'Paid you' : 'You paid',
      amount: s.direction === 'in' ? -s.amount : s.amount,
      payment: true,
    });

  const list = [...people.values()];
  for (const p of list) p.entries.sort((a, b) => b.date.localeCompare(a.date) || Number(b.payment) - Number(a.payment));
  list.sort((a, b) => Math.abs(b.balance) - Math.abs(a.balance) || a.name.localeCompare(b.name));
  return { people: list, unnamed };
}

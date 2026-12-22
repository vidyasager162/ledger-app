import { useEffect, useState } from 'react';
import type { Category, RecurringItem } from '../types';
import { api } from '../api';
import { myShare } from '../data/split';
import { describeSchedule, monthlyEquivalent } from '../data/recurrence';
import { futureLabel, money, todayISO } from '../format';

interface Props {
  version: number;
  categories: Category[];
  onEdit: (r: RecurringItem) => void;
  onAdd: () => void;
}

function status(r: RecurringItem) {
  if (r.paused) return 'Paused';
  if (r.nextDate) return `Next ${futureLabel(r.nextDate)}`;
  return r.endDate && r.endDate <= todayISO() ? 'Ended' : 'No more dates';
}

export function RecurringView({ version, categories, onEdit, onAdd }: Props) {
  const [items, setItems] = useState<RecurringItem[] | null>(null);
  useEffect(() => {
    let live = true;
    api.recurring().then((r) => live && setItems(r));
    return () => {
      live = false;
    };
  }, [version]);

  if (!items) return <div className="loading">Loading…</div>;

  if (items.length === 0) {
    return (
      <div className="empty big">
        <h2>Nothing repeats yet</h2>
        <p>Set up rent, subscriptions, SIPs or salary once, and Ledger adds each one on the day it’s due.</p>
        <button className="btn primary" onClick={onAdd}>
          Add a recurring transaction
        </button>
      </div>
    );
  }

  const active = items.filter((r) => r.nextDate);
  const perMonth = (type: 'debit' | 'credit') =>
    active.filter((r) => r.type === type).reduce((a, r) => a + monthlyEquivalent(myShare(r), r.frequency), 0);
  const uneven = active.some((r) => r.frequency !== 'monthly');
  const shared = active.some((r) => r.split);
  const catName = new Map(categories.map((c) => [c.id, c.name]));

  return (
    <section>
      <div className="tiles rec-tiles">
        <div className="tile">
          <div className="tile-label">Going out per month</div>
          <div className="tile-value">{money(perMonth('debit'), { short: true })}</div>
        </div>
        <div className="tile">
          <div className="tile-label">Coming in per month</div>
          <div className="tile-value">{money(perMonth('credit'), { short: true })}</div>
        </div>
      </div>
      {(uneven || shared) && (
        <p className="muted small rec-note">
          {uneven && 'Weekly, 3-monthly and yearly items are averaged per month. '}
          {shared && 'Shared items count only your share.'}
        </p>
      )}

      <ul className="txn-list">
        {items.map((r) => (
          <li key={r.id} className={r.nextDate ? 'txn' : 'txn inactive'}>
            <button className="txn-main" onClick={() => onEdit(r)} title="Edit">
              <span className="txn-name">{r.name}</span>
              <span className="txn-meta">
                {describeSchedule(r.startDate, r.frequency)} · {catName.get(r.categoryId) ?? 'Unknown'}
              </span>
              <span className="txn-meta rec-next">{status(r)}</span>
            </button>
            <span className={r.type === 'credit' ? 'txn-amount pos' : 'txn-amount'}>
              {r.type === 'credit' ? '+' : '−'}
              {money(myShare(r))}
              {r.split && (
                <small className="of-total">
                  of {money(r.amount)}, {r.split.people.length + 1} people
                </small>
              )}
            </span>
          </li>
        ))}
      </ul>
      <p className="muted small rec-note">
        Entries are added when you open Ledger, dated on the day they were due.
      </p>
    </section>
  );
}

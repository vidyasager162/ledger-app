import { useEffect, useState } from 'react';
import type { Category, EmiItem, RecurringItem, Transaction } from '../types';
import { api } from '../api';
import { myShare } from '../data/split';
import { describeSchedule, monthlyEquivalent } from '../data/recurrence';
import { futureLabel, money, todayISO } from '../format';
import { EmiCard } from './EmiCard';
import type { ToastMsg } from './Toast';

interface Props {
  version: number;
  categories: Category[];
  onEdit: (r: RecurringItem) => void;
  onAdd: () => void;
  notify: (m: ToastMsg) => void;
  onEmiSaved: (name: string, isNew: boolean, posted: Transaction[]) => void;
}

function status(r: RecurringItem) {
  if (r.paused) return 'Paused';
  if (r.nextDate) return `Next ${futureLabel(r.nextDate)}`;
  return r.endDate && r.endDate <= todayISO() ? 'Ended' : 'No more dates';
}

export function RecurringView({ version, categories, onEdit, onAdd, notify, onEmiSaved }: Props) {
  const [items, setItems] = useState<RecurringItem[] | null>(null);
  const [emis, setEmis] = useState<EmiItem[]>([]);
  useEffect(() => {
    let live = true;
    Promise.all([api.recurring(), api.emis()]).then(([r, e]) => {
      if (!live) return;
      setItems(r);
      setEmis(e);
    });
    return () => {
      live = false;
    };
  }, [version]);

  if (!items) return <div className="loading">Loading…</div>;

  const emiCard = <EmiCard items={emis} categories={categories} notify={notify} onPosted={onEmiSaved} />;

  if (items.length === 0 && emis.length === 0) {
    return (
      <section className="dash">
      <div className="empty big">
        <h2>Nothing repeats yet</h2>
        <p>Set up rent, subscriptions, SIPs or salary once, and Ledger adds each one on the day it’s due.</p>
        <button className="btn primary" onClick={onAdd}>
          Add a recurring transaction
        </button>
      </div>
      {emiCard}
      </section>
    );
  }

  const active = items.filter((r) => r.nextDate);
  const perMonth = (type: 'debit' | 'credit') =>
    active.filter((r) => r.type === type).reduce((a, r) => a + monthlyEquivalent(myShare(r), r.frequency), 0);
  const emiPerMonth = emis.reduce((a, e) => a + (e.next?.total ?? 0), 0);
  const uneven = active.some((r) => r.frequency !== 'monthly');
  const shared = active.some((r) => r.split);
  const catName = new Map(categories.map((c) => [c.id, c.name]));

  return (
    <section>
      <div className="tiles rec-tiles">
        <div className="tile">
          <div className="tile-label">Going out per month</div>
          <div className="tile-value">{money(perMonth('debit') + emiPerMonth, { short: true })}</div>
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

      {items.length > 0 && (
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
      )}
      {emiCard}
      <p className="muted small rec-note">
        Entries and EMIs are added when you open Ledger, dated on the day they were due.
      </p>
    </section>
  );
}

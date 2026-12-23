import { useState, type ReactNode } from 'react';
import type { BillView, Transaction } from '../types';
import { dateLabel, money } from '../format';
import { myShare } from '../data/split';

interface Props {
  bill: BillView;
  renderItem: (t: Transaction) => ReactNode;
  onEdit: (b: BillView) => void;
  onEditItem: (t: Transaction) => void;
}

/** One line for the whole bill; tap to see what's on it. */
export function BillRow({ bill: b, renderItem, onEdit, onEditItem }: Props) {
  const [open, setOpen] = useState(false);
  const count = b.items.length + b.linked.length;
  const missing = b.total === null ? 0 : b.total - b.sum;
  const amount = b.total ?? b.sum;
  const yours = b.items.reduce((a, t) => a + (t.type === 'debit' ? myShare(t) : -myShare(t)), 0);

  return (
    <li className={open ? 'bill open' : 'bill'}>
      <div className="txn">
        <button className="txn-main" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          <span className="txn-name">{b.name}</span>
          <span className="txn-meta">
            Credit card bill · {count} item{count === 1 ? '' : 's'}
            <span className="bill-arrow" aria-hidden>
              ›
            </span>
          </span>
          {missing !== 0 && (
            <span className="txn-meta bill-missing">
              ⚠ {missing > 0 ? `${money(missing)} not itemised, so not counted` : `Items are ${money(-missing)} more than the bill`}
            </span>
          )}
        </button>
        <span className="txn-amount">
          {amount < 0 ? '+' : '−'}
          {money(Math.abs(amount))}
          {yours !== amount && <small className="of-total">{yours < 0 ? '−' : ''}{money(Math.abs(yours))} counted here</small>}
        </span>
      </div>
      {open && (
        <div className="bill-body">
          <ul>
            {b.items.map(renderItem)}
            {b.linked.map((t) => (
              <li key={t.id} className="txn">
                <button className="txn-main" onClick={() => onEditItem(t)} title="Edit">
                  <span className="txn-name">{t.name}</span>
                  <span className="txn-meta">Logged separately, counted on {dateLabel(t.date)}</span>
                </button>
                <span className="txn-amount muted">
                  {t.type === 'credit' ? '+' : '−'}
                  {money(t.amount)}
                </span>
              </li>
            ))}
          </ul>
          <button type="button" className="btn bill-edit" onClick={() => onEdit(b)}>
            Edit bill
          </button>
        </div>
      )}
    </li>
  );
}

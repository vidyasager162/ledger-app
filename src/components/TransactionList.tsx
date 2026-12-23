import { useEffect, useMemo, useState } from 'react';
import {
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABELS,
  type Category,
  type PaymentMethod,
  type Transaction,
  type TxnType,
} from '../types';
import { api } from '../api';
import { dayLabel, money } from '../format';
import { exportCsv } from '../download';
import { isSaving } from '../data/budget';
import { myShare, othersShare } from '../data/split';
import { isScheduledTxnId } from '../data/recurrence';

interface Props {
  month: string;
  version: number;
  categories: Category[];
  onEdit: (t: Transaction) => void;
  onDelete: (t: Transaction) => void;
  onAdd: () => void;
}

export function TransactionList({ month, version, categories, onEdit, onDelete, onAdd }: Props) {
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [type, setType] = useState<TxnType | ''>('');
  const [categoryId, setCategoryId] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod | ''>('');
  const [allTime, setAllTime] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [rows, setRows] = useState<Transaction[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q.trim()), 200);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    let live = true;
    api
      .transactions({ month: allTime ? undefined : month, type, categoryId, paymentMethod, q: debouncedQ })
      .then((r) => live && (setRows(r), setError(null)))
      .catch((e) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [month, allTime, type, categoryId, paymentMethod, debouncedQ, version]);

  const catName = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories]);

  const saving = useMemo(() => new Set(categories.filter(isSaving).map((c) => c.id)), [categories]);

  const groups = useMemo(() => {
    const g = new Map<string, Transaction[]>();
    for (const r of rows ?? []) {
      if (!g.has(r.date)) g.set(r.date, []);
      g.get(r.date)!.push(r);
    }
    return [...g.entries()];
  }, [rows]);

  const totals = useMemo(() => {
    let out = 0;
    let inn = 0;
    let others = 0;
    let invested = 0;
    for (const r of rows ?? []) {
      if (r.type === 'credit') inn += myShare(r);
      else {
        others += othersShare(r);
        if (saving.has(r.categoryId)) invested += myShare(r);
        else out += myShare(r);
      }
    }
    return { out, inn, others, invested };
  }, [rows, saving]);

  const activeFilters = [type, categoryId, paymentMethod, allTime].filter(Boolean).length;
  const filtered = Boolean(q || type || categoryId || paymentMethod);
  const visibleCats = categories.filter((c) => !type || c.kind === (type === 'debit' ? 'expense' : 'income'));

  return (
    <section>
      <div className="filters">
        <input
          className="search"
          type="search"
          placeholder="Search name, notes, tags…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Search transactions"
        />
        <button
          type="button"
          className={activeFilters ? 'btn filter-toggle has-active' : 'btn filter-toggle'}
          aria-expanded={filtersOpen}
          onClick={() => setFiltersOpen((o) => !o)}
        >
          Filters{activeFilters ? ` · ${activeFilters}` : ''}
        </button>
        <div className={filtersOpen ? 'filter-panel open' : 'filter-panel'}>
        <select value={type} onChange={(e) => setType(e.target.value as TxnType | '')} aria-label="Type">
          <option value="">All types</option>
          <option value="debit">Debits</option>
          <option value="credit">Credits</option>
        </select>
        <select
          value={categoryId}
          onChange={(e) => setCategoryId(e.target.value)}
          aria-label="Category"
        >
          <option value="">All categories</option>
          {visibleCats.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <select
          value={paymentMethod}
          onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod | '')}
          aria-label="Payment method"
        >
          <option value="">Any method</option>
          {PAYMENT_METHODS.map((m) => (
            <option key={m} value={m}>
              {PAYMENT_METHOD_LABELS[m]}
            </option>
          ))}
        </select>
        <label className="check">
          <input type="checkbox" checked={allTime} onChange={(e) => setAllTime(e.target.checked)} /> All months
        </label>
        {activeFilters > 0 && (
          <button
            type="button"
            className="link-btn clear-filters"
            onClick={() => {
              setType('');
              setCategoryId('');
              setPaymentMethod('');
              setAllTime(false);
            }}
          >
            Clear
          </button>
        )}
        <button type="button" className="btn ghost export" onClick={exportCsv}>
          Export CSV
        </button>
        </div>
      </div>

      {rows && rows.length > 0 && (
        <div className="list-summary">
          <span>{rows.length === 1 ? '1 transaction' : `${rows.length} transactions`}</span>
          <span>
            Spent <strong>{money(totals.out)}</strong>
          </span>
          {totals.invested > 0 && (
            <span>
              Invested <strong>{money(totals.invested)}</strong>
            </span>
          )}
          <span>
            In <strong className="pos">{money(totals.inn)}</strong>
          </span>
          {totals.others > 0 && <span>Paid for others {money(totals.others)}</span>}
        </div>
      )}

      {error && <p className="form-error">{error}</p>}

      {rows && rows.length === 0 && (
        <div className="empty">
          {filtered ? (
            <p>No transactions match these filters.</p>
          ) : (
            <>
              <p>Nothing logged {allTime ? 'yet' : 'this month'}.</p>
              <button className="btn primary" onClick={onAdd}>
                Log your first transaction
              </button>
            </>
          )}
        </div>
      )}

      <div className="day-groups">
        {groups.map(([date, items]) => {
          const dayOut = items.filter((i) => i.type === 'debit' && !saving.has(i.categoryId)).reduce((a, i) => a + myShare(i), 0);
          return (
            <div key={date} className="day-group">
              <div className="day-head">
                <span>{dayLabel(date)}</span>
                {dayOut > 0 && <span className="muted">spent {money(dayOut)}</span>}
              </div>
              <ul className="txn-list">
                {items.map((t) => (
                  <li key={t.id} className="txn">
                    <button className="txn-main" onClick={() => onEdit(t)} title="Edit">
                      <span className="txn-name">{t.name}</span>
                      <span className="txn-meta">
                        {catName.get(t.categoryId) ?? 'Unknown'} · {PAYMENT_METHOD_LABELS[t.paymentMethod]}
                        {isScheduledTxnId(t.id) && (
                          <span title="Recurring" role="img" aria-label="Recurring">
                            ↻
                          </span>
                        )}
                        {t.necessity && <span className={`pill ${t.necessity}`}>{t.necessity}</span>}
                        {t.tags.map((tag) => (
                          <span key={tag} className="tag">
                            #{tag}
                          </span>
                        ))}
                      </span>
                      {t.notes && <span className="txn-notes">{t.notes}</span>}
                    </button>
                    <span className={t.type === 'credit' ? 'txn-amount pos' : 'txn-amount'}>
                      {t.type === 'credit' ? '+' : '−'}
                      {money(myShare(t))}
                      {t.split && (
                        <small className="of-total">
                          of {money(t.amount)}, {t.split.people.length + 1} people
                        </small>
                      )}
                    </span>
                    <button
                      className="icon-btn danger"
                      aria-label={`Delete ${t.name}`}
                      title="Delete"
                      onClick={() => onDelete(t)}
                    >
                      🗑
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </section>
  );
}

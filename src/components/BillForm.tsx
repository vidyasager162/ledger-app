import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { BillView, Category, Necessity, Transaction } from '../types';
import { api, type Suggestion } from '../api';
import { dateLabel, money, parseAmount, todayISO } from '../format';
import { Sheet } from './Sheet';

interface Props {
  initial: BillView | null;
  categories: Category[];
  onClose: () => void;
  onSaved: (name: string, isNew: boolean) => void;
  onDelete: (b: BillView) => void;
}

interface Row {
  key: number;
  id: string | null;
  name: string;
  amountText: string;
  categoryId: string;
  necessity: Necessity | null;
  /** Shared with this many people; kept as is when the bill is saved. */
  sharedWith: number;
}

let nextKey = 0;
const blankRow = (over: Partial<Row> = {}): Row => ({
  key: nextKey++,
  id: null,
  name: '',
  amountText: '',
  categoryId: '',
  necessity: null,
  sharedWith: 0,
  ...over,
});
const toRow = (t: Transaction) =>
  blankRow({
    id: t.id,
    name: t.name,
    amountText: String(t.amount / 100),
    categoryId: t.categoryId,
    necessity: t.necessity,
    sharedWith: t.split?.people.length ?? 0,
  });
const isBlank = (r: Row) => !r.name.trim() && !r.amountText.trim();

export function BillForm({ initial, categories, onClose, onSaved, onDelete }: Props) {
  const [name, setName] = useState(initial?.name ?? '');
  const [date, setDate] = useState(initial?.date ?? todayISO());
  const [totalText, setTotalText] = useState(initial?.total ? String(initial.total / 100) : '');
  const [rows, setRows] = useState<Row[]>(() => (initial?.items.length ? initial.items.map(toRow) : [blankRow()]));
  const [linked, setLinked] = useState<Set<string>>(() => new Set(initial?.linked.map((t) => t.id)));
  const [candidates, setCandidates] = useState<Transaction[]>([]);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [names, setNames] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [leaving, setLeaving] = useState(false);
  /** The row whose name should take focus once it's on screen. */
  const focusKey = useRef<number | null>(null);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    api.suggestions().then(setSuggestions);
    api.bills().then((all) => {
      const used = [...new Set(all.map((b) => b.name))];
      setNames(used);
      // Most people have one card, so start with the last one used.
      if (!initial && used[0]) setName((n) => n || used[0]);
    });
  }, [initial]);

  useEffect(() => {
    let live = true;
    api.billCandidates(date, initial?.id ?? null).then((c) => live && setCandidates(c));
    return () => {
      live = false;
    };
  }, [date, initial]);

  useEffect(() => {
    if (focusKey.current === null) return;
    list.current?.querySelector<HTMLInputElement>(`[data-row="${focusKey.current}"] .bill-name`)?.focus();
    focusKey.current = null;
  }, [rows]);

  const kindOf = new Map(categories.map((c) => [c.id, c.kind]));
  const update = (key: number, patch: Partial<Row>) => {
    setDirty(true);
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  };
  const addRow = (over: Partial<Row> = {}) => {
    const row = blankRow(over);
    focusKey.current = row.key;
    setDirty(true);
    setRows((rs) => [...rs, row]);
  };

  const onName = (r: Row, value: string) => {
    // A name you've used before fills in its usual category.
    const match = r.categoryId ? undefined : suggestions.find((s) => s.name.toLowerCase() === value.trim().toLowerCase());
    update(r.key, { name: value, ...(match ? { categoryId: match.categoryId, necessity: match.necessity } : {}) });
  };

  // Enter moves on instead of saving a half-typed bill: name → amount → next item.
  const onEnter = (e: KeyboardEvent, then: () => void) => {
    if (e.key !== 'Enter' || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    then();
  };
  const next = (r: Row) => {
    const i = rows.findIndex((x) => x.key === r.key);
    const after = rows[i + 1];
    if (after) list.current?.querySelector<HTMLInputElement>(`[data-row="${after.key}"] .bill-name`)?.focus();
    else if (!isBlank(r)) addRow();
  };

  const total = totalText.trim() ? parseAmount(totalText) : null;
  const filled = rows.filter((r) => !isBlank(r));
  const signed = (amount: number, categoryId: string) => (kindOf.get(categoryId) === 'income' ? -amount : amount);
  const ticked = candidates.filter((t) => linked.has(t.id));
  const sum =
    filled.reduce((a, r) => a + signed(parseAmount(r.amountText) ?? 0, r.categoryId), 0) +
    ticked.reduce((a, t) => a + (t.type === 'debit' ? t.amount : -t.amount), 0);
  const left = total === null ? null : total - sum;
  const count = filled.length + ticked.length;

  const tryClose = () => (dirty && !leaving ? setLeaving(true) : onClose());

  const submit = async () => {
    if (saving) return;
    setLeaving(false);
    if (!name.trim()) return setError('Give the bill a name, e.g. “HDFC card”');
    if (totalText.trim() && total === null) return setError('Check the bill total');
    if (!count) return setError('Add at least one item');
    for (const r of filled) {
      const label = r.name.trim() ? `“${r.name.trim()}”` : `the item for ${r.amountText}`;
      if (!r.name.trim()) return setError(`Give ${label} a name`);
      if (parseAmount(r.amountText) === null) return setError(`Enter an amount for ${label}`);
      if (!r.categoryId) return setError(`Pick a category for ${label}`);
    }
    setSaving(true);
    try {
      await api.saveBill(initial?.id ?? null, {
        name,
        date,
        total,
        items: filled.map((r) => ({ id: r.id, name: r.name, amount: parseAmount(r.amountText)!, categoryId: r.categoryId, necessity: r.necessity })),
        linked: ticked.map((t) => t.id),
      });
      onSaved(name.trim(), !initial);
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  };

  const expense = categories.filter((c) => c.kind === 'expense');
  const income = categories.filter((c) => c.kind === 'income');

  return (
    <Sheet
      title={initial ? 'Edit credit card bill' : 'New credit card bill'}
      onClose={tryClose}
      onSubmit={submit}
      actions={
        leaving ? (
          <>
            <span className="bill-status">Leave without saving?</span>
            <button type="button" className="btn ghost danger-text" onClick={onClose}>
              Discard
            </button>
            <button type="button" className="btn primary" onClick={() => setLeaving(false)}>
              Keep editing
            </button>
          </>
        ) : (
          <>
            {error && (
              <p className="form-error bill-error" role="alert">
                {error}
              </p>
            )}
            <span className="bill-status" aria-live="polite">
              <span>
                {count} item{count === 1 ? '' : 's'} · <strong className="num">{sum < 0 ? '−' : ''}{money(Math.abs(sum))}</strong>
              </span>
              {left !== null && (
                <span className={left < 0 ? 'over' : left === 0 ? 'pos' : 'muted'}>
                  {left === 0 ? '✓ Matches the bill' : left > 0 ? `${money(left)} left to add` : `${money(-left)} more than the bill`}
                </span>
              )}
            </span>
            {initial && (
              <button type="button" className="btn ghost danger-text" onClick={() => onDelete(initial)}>
                Delete
              </button>
            )}
            <button type="submit" className="btn primary" disabled={saving}>
              {saving ? 'Saving…' : 'Save bill'}
            </button>
          </>
        )
      }
    >
      <label className="field">
        <span>Card or bill name</span>
        <input
          list="bill-names"
          placeholder="e.g. HDFC card"
          value={name}
          onChange={(e) => {
            setDirty(true);
            setName(e.target.value);
          }}
          maxLength={60}
          autoComplete="off"
        />
        <datalist id="bill-names">
          {names.map((n) => (
            <option key={n} value={n} />
          ))}
        </datalist>
      </label>
      <div className="row-2 keep">
        <label className="field">
          <span>Bill date</span>
          <input
            type="date"
            value={date}
            max={todayISO()}
            onChange={(e) => {
              setDirty(true);
              setDate(e.target.value);
            }}
            required
          />
        </label>
        <label className="field">
          <span>Bill total (optional)</span>
          <input
            inputMode="decimal"
            placeholder="To check against"
            value={totalText}
            onChange={(e) => {
              setDirty(true);
              setTotalText(e.target.value);
            }}
            autoComplete="off"
          />
        </label>
      </div>
      <p className="muted small rec-hint">Everything you add below counts as spending on the bill date, so don’t also log paying the bill.</p>

      {candidates.length > 0 && (
        <details className="bill-linked" open={linked.size > 0}>
          <summary>
            Already in Ledger: {candidates.length} card transaction{candidates.length === 1 ? '' : 's'}
          </summary>
          <p className="muted small">Tick the ones on this bill instead of typing them again. They still count on their own dates.</p>
          <ul className="bal-list">
            {candidates.map((t) => (
              <li key={t.id}>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={linked.has(t.id)}
                    onChange={(e) => {
                      setDirty(true);
                      setLinked((s) => {
                        const n = new Set(s);
                        if (e.target.checked) n.add(t.id);
                        else n.delete(t.id);
                        return n;
                      });
                    }}
                  />
                  <span>
                    {t.name} <span className="muted small">{dateLabel(t.date)}</span>
                  </span>
                </label>
                <span className="num">
                  {t.type === 'credit' ? '−' : ''}
                  {money(t.amount)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      <div>
        <h4 className="sub-head">Items</h4>
        <datalist id="bill-item-names">
          {suggestions.slice(0, 50).map((s) => (
            <option key={s.type + s.name} value={s.name} />
          ))}
        </datalist>
        <ul className="bill-items" ref={list}>
          {rows.map((r, i) => {
            const refund = kindOf.get(r.categoryId) === 'income';
            return (
              <li key={r.key} data-row={r.key} className="bill-item">
                <input
                  className="bill-name"
                  aria-label={`Item ${i + 1} name`}
                  placeholder="e.g. Swiggy"
                  list="bill-item-names"
                  value={r.name}
                  onChange={(e) => onName(r, e.target.value)}
                  onKeyDown={(e) => onEnter(e, () => list.current?.querySelector<HTMLInputElement>(`[data-row="${r.key}"] .bill-amount`)?.focus())}
                  enterKeyHint="next"
                  maxLength={120}
                  autoCapitalize="sentences"
                />
                <input
                  className="bill-amount num"
                  aria-label={`Item ${i + 1} amount`}
                  inputMode="decimal"
                  placeholder="0"
                  value={r.amountText}
                  onChange={(e) => update(r.key, { amountText: e.target.value })}
                  onKeyDown={(e) => onEnter(e, () => next(r))}
                  enterKeyHint="next"
                  autoComplete="off"
                />
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Remove item ${i + 1}`}
                  onClick={() => {
                    setDirty(true);
                    setRows((rs) => (rs.length === 1 ? [blankRow()] : rs.filter((x) => x.key !== r.key)));
                  }}
                >
                  ✕
                </button>
                <select
                  className={r.categoryId ? 'bill-cat' : 'bill-cat unset'}
                  aria-label={`Item ${i + 1} category`}
                  value={r.categoryId}
                  onChange={(e) => update(r.key, { categoryId: e.target.value, ...(kindOf.get(e.target.value) === 'income' ? { necessity: null } : {}) })}
                >
                  <option value="">Category…</option>
                  <optgroup label="Spending">
                    {expense.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="Money back">
                    {income.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </optgroup>
                </select>
                {refund ? (
                  <span className="bill-need pos small">money back</span>
                ) : (
                  <select
                    className="bill-need"
                    aria-label={`Item ${i + 1}: need or want`}
                    value={r.necessity ?? ''}
                    onChange={(e) => update(r.key, { necessity: (e.target.value || null) as Necessity | null })}
                  >
                    <option value="">Need/want</option>
                    <option value="need">Need</option>
                    <option value="want">Want</option>
                  </select>
                )}
                {r.sharedWith > 0 && <small className="muted bill-shared">Shared with {r.sharedWith}. An equal split adjusts to the new amount.</small>}
              </li>
            );
          })}
        </ul>
        <div className="bill-add">
          <button type="button" className="btn" onClick={() => addRow()}>
            + Add item
          </button>
          {left !== null && left > 0 && count > 0 && (
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                const rest = { name: 'Other card charges', amountText: String(left / 100), categoryId: kindOf.has('exp-other') ? 'exp-other' : '' };
                setDirty(true);
                setRows((rs) => [...rs.filter((r) => !isBlank(r)), blankRow(rest)]);
              }}
            >
              Add the other {money(left)} as one item
            </button>
          )}
        </div>
      </div>
    </Sheet>
  );
}

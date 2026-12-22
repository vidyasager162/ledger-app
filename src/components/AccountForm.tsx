import { useState } from 'react';
import { ACCOUNT_KINDS, type AccountItem, type AccountKind } from '../types';
import { api } from '../api';
import { dateLabel, money, parseBalance, todayISO } from '../format';
import { Sheet } from './Sheet';

interface Props {
  initial: AccountItem | null;
  onClose: () => void;
  onSaved: (name: string, isNew: boolean) => void;
  onDelete: (a: AccountItem) => void;
}

const KINDS = Object.entries(ACCOUNT_KINDS) as [AccountKind, (typeof ACCOUNT_KINDS)[AccountKind]][];

export function AccountForm({ initial, onClose, onSaved, onDelete }: Props) {
  const [name, setName] = useState(initial?.name ?? '');
  const [kind, setKind] = useState<AccountKind>(initial?.kind ?? 'bank');
  const [amountText, setAmountText] = useState('');
  const [date, setDate] = useState(todayISO());
  const [history, setHistory] = useState(initial?.history ?? []);
  const [removed, setRemoved] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const debt = ACCOUNT_KINDS[kind].debt;

  const submit = async () => {
    if (saving) return;
    setError(null);
    const amount = parseBalance(amountText);
    if (!name.trim()) return setError('Give it a name, e.g. “HDFC savings”');
    if (amount === null && (!initial || amountText.trim())) return setError('Enter the balance (0 is fine)');
    setSaving(true);
    try {
      await api.saveAccount(initial?.id ?? null, { name, kind }, amount === null ? null : { date, amount }, removed);
      onSaved(name.trim(), !initial);
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  };

  return (
    <Sheet
      title={initial ? 'Edit account' : 'New account'}
      onClose={onClose}
      onSubmit={submit}
      actions={
        <>
          {initial && (
            <button type="button" className="btn ghost danger-text" onClick={() => onDelete(initial)}>
              Delete
            </button>
          )}
          <button type="submit" className="btn primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </>
      }
    >
      <label className="field">
        <span>Name</span>
        <input
          autoFocus={!initial}
          placeholder={debt ? 'e.g. Car loan, HDFC credit card' : 'e.g. HDFC savings, Index funds, EPF'}
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={60}
          autoComplete="off"
        />
      </label>

      <label className="field">
        <span>Type</span>
        <select value={kind} onChange={(e) => setKind(e.target.value as AccountKind)}>
          {[false, true].map((d) => (
            <optgroup key={String(d)} label={d ? 'What you owe' : 'What you own'}>
              {KINDS.filter(([, k]) => k.debt === d).map(([id, k]) => (
                <option key={id} value={id}>
                  {k.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>

      <div className="row-2">
        <label className="field">
          <span>{initial ? 'New balance (optional)' : debt ? 'Amount you owe' : 'Balance or value'}</span>
          <input
            inputMode="decimal"
            placeholder={history[0] ? String(history[0].amount / 100) : '0'}
            value={amountText}
            onChange={(e) => setAmountText(e.target.value)}
            autoComplete="off"
          />
        </label>
        <label className="field">
          <span>As of</span>
          <input type="date" value={date} max={todayISO()} onChange={(e) => setDate(e.target.value)} required />
        </label>
      </div>

      {history.length > 0 && (
        <div>
          <h4 className="sub-head">Recorded balances</h4>
          <ul className="bal-list">
            {history.map((b) => (
              <li key={b.id}>
                <span className="muted">{dateLabel(b.date)}</span>
                <span className="num">{money(b.amount)}</span>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Remove balance of ${dateLabel(b.date)}`}
                  onClick={() => {
                    setHistory((h) => h.filter((x) => x.id !== b.id));
                    setRemoved((r) => [...r, b.date]);
                  }}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {removed.length > 0 && <p className="muted small rec-hint">Removed balances are deleted when you save.</p>}

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </Sheet>
  );
}

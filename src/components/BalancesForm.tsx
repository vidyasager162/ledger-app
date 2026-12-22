import { useEffect, useState } from 'react';
import type { AccountItem } from '../types';
import { api } from '../api';
import { isDebt } from '../data/networth';
import { dateLabel, money, parseBalance, todayISO } from '../format';
import { Sheet } from './Sheet';

/** The monthly routine: every account on one screen. Accounts left blank keep their last balance. */
export function BalancesForm({ onClose, onSaved }: { onClose: () => void; onSaved: (count: number) => void }) {
  const [accounts, setAccounts] = useState<AccountItem[]>([]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [date, setDate] = useState(todayISO());
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.netWorth().then((n) => setAccounts(n.accounts));
  }, []);

  const submit = async () => {
    if (saving) return;
    setError(null);
    const entries: { accountId: string; amount: number }[] = [];
    for (const a of accounts) {
      const text = values[a.id]?.trim();
      if (!text) continue;
      const amount = parseBalance(text);
      if (amount === null) return setError(`Check the amount for ${a.name}`);
      entries.push({ accountId: a.id, amount });
    }
    if (!entries.length) return setError('Enter at least one balance');
    setSaving(true);
    try {
      await api.recordBalances(date, entries);
      onSaved(entries.length);
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  };

  return (
    <Sheet
      title="Update balances"
      onClose={onClose}
      onSubmit={submit}
      actions={
        <button type="submit" className="btn primary" disabled={saving}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      }
    >
      <p className="muted small rec-hint">Fill in the ones that changed. Any you leave blank keep their last balance.</p>
      <label className="field">
        <span>As of</span>
        <input type="date" value={date} max={todayISO()} onChange={(e) => setDate(e.target.value)} required />
      </label>
      <ul className="bal-edit">
        {accounts.map((a) => (
          <li key={a.id}>
            <label htmlFor={`bal-${a.id}`}>
              <span className="txn-name">{a.name}</span>
              <span className="muted small">
                {isDebt(a) ? 'You owe' : 'Balance'}
                {a.history[0] ? ` ${money(a.history[0].amount)}, ${dateLabel(a.history[0].date)}` : ' not recorded'}
              </span>
            </label>
            <input
              id={`bal-${a.id}`}
              inputMode="decimal"
              placeholder="No change"
              value={values[a.id] ?? ''}
              onChange={(e) => setValues((v) => ({ ...v, [a.id]: e.target.value }))}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
                  e.preventDefault();
                  // Enter moves to the next account rather than saving a half-filled sheet.
                  const next = e.currentTarget.closest('li')?.nextElementSibling?.querySelector('input');
                  if (next) next.focus();
                  else e.currentTarget.blur();
                }
              }}
              autoComplete="off"
            />
          </li>
        ))}
      </ul>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </Sheet>
  );
}

import { useEffect, useState } from 'react';
import type { Transaction } from '../types';
import { api } from '../api';
import { money } from '../format';

/** One tap logs a frequent entry again, dated today. */
export function QuickAdd({ version, onAdded }: { version: number; onAdded: (t: Transaction) => void }) {
  const [items, setItems] = useState<Transaction[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    api.frequent().then((r) => live && setItems(r));
    return () => {
      live = false;
    };
  }, [version]);

  if (!items.length) return null;

  const add = async (t: Transaction) => {
    setBusy(true);
    try {
      onAdded(await api.repeatToday(t));
    } finally {
      // A short pause, so a double tap doesn't log it twice.
      setTimeout(() => setBusy(false), 700);
    }
  };

  return (
    <div className="card">
      <div className="card-head">
        <h3>Log again today</h3>
      </div>
      <div className="chips">
        {items.map((t) => (
          <button key={t.id} className="chip quick" disabled={busy} onClick={() => add(t)} aria-label={`Log ${t.name}, ${money(t.amount)}, today`}>
            <span className="quick-name">{t.name}</span> <strong>{money(t.amount)}</strong>
          </button>
        ))}
      </div>
    </div>
  );
}

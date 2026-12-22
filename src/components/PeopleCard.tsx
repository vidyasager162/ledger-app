import { useEffect, useState } from 'react';
import type { PeopleSummary, PersonBalance } from '../types';
import { api } from '../api';
import { dateLabel, money, parseAmount, todayISO } from '../format';
import { Sheet } from './Sheet';
import type { ToastMsg } from './Toast';

interface Props {
  version: number;
  notify: (m: ToastMsg) => void;
}

const describe = (b: number) => (b > 0 ? 'owes you' : b < 0 ? 'you owe' : 'settled up');

/** Balances with everyone you've shared a transaction with. Renders nothing until there is someone. */
export function PeopleCard({ version, notify }: Props) {
  const [data, setData] = useState<PeopleSummary | null>(null);
  const [open, setOpen] = useState<PersonBalance | null>(null);
  const [showSettled, setShowSettled] = useState(false);
  useEffect(() => {
    let live = true;
    api.peopleSummary().then((r) => live && setData(r));
    return () => {
      live = false;
    };
  }, [version]);

  if (!data || (!data.people.length && !data.unnamed)) return null;
  const active = data.people.filter((p) => p.balance);
  const settled = data.people.filter((p) => !p.balance);
  const owed = active.reduce((a, p) => a + Math.max(0, p.balance), 0);

  const row = (p: PersonBalance) => (
    <li key={p.key}>
      <button className="person" onClick={() => setOpen(p)}>
        <span className="txn-name">{p.name}</span>
        <span className="muted small">{describe(p.balance)}</span>
        {p.balance !== 0 && <span className={p.balance > 0 ? 'num pos' : 'num'}>{money(Math.abs(p.balance))}</span>}
        <span className="muted" aria-hidden>
          ›
        </span>
      </button>
    </li>
  );

  return (
    <div className="card">
      <div className="card-head">
        <h3>Shared with others</h3>
        {owed > 0 && <span className="muted small">{money(owed)} owed to you</span>}
      </div>
      {active.length > 0 ? <ul className="people">{active.map(row)}</ul> : data.people.length > 0 && <p className="muted">Everyone is settled up.</p>}
      {settled.length > 0 && (
        <>
          <button className="link-btn people-more" onClick={() => setShowSettled((v) => !v)} aria-expanded={showSettled}>
            {showSettled ? 'Hide settled' : `Show ${settled.length} settled`}
          </button>
          {showSettled && <ul className="people">{settled.map(row)}</ul>}
        </>
      )}
      {data.unnamed > 0 && (
        <p className="muted small people-note">
          {money(data.unnamed)} was shared with people you didn’t name. Add names to those transactions to track it.
        </p>
      )}
      {open && <PersonSheet person={open} onClose={() => setOpen(null)} notify={notify} />}
    </div>
  );
}

function PersonSheet({ person, onClose, notify }: { person: PersonBalance; onClose: () => void; notify: (m: ToastMsg) => void }) {
  const [direction, setDirection] = useState<'in' | 'out'>(person.balance < 0 ? 'out' : 'in');
  const [amountText, setAmountText] = useState(person.balance ? String(Math.abs(person.balance) / 100) : '');
  const [date, setDate] = useState(todayISO());
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const amount = parseAmount(amountText);
  const after = amount === null ? null : person.balance + (direction === 'in' ? -amount : amount);

  const submit = async () => {
    if (saving) return;
    if (amount === null) return setError('Enter an amount greater than zero');
    setSaving(true);
    try {
      const s = await api.settle({ person: person.name, direction, amount, date });
      notify({
        text: direction === 'in' ? `${person.name} paid you ${money(amount)}` : `You paid ${person.name} ${money(amount)}`,
        action: { label: 'Undo', run: async () => void (await api.deleteSettlement(s.id)) },
      });
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  };

  const remove = async (id: string) => {
    const undo = await api.deleteSettlement(id);
    notify({ text: 'Payment removed', action: { label: 'Undo', run: undo } });
    onClose();
  };

  return (
    <Sheet
      title={person.name}
      onClose={onClose}
      onSubmit={submit}
      actions={
        <button type="submit" className="btn primary" disabled={saving}>
          {saving ? 'Saving…' : 'Settle up'}
        </button>
      }
    >
      <p className="rec-hint">
        {person.balance === 0 ? 'You’re settled up.' : person.balance > 0 ? 'Owes you ' : 'You owe '}
        {person.balance !== 0 && <strong>{money(Math.abs(person.balance))}</strong>}
      </p>
      <div className="segmented" role="radiogroup" aria-label="Who paid">
        {(['in', 'out'] as const).map((d) => (
          <button key={d} type="button" role="radio" aria-checked={direction === d} className={direction === d ? 'seg active' : 'seg'} onClick={() => setDirection(d)}>
            {d === 'in' ? 'They paid me' : 'I paid them'}
          </button>
        ))}
      </div>
      <div className="row-2">
        <label className="field">
          <span>Amount</span>
          <input inputMode="decimal" placeholder="0" value={amountText} onChange={(e) => setAmountText(e.target.value)} autoComplete="off" />
        </label>
        <label className="field">
          <span>Date</span>
          <input type="date" value={date} max={todayISO()} onChange={(e) => setDate(e.target.value)} required />
        </label>
      </div>
      <p className="muted small rec-hint">
        {after !== null && (after === 0 ? 'This settles everything. ' : `After this, ${after > 0 ? 'they owe you' : 'you owe them'} ${money(Math.abs(after))}. `)}
        This isn’t counted as income or spending.
      </p>
      <p className="muted small rec-hint">
        If they paid a bill for you, log your share as a normal transaction, then record that amount here as “They paid me”.
      </p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div>
        <h4 className="sub-head">History</h4>
        <ul className="bal-list">
          {person.entries.map((e) => (
            <li key={e.id}>
              <span className="person-label">
                {e.label} <span className="muted small">{dateLabel(e.date)}</span>
              </span>
              <span className={e.amount > 0 ? 'num' : 'num pos'}>
                {e.amount > 0 ? '+' : '−'}
                {money(Math.abs(e.amount))}
              </span>
              {e.payment ? (
                <button type="button" className="icon-btn" aria-label={`Remove payment of ${dateLabel(e.date)}`} onClick={() => remove(e.id)}>
                  ✕
                </button>
              ) : (
                <span className="icon-gap" />
              )}
            </li>
          ))}
        </ul>
      </div>
    </Sheet>
  );
}

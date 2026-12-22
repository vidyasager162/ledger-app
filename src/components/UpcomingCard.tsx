import { useEffect, useState } from 'react';
import type { RecurringRule } from '../types';
import { api } from '../api';
import { myShare, othersShare } from '../data/split';
import { futureLabel, money } from '../format';

const DAYS = 30;
const SHOWN = 5;

/** Recurring entries due in the next 30 days. Renders nothing when there are none. */
export function UpcomingCard({ version, onManage }: { version: number; onManage: () => void }) {
  const [items, setItems] = useState<{ rule: RecurringRule; date: string }[]>([]);
  useEffect(() => {
    let live = true;
    api.upcoming(DAYS).then((r) => live && setItems(r));
    return () => {
      live = false;
    };
  }, [version]);

  if (!items.length) return null;
  const debits = items.filter((i) => i.rule.type === 'debit').map((i) => i.rule);
  const out = debits.reduce((a, r) => a + myShare(r), 0);
  const others = debits.reduce((a, r) => a + othersShare(r), 0);

  return (
    <div className="card">
      <div className="card-head">
        <h3>Coming up in {DAYS} days</h3>
        <button className="link-btn" onClick={onManage}>
          Manage
        </button>
      </div>
      {out + others > 0 && (
        <p className="muted small upcoming-total">
          <strong>{money(out, { short: true })}</strong> due to go out
          {others > 0 && ` for you, plus ${money(others, { short: true })} for others`}
        </p>
      )}
      <table className="mini-table">
        <tbody>
          {items.slice(0, SHOWN).map(({ rule, date }) => (
            <tr key={rule.id + date}>
              <td>{rule.name}</td>
              <td className="muted">{futureLabel(date)}</td>
              <td className={rule.type === 'credit' ? 'num pos' : 'num'}>
                {rule.type === 'credit' ? '+' : '−'}
                {money(myShare(rule), { short: true })}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {items.length > SHOWN && <p className="muted small">and {items.length - SHOWN} more</p>}
    </div>
  );
}

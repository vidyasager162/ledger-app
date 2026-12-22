import { useEffect, useState } from 'react';
import { ACCOUNT_KINDS, type AccountItem, type NetWorth } from '../types';
import { api } from '../api';
import { isDebt } from '../data/networth';
import { currentMonth, dateLabel, money, monthLabel, signedMoney } from '../format';
import { NetWorthChart } from './NetWorthChart';
import { GoalsCard } from './GoalsCard';
import type { ToastMsg } from './Toast';

interface Props {
  version: number;
  onAddAccount: () => void;
  onEditAccount: (a: AccountItem) => void;
  onUpdateBalances: () => void;
  notify: (m: ToastMsg) => void;
}

export function NetWorthView({ version, onAddAccount, onEditAccount, onUpdateBalances, notify }: Props) {
  const [nw, setNw] = useState<NetWorth | null>(null);
  useEffect(() => {
    let live = true;
    api.netWorth().then((r) => live && setNw(r));
    return () => {
      live = false;
    };
  }, [version]);

  if (!nw) return <div className="loading">Loading…</div>;

  const goals = <GoalsCard version={version} notify={notify} />;

  if (nw.accounts.length === 0) {
    return (
      <div className="dash">
      <div className="empty big">
        <h2>See what you’re really worth</h2>
        <p>
          Add what you own (bank balance, investments, PF, gold) and what you owe (loans, card dues). Update the
          balances once a month, and Ledger shows how your net worth is changing.
        </p>
        <button className="btn primary" onClick={onAddAccount}>
          Add your first account
        </button>
      </div>
      {goals}
      </div>
    );
  }

  const now = nw.history.at(-1);
  const before = nw.history.at(-2);
  const change = now && before ? now.total - before.total : null;
  const stale = !nw.lastUpdated || nw.lastUpdated.slice(0, 7) < currentMonth();
  const groups = [
    { title: 'What you own', total: now?.assets ?? 0, items: nw.accounts.filter((a) => !isDebt(a)) },
    { title: 'What you owe', total: now?.debts ?? 0, items: nw.accounts.filter(isDebt) },
  ].filter((g) => g.items.length);

  return (
    <div className="dash">
      <div className="card">
        <div className="tile-label">Net worth</div>
        <div className="hero-value">{signedMoney(now?.total ?? 0)}</div>
        {change !== null && (
          <div className="small">
            <span className={change < 0 ? 'delta up' : change > 0 ? 'delta down' : 'muted'}>
              {change === 0
                ? 'No change'
                : `${change > 0 ? '▲' : '▼'} ${money(Math.abs(change), { short: true })}`}
            </span>{' '}
            <span className="muted">since the end of {monthLabel(before!.month)}</span>
          </div>
        )}
        <button className={stale ? 'btn primary nw-update' : 'btn nw-update'} onClick={onUpdateBalances}>
          Update balances
        </button>
        <p className="muted small nw-foot">
          {nw.lastUpdated ? `Last updated ${dateLabel(nw.lastUpdated)}.` : 'No balances recorded yet.'}
          {stale && nw.lastUpdated && ' Not updated yet this month.'}
        </p>
      </div>

      {goals}

      <div className="card">
        <div className="card-head">
          <h3>Month by month</h3>
        </div>
        {nw.history.length < 2 ? (
          <p className="muted">Your trend line appears here once you have balances in two different months.</p>
        ) : (
          <>
            <NetWorthChart points={nw.history.slice(-24)} />
            <details className="nw-table">
              <summary>Show as a table</summary>
              <table className="mini-table">
                <thead>
                  <tr>
                    <th>Month</th>
                    <th className="num">Own</th>
                    <th className="num">Owe</th>
                    <th className="num">Net worth</th>
                  </tr>
                </thead>
                <tbody>
                  {[...nw.history].reverse().map((p) => (
                    <tr key={p.month}>
                      <td>{monthLabel(p.month, true)}</td>
                      <td className="num">{money(p.assets, { short: true })}</td>
                      <td className="num">{money(p.debts, { short: true })}</td>
                      <td className="num">{signedMoney(p.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          </>
        )}
      </div>

      {groups.map((g) => (
        <section key={g.title}>
          <div className="day-head">
            <span>{g.title}</span>
            <span className="muted">{money(g.total, { short: true })}</span>
          </div>
          <ul className="txn-list">
            {g.items.map((a) => (
              <li key={a.id} className="txn">
                <button className="txn-main" onClick={() => onEditAccount(a)} title="Edit">
                  <span className="txn-name">{a.name}</span>
                  <span className="txn-meta">
                    {ACCOUNT_KINDS[a.kind].label}
                    {a.history[0] && ` · as of ${dateLabel(a.history[0].date)}`}
                  </span>
                </button>
                <span className="txn-amount">{a.history[0] ? money(a.history[0].amount) : 'No balance'}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}

      <button className="btn" onClick={onAddAccount}>
        + Add account
      </button>
    </div>
  );
}

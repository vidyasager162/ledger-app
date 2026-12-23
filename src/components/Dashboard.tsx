import { useEffect, useState, type ReactNode } from 'react';
import { PAYMENT_METHOD_LABELS, type MonthSummary, type NetWorth, type Transaction } from '../types';
import { api } from '../api';
import { currentMonth, dateLabel, money, monthLabel, shiftMonth, signedMoney } from '../format';
import { DailySpendChart } from './DailySpendChart';
import { UpcomingCard } from './UpcomingCard';
import { WorkingCard } from './WorkingCard';
import { BudgetAlerts, BudgetRow, budgetLines } from './Budgets';
import { QuickAdd } from './QuickAdd';
import { PeopleCard } from './PeopleCard';
import type { ToastMsg } from './Toast';
import { budgetPace } from '../data/budget';

interface Props {
  month: string;
  version: number;
  onAdd: () => void;
  onSeeCategory: () => void;
  onManageBudgets: () => void;
  onManageRecurring: () => void;
  onAddIncome: (month: string) => void;
  onNetWorth: () => void;
  onQuickAdded: (t: Transaction) => void;
  notify: (m: ToastMsg) => void;
}

export function Dashboard({ month, version, onAdd, onManageBudgets, onManageRecurring, onAddIncome, onNetWorth, onQuickAdded, notify }: Props) {
  const [s, setS] = useState<MonthSummary | null>(null);
  const [nw, setNw] = useState<NetWorth | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api.netWorth().then((r) => live && setNw(r));
    api
      .summary(month)
      .then((r) => live && (setS(r), setError(null)))
      .catch((e) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [month, version]);

  if (error) return <p className="form-error">{error}</p>;
  if (!s) return <div className="loading">Loading…</div>;

  const isCurrent = month === currentMonth();
  const dayOfMonth = isCurrent ? new Date().getDate() : s.daily.length;
  const avgPerDay = dayOfMonth ? s.totalDebit / dayOfMonth : 0;
  // Recurring entries, EMIs and card bills land once; only day-to-day spending is projected forward.
  const fixed = s.byCategory.reduce((a, c) => a + c.fixed, 0);
  const projected = isCurrent ? Math.round(fixed + s.stillDue + ((s.totalDebit - fixed) / dayOfMonth) * s.daily.length) : null;
  const delta = s.previousMonthDebit > 0 ? ((s.totalDebit - s.previousMonthDebit) / s.previousMonthDebit) * 100 : null;

  const day = isCurrent ? dayOfMonth : null;
  const budgeted = budgetLines(s.byCategory, day, s.daily.length);
  const all = budgeted.reduce(
    (a, { c }) => ({
      amount: a.amount + c.amount,
      budget: a.budget + c.budget,
      fixed: a.fixed + c.fixed,
      due: a.due + c.due,
      variableCount: a.variableCount + c.variableCount,
    }),
    { amount: 0, budget: 0, fixed: 0, due: 0, variableCount: 0 },
  );
  const spent = s.byCategory.filter((c) => c.amount > 0);
  const maxCat = Math.max(1, ...spent.map((c) => c.amount));

  const nwIndex = nw?.history.findIndex((p) => p.month === month) ?? -1;
  const nwNow = nw?.history[nwIndex];
  const nwBefore = nw?.history[nwIndex - 1];
  const nwChange = nwNow && nwBefore ? nwNow.total - nwBefore.total : null;

  const working = <WorkingCard s={s} isCurrent={isCurrent} onAddIncome={onAddIncome} />;
  const alerts = isCurrent && <BudgetAlerts lines={budgeted} />;
  const quick = isCurrent && <QuickAdd version={version} onAdded={onQuickAdded} />;
  const people = isCurrent && <PeopleCard version={version} notify={notify} />;
  const upcoming = isCurrent && <UpcomingCard version={version} onManage={onManageRecurring} />;

  if (s.transactionCount === 0) {
    return (
      <div className="dash">
      {working}
      {quick}
      <div className="empty big">
        <h2>No transactions in this month yet</h2>
        <p>Log spends as they happen — it takes a few seconds and keeps you honest about where the money goes.</p>
        <button className="btn primary" onClick={onAdd}>
          Add a transaction
        </button>
        <p className="muted small">
          Tip: press <kbd>N</kbd> anywhere to add one.
        </p>
      </div>
      {people}
      {upcoming}
      </div>
    );
  }

  return (
    <div className="dash">
      {working}
      {alerts}
      {quick}
      <div className="tiles">
        <Tile label="Spent" value={money(s.totalDebit)}>
          {delta !== null ? (
            <span className={delta > 0 ? 'delta up' : 'delta down'}>
              {delta > 0 ? '▲' : '▼'} {Math.abs(delta).toFixed(0)}% vs last month
            </span>
          ) : (
            <span className="muted">no data for last month</span>
          )}
        </Tile>
        <Tile label="Income received" value={money(s.totalCredit)}>
          <span className="muted">for {monthLabel(shiftMonth(month, 1))}</span>
        </Tile>
        <Tile label="Daily average" value={money(Math.round(avgPerDay), { short: true })}>
          {projected !== null ? (
            <span className="muted">on pace for {money(projected, { short: true })} this month</span>
          ) : (
            <span className="muted">over {s.daily.length} days</span>
          )}
        </Tile>
        <Tile label="Net worth" value={nwNow ? signedMoney(nwNow.total) : '–'}>
          {nwChange ? (
            <span className={nwChange < 0 ? 'delta up' : 'delta down'}>
              {nwChange > 0 ? '▲' : '▼'} {money(Math.abs(nwChange), { short: true })} this month
            </span>
          ) : nw?.accounts.length ? (
            <span className="muted">{nw.lastUpdated ? `updated ${dateLabel(nw.lastUpdated)}` : 'no balances yet'}</span>
          ) : (
            <button className="link-btn" onClick={onNetWorth}>
              Set it up
            </button>
          )}
        </Tile>
      </div>

      {s.othersDebit > 0 && (
        <p className="muted small share-note">
          Shared spending counts only your share. You also paid {money(s.othersDebit)} for others this month.
        </p>
      )}

      <div className="card wide">
        <div className="card-head">
          <h3>Daily spending</h3>
          {avgPerDay > 0 && <span className="muted small">dashed line = daily average</span>}
        </div>
        <DailySpendChart daily={s.daily} average={avgPerDay} />
      </div>

      <div className="grid-2">
        {people}
        {upcoming}
        <div className="card">
          <div className="card-head">
            <h3>Budgets</h3>
            <button className="link-btn" onClick={onManageBudgets}>
              {budgeted.length ? 'Edit' : 'Set budgets'}
            </button>
          </div>
          {budgeted.length === 0 ? (
            <p className="muted">
              Set a monthly limit on the categories you want to rein in — you'll see how close you are here in real time.
            </p>
          ) : (
            <>
              {budgeted.length > 1 && (
                <BudgetRow name="All budgeted categories" amount={all.amount} budget={all.budget} pace={budgetPace(all, day, s.daily.length)} strong />
              )}
              {budgeted.map((l) => (
                <BudgetRow key={l.key} name={l.name} amount={l.c.amount} budget={l.c.budget} pace={l.pace} />
              ))}
            </>
          )}
        </div>

        <div className="card">
          <div className="card-head">
            <h3>Where it went</h3>
          </div>
          {spent.length === 0 ? (
            <p className="muted">No spending this month.</p>
          ) : (
            <ul className="hbars">
              {spent.map((c) => (
                <li key={c.categoryId} title={`${c.count} transaction${c.count === 1 ? '' : 's'}`}>
                  <div className="hbar-label">
                    <span>{c.name}</span>
                    <span className="num">
                      {money(c.amount, { short: true })}
                      <span className="muted"> · {((c.amount / s.totalDebit) * 100).toFixed(0)}%</span>
                    </span>
                  </div>
                  <div className="hbar-track">
                    <div className="hbar-fill" style={{ width: `${(c.amount / maxCat) * 100}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="card">
          <div className="card-head">
            <h3>Needs vs wants</h3>
          </div>
          <NeedWant {...s.necessity} />
        </div>

        <div className="card">
          <div className="card-head">
            <h3>How you paid</h3>
          </div>
          {s.byPaymentMethod.length === 0 ? (
            <p className="muted">No spending this month.</p>
          ) : (
            <table className="mini-table">
              <tbody>
                {s.byPaymentMethod.map((p) => (
                  <tr key={p.method}>
                    <td>{PAYMENT_METHOD_LABELS[p.method]}</td>
                    <td className="num">{money(p.amount, { short: true })}</td>
                    <td className="num muted">{((p.amount / s.totalDebit) * 100).toFixed(0)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {s.incomeByCategory.some((c) => c.amount > 0) && (
            <>
              <h4 className="sub-head">Income sources</h4>
              <table className="mini-table">
                <tbody>
                  {s.incomeByCategory
                    .filter((c) => c.amount > 0)
                    .map((c) => (
                      <tr key={c.categoryId}>
                        <td>{c.name}</td>
                        <td className="num">{money(c.amount, { short: true })}</td>
                        <td />
                      </tr>
                    ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Tile({ label, value, children }: { label: string; value: string; children?: ReactNode }) {
  return (
    <div className="tile">
      <div className="tile-label">{label}</div>
      <div className="tile-value">{value}</div>
      <div className="tile-foot">{children}</div>
    </div>
  );
}

function NeedWant({ need, want, unmarked }: MonthSummary['necessity']) {
  const total = need + want + unmarked;
  if (!total) return <p className="muted">No spending this month.</p>;
  const parts = [
    { key: 'need', label: 'Needs', value: need },
    { key: 'want', label: 'Wants', value: want },
    { key: 'unmarked', label: 'Not marked', value: unmarked },
  ].filter((p) => p.value > 0);
  return (
    <>
      <div className="stack" role="img" aria-label={parts.map((p) => `${p.label} ${money(p.value)}`).join(', ')}>
        {parts.map((p) => (
          <div
            key={p.key}
            className={`stack-seg seg-${p.key}`}
            style={{ flexGrow: p.value }}
            title={`${p.label}: ${money(p.value)} (${((p.value / total) * 100).toFixed(0)}%)`}
          />
        ))}
      </div>
      <ul className="legend">
        {parts.map((p) => (
          <li key={p.key}>
            <span className={`swatch seg-${p.key}`} />
            {p.label} <strong>{money(p.value, { short: true })}</strong>
            <span className="muted"> · {((p.value / total) * 100).toFixed(0)}%</span>
          </li>
        ))}
      </ul>
      {unmarked > 0 && unmarked / total > 0.3 && (
        <p className="muted small">Mark spends as need/want when logging them to see this split clearly.</p>
      )}
    </>
  );
}

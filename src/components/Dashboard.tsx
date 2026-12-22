import { useEffect, useState, type ReactNode } from 'react';
import { PAYMENT_METHOD_LABELS, type MonthSummary, type NetWorth } from '../types';
import { api } from '../api';
import { currentMonth, dateLabel, money, monthLabel, shiftMonth, signedMoney } from '../format';
import { DailySpendChart } from './DailySpendChart';
import { UpcomingCard } from './UpcomingCard';

interface Props {
  month: string;
  version: number;
  onAdd: () => void;
  onSeeCategory: () => void;
  onManageBudgets: () => void;
  onManageRecurring: () => void;
  onAddIncome: (month: string) => void;
  onNetWorth: () => void;
}

export function Dashboard({ month, version, onAdd, onManageBudgets, onManageRecurring, onAddIncome, onNetWorth }: Props) {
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
  const projected = isCurrent ? Math.round(avgPerDay * s.daily.length) : null;
  const delta = s.previousMonthDebit > 0 ? ((s.totalDebit - s.previousMonthDebit) / s.previousMonthDebit) * 100 : null;

  const budgeted = s.byCategory.filter((c) => c.budget);
  const totalBudget = budgeted.reduce((a, c) => a + (c.budget ?? 0), 0);
  const spent = s.byCategory.filter((c) => c.amount > 0);
  const maxCat = Math.max(1, ...spent.map((c) => c.amount));

  const nwIndex = nw?.history.findIndex((p) => p.month === month) ?? -1;
  const nwNow = nw?.history[nwIndex];
  const nwBefore = nw?.history[nwIndex - 1];
  const nwChange = nwNow && nwBefore ? nwNow.total - nwBefore.total : null;

  const working = <WorkingCard s={s} isCurrent={isCurrent} onAddIncome={onAddIncome} />;
  const upcoming = isCurrent && <UpcomingCard version={version} onManage={onManageRecurring} />;

  if (s.transactionCount === 0) {
    return (
      <div className="dash">
      {working}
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
      {upcoming}
      </div>
    );
  }

  return (
    <div className="dash">
      {working}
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
              {budgeted.length > 1 && <BudgetRow name="All budgeted categories" spent={budgeted.reduce((a, c) => a + c.amount, 0)} budget={totalBudget} strong />}
              {budgeted.map((c) => (
                <BudgetRow key={c.categoryId} name={c.name} spent={c.amount} budget={c.budget!} />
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

/** Last month's income is what this month runs on. */
function WorkingCard({ s, isCurrent, onAddIncome }: { s: MonthSummary; isCurrent: boolean; onAddIncome: (month: string) => void }) {
  const from = shiftMonth(s.month, -1);
  if (!s.workingAmount) {
    return (
      <div className="card">
        <div className="card-head">
          <h3>To spend in {monthLabel(s.month)}</h3>
        </div>
        <p className="muted work-note">
          This comes from {monthLabel(from)}’s income, and none is recorded yet.
        </p>
        <button className="btn" onClick={() => onAddIncome(from)}>
          Add {monthLabel(from)}’s income
        </button>
      </div>
    );
  }
  const pct = (s.totalDebit / s.workingAmount) * 100;
  const status = pct > 100 ? 'critical' : pct >= 80 ? 'warning' : 'good';
  const daysLeft = s.daily.length - new Date().getDate() + 1;
  const free = s.left - s.stillDue;
  return (
    <div className="card">
      <div className="tile-label">
        {s.left < 0 ? 'Overspent in' : isCurrent ? 'Left to spend in' : 'Left over from'} {monthLabel(s.month)}
      </div>
      <div className={s.left < 0 ? 'hero-value over' : 'hero-value'}>{money(Math.abs(s.left))}</div>
      <div
        className="hbar-track"
        role="progressbar"
        aria-label="Share of last month's income spent"
        aria-valuenow={Math.round(pct)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div className={`hbar-fill status-${status}`} style={{ width: `${Math.min(pct, 100)}%` }} />
      </div>
      <p className="muted small work-note">
        {money(s.totalDebit)} spent ({pct.toFixed(0)}%) of {money(s.workingAmount)}, your {monthLabel(from)} income
      </p>
      {isCurrent && s.left >= 0 && (
        <p className="small work-note">
          {s.stillDue > 0 && `${money(s.stillDue)} of recurring spending is still due. `}
          {free >= 0 ? (
            <>
              That leaves about <strong>{money(Math.floor(free / daysLeft / 100) * 100)} a day</strong>{' '}
              {daysLeft === 1 ? 'for today.' : `for ${daysLeft} days, including today.`}
            </>
          ) : (
            <>That’s {money(-free)} more than you have left.</>
          )}
        </p>
      )}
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

function BudgetRow({ name, spent, budget, strong }: { name: string; spent: number; budget: number; strong?: boolean }) {
  const pct = budget ? (spent / budget) * 100 : 0;
  const status = pct > 100 ? 'critical' : pct >= 80 ? 'warning' : 'good';
  const statusText =
    pct > 100 ? `Over by ${money(spent - budget, { short: true })}` : `${money(budget - spent, { short: true })} left`;
  return (
    <div className={strong ? 'budget strong' : 'budget'}>
      <div className="hbar-label">
        <span>{name}</span>
        <span className="num">
          {money(spent, { short: true })} <span className="muted">/ {money(budget, { short: true })}</span>
        </span>
      </div>
      <div className="hbar-track" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
        <div className={`hbar-fill status-${status}`} style={{ width: `${Math.min(pct, 100)}%` }} />
      </div>
      <div className={`budget-status ${status}`}>
        <span aria-hidden>{status === 'critical' ? '⛔' : status === 'warning' ? '⚠' : '✓'}</span> {statusText} ·{' '}
        {pct.toFixed(0)}% used
      </div>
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

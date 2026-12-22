import type { CategorySpend } from '../types';
import { budgetPace, type BudgetPace } from '../data/budget';
import { money } from '../format';

const short = (v: number) => money(v, { short: true });

/** One line on how a budget is doing, e.g. "Heading ₹2,000 over. Keep to ₹150 a day." */
export function paceText(p: BudgetPace, left: number): string {
  const keep = p.perDay > 0 ? ` Keep to ${short(p.perDay)} a day to stay within it.` : '';
  switch (p.reason) {
    case 'over':
      return `Over by ${short(p.overBy)}.`;
    case 'due':
      return `Recurring payments still due will take it ${short(p.overBy)} over.`;
    case 'pace':
      return `Heading ${short(p.overBy)} over by month end.${keep}`;
    case 'near':
      return `${short(left)} left.${keep}`;
    default:
      return `${short(left)} left.`;
  }
}

export interface BudgetLine {
  key: string;
  name: string;
  c: CategorySpend & { budget: number };
  pace: BudgetPace;
}

export function budgetLines(cats: CategorySpend[], day: number | null, days: number): BudgetLine[] {
  return cats
    .filter((c): c is CategorySpend & { budget: number } => Boolean(c.budget))
    .map((c) => ({ key: c.categoryId, name: c.name, c, pace: budgetPace(c, day, days) }));
}

const ICON = { good: '✓', warning: '⚠', critical: '⛔' };

/** Shown near the top of the Overview, only while some budget needs attention. */
export function BudgetAlerts({ lines }: { lines: BudgetLine[] }) {
  const flagged = lines
    .filter((l) => l.pace.status !== 'good')
    .sort((a, b) => Number(b.pace.status === 'critical') - Number(a.pace.status === 'critical') || b.pace.overBy - a.pace.overBy);
  if (!flagged.length) return null;
  return (
    <div className="card">
      <div className="card-head">
        <h3>Budgets to watch</h3>
      </div>
      <ul className="alerts">
        {flagged.map((l) => (
          <li key={l.key}>
            <span aria-hidden>{ICON[l.pace.status]}</span>
            <span>
              <strong>{l.name}</strong> <span className="muted">{paceText(l.pace, l.c.budget - l.c.amount)}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function BudgetRow({ name, amount, budget, pace, strong }: { name: string; amount: number; budget: number; pace: BudgetPace; strong?: boolean }) {
  const pct = (amount / budget) * 100;
  return (
    <div className={strong ? 'budget strong' : 'budget'}>
      <div className="hbar-label">
        <span>{name}</span>
        <span className="num">
          {short(amount)} <span className="muted">/ {short(budget)}</span>
        </span>
      </div>
      <div className="hbar-track" role="progressbar" aria-label={name} aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
        <div className={`hbar-fill status-${pace.status}`} style={{ width: `${Math.min(pct, 100)}%` }} />
      </div>
      <div className={`budget-status ${pace.status}`}>
        <span aria-hidden>{ICON[pace.status]}</span> {pct.toFixed(0)}% used. {paceText(pace, budget - amount)}
      </div>
    </div>
  );
}

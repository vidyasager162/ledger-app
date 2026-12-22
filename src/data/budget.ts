// Which spending counts as saving, and whether a budget will last the month.

import type { Category, CategorySpend } from '../types';

/** Money put into these categories is set aside, not spent. The built-in one counts unless switched off. */
export const isSaving = (c: Pick<Category, 'id' | 'kind' | 'saving'>) =>
  c.kind === 'expense' && (c.saving ?? c.id === 'exp-investments');

export type BudgetStatus = 'good' | 'warning' | 'critical';
export interface BudgetPace {
  status: BudgetStatus;
  /** over: already past it. due: recurring entries will pass it. pace: heading past it. near: 80% used. */
  reason: 'over' | 'due' | 'pace' | 'near' | null;
  /** How far past the budget it is, or is heading. */
  overBy: number;
  /** What can be spent per remaining day (including today) without going over. */
  perDay: number;
}

type Usage = Pick<CategorySpend, 'amount' | 'fixed' | 'due' | 'variableCount'> & { budget: number };

/**
 * `day` is today's day of the month, or null for a month that isn't the current one.
 * Recurring entries (rent, wifi) are known amounts, so only the rest is projected forward. A pace
 * needs a few days and a few entries first; one big shop on the 2nd says nothing about the month.
 */
export function budgetPace(c: Usage, day: number | null, daysInMonth: number): BudgetPace {
  const daysLeft = day === null ? 0 : daysInMonth - day + 1;
  const room = c.budget - c.amount - c.due;
  const perDay = daysLeft ? Math.max(0, Math.floor(room / daysLeft)) : 0;
  const result = (status: BudgetStatus, reason: BudgetPace['reason'], overBy = 0): BudgetPace => ({ status, reason, overBy, perDay });

  if (c.amount > c.budget) return result('critical', 'over', c.amount - c.budget);
  if (day !== null) {
    if (room < 0) return result('warning', 'due', -room);
    if (day >= 5 && c.variableCount >= 3) {
      const projected = Math.round(c.fixed + c.due + ((c.amount - c.fixed) / day) * daysInMonth);
      if (projected > c.budget * 1.05) return result('warning', 'pace', projected - c.budget);
    }
  }
  // A budget used up purely by its recurring entries is going to plan.
  if (c.amount >= c.budget * 0.8 && c.amount > c.fixed) return result('warning', 'near');
  return result('good', null);
}

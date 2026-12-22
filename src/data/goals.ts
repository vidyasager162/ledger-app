// Savings goals: progress, and when you'd get there at the rate you're going.

import type { Contribution, Goal, GoalItem } from '../types';
import { shiftMonth } from '../format';

/** The ledger entry made alongside money added to a goal, so the two can be removed together. */
export const goalTxnId = (contributionId: string) => `goal:${contributionId}`;

const monthsBetween = (from: string, to: string) => {
  const [fy, fm] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  return (ty - fy) * 12 + tm - fm;
};

export function goalProgress(goal: Goal, all: Contribution[], today: string): GoalItem {
  const contributions = all.filter((c) => c.goalId === goal.id).sort((a, b) => b.date.localeCompare(a.date));
  const saved = goal.startAmount + contributions.reduce((a, c) => a + c.amount, 0);
  const remaining = Math.max(0, goal.target - saved);
  const thisMonth = today.slice(0, 7);

  // Average over up to six calendar months. This month only counts once something has gone in,
  // otherwise the estimate would slip at the start of every month.
  const addedThisMonth = contributions.some((c) => c.date.startsWith(thisMonth));
  const last = addedThisMonth ? thisMonth : shiftMonth(thisMonth, -1);
  let perMonth = 0;
  if (contributions.length) {
    const started = contributions.at(-1)!.date.slice(0, 7);
    const cap = shiftMonth(last, -5);
    const from = started > cap ? started : cap;
    const inWindow = contributions.filter((c) => c.date.slice(0, 7) >= from).reduce((a, c) => a + c.amount, 0);
    perMonth = Math.max(0, Math.round(inWindow / (monthsBetween(from, last) + 1)));
  }

  const monthsToGo = perMonth > 0 ? Math.ceil(remaining / perMonth) : null;
  // More than 50 years out isn't a useful estimate.
  const finishMonth = remaining > 0 && monthsToGo !== null && monthsToGo <= 600 ? shiftMonth(last, monthsToGo) : null;

  let neededPerMonth: number | null = null;
  if (goal.deadline && remaining > 0) {
    const slots = monthsBetween(thisMonth, goal.deadline.slice(0, 7)) + (addedThisMonth ? 0 : 1);
    neededPerMonth = Math.ceil(remaining / Math.max(1, slots));
  }
  return { ...goal, contributions, saved, remaining, perMonth, finishMonth, neededPerMonth };
}

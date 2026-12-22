import { useState } from 'react';
import type { MonthSummary } from '../types';
import { api } from '../api';
import { money, monthLabel, parseAmount, shiftMonth } from '../format';
import { Sheet } from './Sheet';

interface Props {
  s: MonthSummary;
  isCurrent: boolean;
  onAddIncome: (month: string) => void;
}

/** Last month's income is what this month runs on: some is set aside, the rest is there to spend. */
export function WorkingCard({ s, isCurrent, onAddIncome }: Props) {
  const [editingTarget, setEditingTarget] = useState(false);
  const from = shiftMonth(s.month, -1);

  if (!s.workingAmount) {
    return (
      <div className="card">
        <div className="card-head">
          <h3>To spend in {monthLabel(s.month)}</h3>
        </div>
        <p className="muted work-note">This comes from {monthLabel(from)}’s income, and none is recorded yet.</p>
        <button className="btn" onClick={() => onAddIncome(from)}>
          Add {monthLabel(from)}’s income
        </button>
      </div>
    );
  }

  const spendable = Math.max(0, s.workingAmount - s.setAside);
  const pct = spendable ? (s.totalDebit / spendable) * 100 : s.totalDebit ? 101 : 0;
  const status = pct > 100 ? 'critical' : pct >= 80 ? 'warning' : 'good';
  const width = (v: number) => `${Math.min(100, (v / s.workingAmount) * 100)}%`;
  const daysLeft = s.daily.length - new Date().getDate() + 1;
  const kept = s.workingAmount - s.totalDebit;
  // Over the plan, but only by dipping into money meant for saving.
  const dipping = s.left < 0 && kept - s.invested >= 0;

  return (
    <div className="card">
      <div className="tile-label">
        {s.left < 0 ? (dipping ? 'Over your plan for' : 'Overspent in') : isCurrent ? 'Left to spend in' : 'Left over from'}{' '}
        {monthLabel(s.month)}
      </div>
      <div className={s.left < 0 ? 'hero-value over' : 'hero-value'}>{money(Math.abs(s.left))}</div>
      <div className="hbar-track work-bar" role="img" aria-label={`${pct.toFixed(0)}% of what there was to spend is spent`}>
        <div className={`hbar-fill status-${status}`} style={{ width: width(s.totalDebit) }} />
        {s.setAside > 0 && <div className="hbar-fill aside" style={{ width: width(s.setAside) }} />}
      </div>

      <table className="mini-table work-table">
        <tbody>
          <tr>
            <td>{monthLabel(from)} income</td>
            <td className="num">{money(s.workingAmount)}</td>
          </tr>
          <tr>
            <td>
              <span className={`swatch status-${status}`} /> Spent
            </td>
            <td className="num">−{money(s.totalDebit)}</td>
          </tr>
          {s.setAside > 0 && (
            <tr>
              <td>
                <span className="swatch aside" /> {isCurrent && s.savingsTarget ? 'Set aside' : 'Invested'}
                {isCurrent && s.savingsTarget !== null && (
                  <span className="muted small work-sub">
                    {s.invested >= s.savingsTarget
                      ? `past your ${money(s.savingsTarget)} target`
                      : `${money(s.invested)} invested so far`}
                  </span>
                )}
              </td>
              <td className="num">−{money(s.setAside)}</td>
            </tr>
          )}
        </tbody>
      </table>

      {dipping && (
        <p className="small work-note">This comes out of the {money(s.setAside)} you planned to set aside.</p>
      )}
      {isCurrent && s.left >= 0 && (
        <p className="small work-note">
          {s.stillDue > 0 && `${money(s.stillDue)} of recurring spending is still due. `}
          {s.free >= 0 ? (
            <>
              That leaves about <strong>{money(Math.floor(s.free / daysLeft / 100) * 100)} a day</strong>{' '}
              {daysLeft === 1 ? 'for today.' : `for ${daysLeft} days, including today.`}
            </>
          ) : (
            <>What’s still due this month is {money(-s.free)} more than you have left.</>
          )}
        </p>
      )}
      {!isCurrent && kept > 0 && (
        <p className="small work-note">
          You kept <strong>{((kept / s.workingAmount) * 100).toFixed(0)}%</strong> of that income instead of spending it.
        </p>
      )}
      {isCurrent && (
        <button className="link-btn work-link" onClick={() => setEditingTarget(true)}>
          {s.savingsTarget ? 'Change savings target' : 'Set a savings target'}
        </button>
      )}
      {editingTarget && <TargetForm current={s.savingsTarget} income={s.workingAmount} onClose={() => setEditingTarget(false)} />}
    </div>
  );
}

function TargetForm({ current, income, onClose }: { current: number | null; income: number; onClose: () => void }) {
  const [text, setText] = useState(current ? String(current / 100) : '');
  const [error, setError] = useState<string | null>(null);
  const amount = parseAmount(text);

  const save = async (value: number | null) => {
    try {
      await api.setSavingsTarget(value);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <Sheet
      title="Monthly savings target"
      onClose={onClose}
      onSubmit={() => (amount === null ? setError('Enter an amount greater than zero') : save(amount))}
      actions={
        <>
          {current !== null && (
            <button type="button" className="btn ghost danger-text" onClick={() => save(null)}>
              Remove
            </button>
          )}
          <button type="submit" className="btn primary">
            Save
          </button>
        </>
      }
    >
      <p className="muted small rec-hint">
        This is kept out of “left to spend” from the start of each month. Money you invest counts towards it.
      </p>
      <label className="field amount-field">
        <span>Set aside every month</span>
        <input autoFocus inputMode="decimal" placeholder="0" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" />
      </label>
      {amount !== null && (
        <p className={amount > income ? 'form-error' : 'muted small rec-hint'}>
          {amount > income
            ? `That’s more than this month’s ${money(income)}.`
            : `${((amount / income) * 100).toFixed(0)}% of this month’s ${money(income)}.`}
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </Sheet>
  );
}

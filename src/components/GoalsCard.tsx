import { useEffect, useState } from 'react';
import type { GoalItem } from '../types';
import { api } from '../api';
import { dateLabel, money, monthLabel, parseAmount, parseBalance, todayISO } from '../format';
import { Sheet } from './Sheet';
import type { ToastMsg } from './Toast';

interface Props {
  version: number;
  notify: (m: ToastMsg) => void;
}

export function goalNote(g: GoalItem): string {
  if (!g.remaining) return 'You’ve reached this goal.';
  const parts: string[] = [];
  if (g.finishMonth) parts.push(`At about ${money(g.perMonth, { short: true })} a month, you’ll get there in ${monthLabel(g.finishMonth)}.`);
  else if (!g.contributions.length) parts.push('Add money to see when you’ll get there.');
  if (g.deadline && g.neededPerMonth !== null) {
    const late = g.deadline < todayISO();
    if (late) parts.push(`Your target date was ${dateLabel(g.deadline)}.`);
    else
      parts.push(
        g.perMonth >= g.neededPerMonth
          ? `On track for ${dateLabel(g.deadline)}.`
          : `To make ${dateLabel(g.deadline)}, save ${money(g.neededPerMonth, { short: true })} a month.`,
      );
  }
  return parts.join(' ');
}

export function GoalsCard({ version, notify }: Props) {
  const [goals, setGoals] = useState<GoalItem[] | null>(null);
  const [editing, setEditing] = useState<GoalItem | 'new' | null>(null);
  const [adding, setAdding] = useState<GoalItem | null>(null);
  useEffect(() => {
    let live = true;
    api.goals().then((r) => live && setGoals(r));
    return () => {
      live = false;
    };
  }, [version]);

  if (!goals) return null;
  return (
    <div className="card">
      <div className="card-head">
        <h3>Goals</h3>
        <button className="link-btn" onClick={() => setEditing('new')}>
          New goal
        </button>
      </div>
      {goals.length === 0 ? (
        <p className="muted goal-empty">Saving for something, like an emergency fund or a trip? Track it here.</p>
      ) : (
        <ul className="goals">
          {goals.map((g) => (
            <li key={g.id}>
              <button className="goal-main" onClick={() => setEditing(g)} aria-label={`Edit ${g.name}`}>
                <span className="hbar-label">
                  <span className="txn-name">{g.name}</span>
                  <span className="num">
                    {money(g.saved, { short: true })} <span className="muted">/ {money(g.target, { short: true })}</span>
                  </span>
                </span>
                <span className="hbar-track" role="progressbar" aria-valuenow={Math.floor((g.saved / g.target) * 100)} aria-valuemin={0} aria-valuemax={100}>
                  <span className={g.remaining ? 'hbar-fill' : 'hbar-fill status-good'} style={{ width: `${Math.min(100, (g.saved / g.target) * 100)}%` }} />
                </span>
              </button>
              <div className="goal-foot">
                <span className="muted small">{goalNote(g)}</span>
                <button className="btn" onClick={() => setAdding(g)} aria-label={`Add money to ${g.name}`}>
                  Add money
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {editing && <GoalForm initial={editing === 'new' ? null : editing} onClose={() => setEditing(null)} notify={notify} />}
      {adding && <MoneyForm goal={adding} onClose={() => setAdding(null)} notify={notify} />}
    </div>
  );
}

function GoalForm({ initial, onClose, notify }: { initial: GoalItem | null; onClose: () => void; notify: (m: ToastMsg) => void }) {
  const [name, setName] = useState(initial?.name ?? '');
  const [targetText, setTargetText] = useState(initial ? String(initial.target / 100) : '');
  const [startText, setStartText] = useState(initial?.startAmount ? String(initial.startAmount / 100) : '');
  const [deadline, setDeadline] = useState(initial?.deadline ?? '');
  const [removed, setRemoved] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const history = (initial?.contributions ?? []).filter((c) => !removed.includes(c.id));

  const submit = async () => {
    if (saving) return;
    const target = parseAmount(targetText);
    const startAmount = startText.trim() ? parseBalance(startText) : 0;
    if (!name.trim()) return setError('Give the goal a name, e.g. “Emergency fund”');
    if (target === null) return setError('Enter how much you want to save');
    if (startAmount === null) return setError('Check the amount already saved');
    setSaving(true);
    try {
      await api.saveGoal(initial?.id ?? null, { name, target, startAmount, deadline: deadline || null }, removed);
      notify({ text: `${initial ? 'Updated' : 'Added'} “${name.trim()}”` });
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  };

  return (
    <Sheet
      title={initial ? 'Edit goal' : 'New goal'}
      onClose={onClose}
      onSubmit={submit}
      actions={
        <>
          {initial && (
            <button
              type="button"
              className="btn ghost danger-text"
              onClick={async () => {
                const undo = await api.deleteGoal(initial.id);
                notify({ text: `Deleted “${initial.name}”`, action: { label: 'Undo', run: undo } });
                onClose();
              }}
            >
              Delete
            </button>
          )}
          <button type="submit" className="btn primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </>
      }
    >
      <label className="field">
        <span>What are you saving for?</span>
        <input autoFocus={!initial} placeholder="e.g. Emergency fund, Goa trip" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoComplete="off" />
      </label>
      <div className="row-2">
        <label className="field">
          <span>Target amount</span>
          <input inputMode="decimal" placeholder="0" value={targetText} onChange={(e) => setTargetText(e.target.value)} autoComplete="off" />
        </label>
        <label className="field">
          <span>Already saved</span>
          <input inputMode="decimal" placeholder="0" value={startText} onChange={(e) => setStartText(e.target.value)} autoComplete="off" />
        </label>
      </div>
      <label className="field">
        <span>Target date (optional)</span>
        <input type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
      </label>
      {history.length > 0 && (
        <div>
          <h4 className="sub-head">Money added</h4>
          <ul className="bal-list">
            {history.map((c) => (
              <li key={c.id}>
                <span className="muted">{dateLabel(c.date)}</span>
                <span className="num">
                  {c.amount < 0 ? '−' : ''}
                  {money(Math.abs(c.amount))}
                </span>
                <button type="button" className="icon-btn" aria-label={`Remove ${money(Math.abs(c.amount))} from ${dateLabel(c.date)}`} onClick={() => setRemoved((r) => [...r, c.id])}>
                  ✕
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {removed.length > 0 && (
        <p className="muted small rec-hint">Removed when you save, along with any transaction that was logged with them.</p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </Sheet>
  );
}

function MoneyForm({ goal, onClose, notify }: { goal: GoalItem; onClose: () => void; notify: (m: ToastMsg) => void }) {
  const [out, setOut] = useState(false);
  const [text, setText] = useState('');
  const [date, setDate] = useState(todayISO());
  const [log, setLog] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    if (saving) return;
    const amount = parseAmount(text);
    if (amount === null) return setError('Enter an amount greater than zero');
    setSaving(true);
    try {
      await api.addToGoal(goal.id, out ? -amount : amount, date, log && !out);
      notify({ text: out ? `Took ${money(amount)} out of “${goal.name}”` : `Added ${money(amount)} to “${goal.name}”` });
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  };

  return (
    <Sheet
      title={goal.name}
      onClose={onClose}
      onSubmit={submit}
      actions={
        <button type="submit" className="btn primary" disabled={saving}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      }
    >
      <div className="segmented" role="radiogroup" aria-label="Direction">
        {[false, true].map((o) => (
          <button key={String(o)} type="button" role="radio" aria-checked={out === o} className={out === o ? 'seg active' : 'seg'} onClick={() => setOut(o)}>
            {o ? 'Take out' : 'Add money'}
          </button>
        ))}
      </div>
      <label className="field amount-field">
        <span>Amount</span>
        <input autoFocus inputMode="decimal" placeholder="0" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" />
      </label>
      <label className="field">
        <span>Date</span>
        <input type="date" value={date} max={todayISO()} onChange={(e) => setDate(e.target.value)} required />
      </label>
      {!out && (
        <label className="check">
          <input type="checkbox" checked={log} onChange={(e) => setLog(e.target.checked)} />
          Also log it as money set aside this month. Turn off if you’ve already logged it.
        </label>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </Sheet>
  );
}

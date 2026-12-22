import { useEffect, useState } from 'react';
import type { Split } from '../types';
import { api } from '../api';
import { equalPart, personLabel } from '../data/split';
import { money, parseAmount } from '../format';

/** What's being typed. Amounts are only used in custom mode. */
export interface SplitDraft {
  mode: Split['mode'];
  people: { key: number; name: string; amountText: string }[];
}

let nextKey = 0;
const person = (name = '', amountText = '') => ({ key: nextKey++, name, amountText });

export const toDraft = (split?: Split): SplitDraft | null =>
  split ? { mode: split.mode, people: split.people.map((p) => person(p.name, String(p.amount / 100))) } : null;

/** Unreadable amounts become 0, which the store rejects with a clear message. */
export const fromDraft = (d: SplitDraft | null): Split | undefined =>
  d ? { mode: d.mode, people: d.people.map((p) => ({ name: p.name, amount: parseAmount(p.amountText) ?? 0 })) } : undefined;

interface Props {
  /** Full transaction amount in minor units, or null while it isn't valid yet. */
  amount: number | null;
  value: SplitDraft | null;
  onChange: (d: SplitDraft | null) => void;
}

export function SplitEditor({ amount, value, onChange }: Props) {
  const [known, setKnown] = useState<string[]>([]);
  useEffect(() => {
    api.people().then(setKnown);
  }, []);

  const each = value && amount ? equalPart(amount, value.people.length) : 0;
  const others = !value
    ? 0
    : value.mode === 'equal'
      ? each * value.people.length
      : value.people.reduce((a, p) => a + (parseAmount(p.amountText) ?? 0), 0);
  const mine = (amount ?? 0) - others;

  const setPerson = (key: number, patch: Partial<SplitDraft['people'][number]>) =>
    value && onChange({ ...value, people: value.people.map((p) => (p.key === key ? { ...p, ...patch } : p)) });

  const remove = (key: number) => {
    if (!value) return;
    const people = value.people.filter((p) => p.key !== key);
    onChange(people.length ? { ...value, people } : null);
  };

  const setMode = (mode: Split['mode']) => {
    if (!value || mode === value.mode) return;
    // Going custom starts from the equal amounts, so you only change what differs.
    const people = mode === 'custom' && each > 0 ? value.people.map((p) => ({ ...p, amountText: String(each / 100) })) : value.people;
    onChange({ mode, people });
  };

  return (
    <fieldset className="field">
      <legend>Who is it for?</legend>
      <div className="chips">
        <button type="button" className={value ? 'chip' : 'chip active'} aria-pressed={!value} onClick={() => onChange(null)}>
          Just me
        </button>
        <button
          type="button"
          className={value ? 'chip active' : 'chip'}
          aria-pressed={Boolean(value)}
          onClick={() => !value && onChange({ mode: 'equal', people: [person()] })}
        >
          Shared
        </button>
      </div>

      {value && (
        <div
          className="split"
          onKeyDown={(e) => {
            // Enter in a name or amount means "done with this box", not "save the whole form".
            if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && e.target instanceof HTMLInputElement) {
              e.preventDefault();
              e.target.blur();
            }
          }}
        >
          <div className="split-head">
            <span className="muted small">
              {value.people.length + 1} people{amount ? `, ${money(amount)} in total` : ''}
            </span>
            <div className="chips">
              {(['equal', 'custom'] as const).map((m) => (
                <button type="button" key={m} className={value.mode === m ? 'chip active' : 'chip'} aria-pressed={value.mode === m} onClick={() => setMode(m)}>
                  {m === 'equal' ? 'Equal' : 'Custom'}
                </button>
              ))}
            </div>
          </div>

          <div className="split-row you">
            <span className="split-name">You</span>
            <span className={mine < 0 ? 'num over' : 'num'}>
              {mine < 0 ? `${money(-mine)} too much` : amount ? money(mine) : '–'}
            </span>
          </div>

          {value.people.map((p, i) => (
            <div key={p.key} className="split-row">
              <input
                className="split-name"
                list="split-people"
                placeholder={personLabel({ name: '' }, i)}
                aria-label={`Name of person ${i + 1}`}
                value={p.name}
                onChange={(e) => setPerson(p.key, { name: e.target.value })}
                maxLength={40}
                autoCapitalize="words"
                autoComplete="off"
              />
              {value.mode === 'custom' ? (
                <input
                  className="split-amount"
                  inputMode="decimal"
                  placeholder="0"
                  aria-label={`Share of ${personLabel(p, i)}`}
                  value={p.amountText}
                  onChange={(e) => setPerson(p.key, { amountText: e.target.value })}
                  autoComplete="off"
                />
              ) : (
                <span className="num">{amount ? money(each) : '–'}</span>
              )}
              <button type="button" className="icon-btn" aria-label={`Remove ${personLabel(p, i)}`} onClick={() => remove(p.key)}>
                ✕
              </button>
            </div>
          ))}
          <datalist id="split-people">
            {known
              .filter((n) => !value.people.some((p) => p.name === n))
              .map((n) => (
                <option key={n} value={n} />
              ))}
          </datalist>

          <button type="button" className="btn split-add" onClick={() => onChange({ ...value, people: [...value.people, person()] })}>
            + Add person
          </button>
        </div>
      )}
    </fieldset>
  );
}

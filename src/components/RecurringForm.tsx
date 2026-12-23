import { useEffect, useRef, useState } from 'react';
import {
  FREQUENCIES,
  FREQUENCY_LABELS,
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABELS,
  type Category,
  type Frequency,
  type Necessity,
  type PaymentMethod,
  type RecurringInput,
  type RecurringItem,
  type Transaction,
  type TxnType,
} from '../types';
import { api, previewNext } from '../api';
import { SHEET_OPENED } from './Sheet';
import { SplitEditor, fromDraft, toDraft } from './SplitEditor';
import { addDays, describeSchedule, isRealDate, occurrences } from '../data/recurrence';
import { futureLabel, parseAmount, todayISO } from '../format';

interface Props {
  initial: RecurringItem | null;
  categories: Category[];
  onClose: () => void;
  onSaved: (name: string, isNew: boolean, posted: Transaction[]) => void;
  onDelete: (r: RecurringItem) => void;
}

export function RecurringForm({ initial, categories, onClose, onSaved, onDelete }: Props) {
  // When editing, show the next date rather than the original first one: that's the one you'd change.
  const shownDate = initial ? (initial.nextDate ?? initial.startDate) : todayISO();

  const [type, setType] = useState<TxnType>(initial?.type ?? 'debit');
  const [amountText, setAmountText] = useState(initial ? String(initial.amount / 100) : '');
  const [name, setName] = useState(initial?.name ?? '');
  const [categoryId, setCategoryId] = useState(initial?.categoryId ?? '');
  const [frequency, setFrequency] = useState<Frequency>(initial?.frequency ?? 'monthly');
  const [date, setDate] = useState(shownDate);
  const [endDate, setEndDate] = useState(initial?.endDate ?? '');
  const [method, setMethod] = useState<PaymentMethod>(initial?.paymentMethod ?? 'upi');
  const [necessity, setNecessity] = useState<Necessity | null>(initial?.necessity ?? null);
  const [split, setSplit] = useState(() => toDraft(initial?.split));
  const [paused, setPaused] = useState(initial?.paused ?? false);
  const [backfill, setBackfill] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const amountRef = useRef<HTMLInputElement>(null);

  const options = categories.filter((c) => c.kind === (type === 'debit' ? 'expense' : 'income'));

  // Leaving the date and frequency alone keeps the original schedule (so "the 31st" survives February).
  const keepsSchedule = initial && date === shownDate && frequency === initial.frequency;
  const startDate = keepsSchedule ? initial.startDate : date;

  const validDate = isRealDate(date);
  const missed =
    !initial && validDate && date < todayISO()
      ? occurrences({ startDate: date, frequency, endDate: endDate || null }, date, addDays(todayISO(), -1)).length
      : 0;
  const next = validDate ? previewNext({ startDate, frequency, endDate: endDate || null, paused }, initial?.id) : null;

  const submit = async () => {
    setError(null);
    const amount = parseAmount(amountText);
    if (amount === null) return setError('Enter an amount greater than zero');
    if (!name.trim()) return setError('Give it a name, e.g. “House rent”');
    if (!options.some((c) => c.id === categoryId)) return setError('Pick a category');
    const input: RecurringInput = {
      name,
      amount,
      type,
      categoryId,
      paymentMethod: method,
      necessity,
      notes: initial?.notes ?? '',
      tags: initial?.tags ?? [],
      split: fromDraft(split),
      frequency,
      startDate,
      endDate: endDate || null,
      paused,
    };
    setSaving(true);
    try {
      const { rule, posted } = initial
        ? await api.updateRecurring(initial.id, input)
        : await api.createRecurring(input, backfill && missed > 0);
      onSaved(rule.name, !initial, posted);
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  };

  const submitRef = useRef(submit);
  submitRef.current = submit;

  useEffect(() => {
    window.dispatchEvent(new Event(SHEET_OPENED));
    if (!initial) amountRef.current?.focus();
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [initial]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        submitRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rec-form-title"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="sheet-handle" aria-hidden />
        <div className="modal-head">
          <h2 id="rec-form-title">{initial ? 'Edit recurring' : 'New recurring'}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        <div className="segmented" role="radiogroup" aria-label="Direction">
          <button type="button" role="radio" aria-checked={type === 'debit'} className={type === 'debit' ? 'seg active debit' : 'seg'} onClick={() => setType('debit')}>
            − Debit <small>money out</small>
          </button>
          <button type="button" role="radio" aria-checked={type === 'credit'} className={type === 'credit' ? 'seg active credit' : 'seg'} onClick={() => setType('credit')}>
            + Credit <small>money in</small>
          </button>
        </div>

        <label className="field amount-field">
          <span>Amount</span>
          <input ref={amountRef} inputMode="decimal" placeholder="0" value={amountText} onChange={(e) => setAmountText(e.target.value)} autoComplete="off" />
        </label>

        <label className="field">
          <span>Name</span>
          <input
            placeholder={type === 'debit' ? 'e.g. House rent, Netflix, Index fund SIP' : 'e.g. Salary'}
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={120}
            autoCapitalize="sentences"
          />
        </label>

        <label className="field">
          <span>Category</span>
          <select value={options.some((c) => c.id === categoryId) ? categoryId : ''} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">Choose…</option>
            {options.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>

        <fieldset className="field">
          <legend>Repeats</legend>
          <div className="chips">
            {FREQUENCIES.map((f) => (
              <button type="button" key={f} className={frequency === f ? 'chip active' : 'chip'} aria-pressed={frequency === f} onClick={() => setFrequency(f)}>
                {FREQUENCY_LABELS[f]}
              </button>
            ))}
          </div>
        </fieldset>

        <div className="row-2">
          <label className="field">
            <span>{initial?.nextDate ? 'Next date' : 'First date'}</span>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </label>
          <label className="field">
            <span>Ends (optional)</span>
            <input type="date" value={endDate} min={startDate} onChange={(e) => setEndDate(e.target.value)} />
          </label>
        </div>

        {validDate && (
          <p className="muted small rec-hint">
            {describeSchedule(startDate, frequency)} ·{' '}
            {paused ? 'paused' : next ? `next ${futureLabel(next)}` : 'no dates left to add'}
          </p>
        )}

        {missed > 0 && (
          <label className="check">
            <input type="checkbox" checked={backfill} onChange={(e) => setBackfill(e.target.checked)} />
            Also add the {missed} earlier {missed === 1 ? 'entry' : 'entries'}. Leave off if you’ve already logged them.
          </label>
        )}

        <SplitEditor amount={parseAmount(amountText)} value={split} onChange={setSplit} />

        <fieldset className="field">
          <legend>Paid via</legend>
          <div className="chips">
            {PAYMENT_METHODS.map((m) => (
              <button type="button" key={m} className={method === m ? 'chip active' : 'chip'} aria-pressed={method === m} onClick={() => setMethod(m)}>
                {PAYMENT_METHOD_LABELS[m]}
              </button>
            ))}
          </div>
        </fieldset>

        {type === 'debit' && (
          <fieldset className="field">
            <legend>Is it a need or a want?</legend>
            <div className="chips">
              {(['need', 'want'] as const).map((n) => (
                <button type="button" key={n} className={necessity === n ? 'chip active' : 'chip'} aria-pressed={necessity === n} onClick={() => setNecessity(necessity === n ? null : n)}>
                  {n === 'need' ? 'Need' : 'Want'}
                </button>
              ))}
            </div>
          </fieldset>
        )}

        {initial && (
          <>
            <label className="check">
              <input type="checkbox" checked={paused} onChange={(e) => setPaused(e.target.checked)} />
              Pause: add nothing until I turn this off
            </label>
            <p className="muted small rec-hint">Changes apply to future entries. Ones already added stay as they are.</p>
          </>
        )}

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}

        <div className="modal-actions">
          {initial && (
            <button type="button" className="btn ghost danger-text" onClick={() => onDelete(initial)}>
              Delete
            </button>
          )}
          <button type="submit" className="btn primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}

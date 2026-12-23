import { useEffect, useMemo, useRef, useState } from 'react';
import {
  FREQUENCIES,
  FREQUENCY_LABELS,
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABELS,
  type Category,
  type Frequency,
  type Necessity,
  type PaymentMethod,
  type Transaction,
  type TxnType,
} from '../types';
import { api, type Suggestion } from '../api';
import { SHEET_OPENED } from './Sheet';
import { SplitEditor, fromDraft, toDraft } from './SplitEditor';
import { describeSchedule, isScheduledTxnId } from '../data/recurrence';
import { isEmiTxnId } from '../data/emi';
import { money, parseAmount, todayISO } from '../format';

interface Props {
  initial: Transaction | null;
  /** Starting values for a new entry. */
  preset?: { type: TxnType; date: string; categoryId: string } | null;
  categories: Category[];
  onClose: () => void;
  onSaved: (t: Transaction, isNew: boolean) => void;
  onDelete: (t: Transaction) => void;
  /** Switch to entering a whole credit card bill. */
  onAddBill: () => void;
}

const LAST_METHOD_KEY = 'ledger.lastPaymentMethod';

function readLastMethod(): PaymentMethod {
  try {
    const v = localStorage.getItem(LAST_METHOD_KEY) as PaymentMethod | null;
    return v && PAYMENT_METHODS.includes(v) ? v : 'upi';
  } catch {
    return 'upi';
  }
}

export function TransactionForm({ initial, preset, categories, onClose, onSaved, onDelete, onAddBill }: Props) {
  const [type, setType] = useState<TxnType>(initial?.type ?? preset?.type ?? 'debit');
  const [amountText, setAmountText] = useState(initial ? String(initial.amount / 100) : '');
  const [name, setName] = useState(initial?.name ?? '');
  const [categoryId, setCategoryId] = useState<string>(initial?.categoryId ?? preset?.categoryId ?? '');
  const [date, setDate] = useState(initial?.date ?? preset?.date ?? todayISO());
  const [method, setMethod] = useState<PaymentMethod>(initial?.paymentMethod ?? readLastMethod());
  const [necessity, setNecessity] = useState<Necessity | null>(initial?.necessity ?? null);
  const [tagsText, setTagsText] = useState(initial?.tags.join(', ') ?? '');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [showMore, setShowMore] = useState(Boolean(initial?.notes || initial?.tags.length));
  const [split, setSplit] = useState(() => toDraft(initial?.split));
  const [repeat, setRepeat] = useState<Frequency | ''>('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const categoryTouched = useRef(Boolean(initial));
  const amountRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    window.dispatchEvent(new Event(SHEET_OPENED));
    api.suggestions().then(setSuggestions).catch(() => {});
    if (!initial) amountRef.current?.focus();
    // Stop the page behind the sheet from scrolling on phones.
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [initial]);

  const submitRef = useRef<(addAnother: boolean) => void>(() => {});

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        submitRef.current(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  /** Entered on a credit card bill, so it's dated with the bill. */
  const onBill = Boolean(initial?.bill && !initial.bill.linked);
  const kind = type === 'debit' ? 'expense' : 'income';
  const options = useMemo(() => categories.filter((c) => c.kind === kind), [categories, kind]);

  // Keep the selected category valid when switching debit ↔ credit.
  useEffect(() => {
    if (categoryId !== '' && !options.some((c) => c.id === categoryId)) setCategoryId('');
  }, [options, categoryId]);

  const parsed = parseAmount(amountText);
  const showsSum = /\d[+-]/.test(amountText.replace(/\s/g, '')) && parsed !== null;

  const onNameChange = (v: string) => {
    setName(v);
    // Picking a name you've used before fills in how you usually log it.
    const match = suggestions.find((s) => s.name.toLowerCase() === v.trim().toLowerCase() && s.type === type);
    if (match && !categoryTouched.current) {
      setCategoryId(match.categoryId);
      setMethod(match.paymentMethod);
      if (match.necessity) setNecessity(match.necessity);
    }
  };

  const submit = async (addAnother: boolean) => {
    setError(null);
    if (parsed === null) return setError('Enter an amount greater than zero');
    if (!name.trim()) return setError('Give it a name, e.g. “Swiggy dinner”');
    if (categoryId === '') return setError('Pick a category');

    const payload = {
      name: name.trim(),
      amount: parsed,
      type,
      categoryId,
      date,
      paymentMethod: method,
      necessity: type === 'debit' ? necessity : null,
      notes,
      split: fromDraft(split),
      tags: tagsText.split(/[,#]/).map((t) => t.trim()).filter(Boolean),
    };

    setSaving(true);
    try {
      const saved = initial ? await api.updateTransaction(initial.id, payload) : repeat
          ? await api.createRepeating(payload, repeat)
          : await api.createTransaction(payload);
      try {
        localStorage.setItem(LAST_METHOD_KEY, method);
      } catch {
        /* ignore */
      }
      onSaved(saved, !initial);
      if (addAnother) {
        setAmountText('');
        setName('');
        setNotes('');
        setTagsText('');
        setNecessity(null);
        setRepeat('');
        setSplit(null);
        categoryTouched.current = false;
        api.suggestions().then(setSuggestions).catch(() => {});
        amountRef.current?.focus();
      } else {
        onClose();
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  submitRef.current = submit;

  const nameSuggestions =suggestions.filter((s) => s.type === type).slice(0, 50);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="txn-form-title"
        onSubmit={(e) => {
          e.preventDefault();
          submit(false);
        }}
      >
        <div className="sheet-handle" aria-hidden />
        <div className="modal-head">
          <h2 id="txn-form-title">{initial ? 'Edit transaction' : 'New transaction'}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        {!initial && !preset && (
          <button type="button" className="link-btn" onClick={onAddBill}>
            Enter a whole credit card bill instead
          </button>
        )}

        <div className="segmented" role="radiogroup" aria-label="Direction">
          <button
            type="button"
            role="radio"
            aria-checked={type === 'debit'}
            className={type === 'debit' ? 'seg active debit' : 'seg'}
            onClick={() => setType('debit')}
          >
            − Debit <small>money out</small>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={type === 'credit'}
            className={type === 'credit' ? 'seg active credit' : 'seg'}
            onClick={() => setType('credit')}
          >
            + Credit <small>money in</small>
          </button>
        </div>

        <label className="field amount-field">
          <span>Amount</span>
          <input
            ref={amountRef}
            inputMode="decimal"
            enterKeyHint="next"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
                e.preventDefault();
                nameRef.current?.focus();
              }
            }}
            placeholder="0"
            value={amountText}
            onChange={(e) => setAmountText(e.target.value)}
            autoComplete="off"
          />
          {showsSum && <small className="hint">= {money(parsed!)}</small>}
        </label>

        <label className="field">
          <span>Name</span>
          <input
            ref={nameRef}
            list="txn-names"
            placeholder={type === 'debit' ? 'e.g. Swiggy dinner, Uber to office' : 'e.g. December salary'}
            value={name}
            onChange={(e) => onNameChange(e.target.value)}
            maxLength={120}
            autoCapitalize="sentences"
            enterKeyHint="done"
          />
          <datalist id="txn-names">
            {nameSuggestions.map((s) => (
              <option key={s.name} value={s.name} />
            ))}
          </datalist>
        </label>

        <div className="row-2">
          <label className="field">
            <span>Category</span>
            <select
              value={categoryId}
              onChange={(e) => {
                categoryTouched.current = true;
                setCategoryId(e.target.value);
              }}
            >
              <option value="">Choose…</option>
              {options.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Date</span>
            <input type="date" value={date} max={todayISO()} disabled={onBill} onChange={(e) => setDate(e.target.value)} />
          </label>
        </div>

        <SplitEditor amount={parsed} value={split} onChange={setSplit} />

        <fieldset className="field">
          <legend>Paid via</legend>
          <div className="chips">
            {PAYMENT_METHODS.map((m) => (
              <button
                type="button"
                key={m}
                className={method === m ? 'chip active' : 'chip'}
                aria-pressed={method === m}
                onClick={() => setMethod(m)}
              >
                {PAYMENT_METHOD_LABELS[m]}
              </button>
            ))}
          </div>
        </fieldset>

        {type === 'debit' && (
          <fieldset className="field">
            <legend>Was it a need or a want?</legend>
            <div className="chips">
              {(['need', 'want'] as const).map((n) => (
                <button
                  type="button"
                  key={n}
                  className={necessity === n ? 'chip active' : 'chip'}
                  aria-pressed={necessity === n}
                  onClick={() => setNecessity(necessity === n ? null : n)}
                >
                  {n === 'need' ? 'Need' : 'Want'}
                </button>
              ))}
            </div>
          </fieldset>
        )}

        {onBill && <p className="muted small rec-hint">Part of a credit card bill, so it keeps the bill’s date.</p>}
        {initial?.bill?.linked && <p className="muted small rec-hint">Also ticked on a credit card bill. It counts once, on its own date.</p>}

        {initial ? (
          !onBill && isScheduledTxnId(initial.id) && (
            <p className="muted small rec-hint">↻ Part of {isEmiTxnId(initial.id) ? 'an EMI plan' : 'a recurring transaction'}. Changes here affect only this entry.</p>
          )
        ) : (
          <label className="field">
            <span>Repeat</span>
            <select value={repeat} onChange={(e) => setRepeat(e.target.value as Frequency | '')}>
              <option value="">Doesn’t repeat</option>
              {FREQUENCIES.map((f) => (
                <option key={f} value={f}>
                  {FREQUENCY_LABELS[f]}
                </option>
              ))}
            </select>
            {repeat && date && <small className="hint">{describeSchedule(date, repeat)}, starting after today</small>}
          </label>
        )}

        {showMore ? (
          <>
            <label className="field">
              <span>Tags</span>
              <input
                placeholder="comma separated — e.g. goa-trip, office"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
              />
            </label>
            <label className="field">
              <span>Notes</span>
              <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />
            </label>
          </>
        ) : (
          <button type="button" className="link-btn" onClick={() => setShowMore(true)}>
            + Tags & notes
          </button>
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
          {!initial && (
            <button type="button" className="btn" disabled={saving} onClick={() => submit(true)}>
              Save & add <span className="hide-sm">another</span><span className="show-sm">more</span>
            </button>
          )}
          <button type="submit" className="btn primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
        <p className="kbd-hint">
          <kbd>Ctrl</kbd> + <kbd>Enter</kbd> to save · <kbd>Esc</kbd> to close
        </p>
      </form>
    </div>
  );
}

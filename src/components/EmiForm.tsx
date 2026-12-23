import { useState } from 'react';
import { EMI_RATE_TYPES, type Category, type EmiItem, type EmiRateType, type Necessity, type Transaction } from '../types';
import { api } from '../api';
import { emiSchedule } from '../data/emi';
import { isRealDate } from '../data/recurrence';
import { money, parseAmount, parseBalance, todayISO } from '../format';
import { Sheet } from './Sheet';
import { CostTable } from './EmiCard';

interface Props {
  initial: EmiItem | null;
  categories: Category[];
  onClose: () => void;
  onSaved: (name: string, isNew: boolean, posted: Transaction[]) => void;
}

export const percent = (v: number) => `${+v.toFixed(2)}%`;

const RATE_LABELS: Record<EmiRateType, string> = { reducing: 'Reducing', flat: 'Flat', no_cost: 'No-cost' };
const RATE_HINTS: Record<EmiRateType, string> = {
  reducing: 'Interest each month only on what you still owe. This is how most card EMIs work.',
  flat: 'Interest on the full amount for the whole period, even as you pay it off. Costs far more than the same reducing rate.',
  no_cost: 'The EMIs add up to the price, because a discount covers the interest. The bank still charges GST on that interest.',
};

/** "15.99" → 15.99; blank → null. */
function parsePercent(s: string) {
  const v = s.trim().replace('%', '');
  return /^\d*\.?\d+$/.test(v) && Number(v) <= 100 ? Number(v) : null;
}

export function EmiForm({ initial, categories, onClose, onSaved }: Props) {
  const [name, setName] = useState(initial?.name ?? '');
  const [amountText, setAmountText] = useState(initial ? String(initial.principal / 100) : '');
  const [rateType, setRateType] = useState<EmiRateType>(initial?.rateType ?? 'reducing');
  const [rateText, setRateText] = useState(initial ? String(initial.annualRate) : '');
  const [monthsText, setMonthsText] = useState(initial ? String(initial.months) : '');
  const [feeText, setFeeText] = useState(initial?.fee ? String(initial.fee / 100) : '');
  const [gstText, setGstText] = useState(initial ? String(initial.gstRate) : '18');
  const [firstDate, setFirstDate] = useState(initial?.firstDate ?? '');
  const [categoryId, setCategoryId] = useState(initial?.categoryId ?? '');
  const [necessity, setNecessity] = useState<Necessity | null>(initial?.necessity ?? null);
  const [backfill, setBackfill] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const principal = parseAmount(amountText);
  const annualRate = parsePercent(rateText);
  const months = /^\d{1,3}$/.test(monthsText.trim()) && +monthsText >= 1 && +monthsText <= 120 ? +monthsText : null;
  const fee = feeText.trim() ? parseBalance(feeText) : 0;
  const gstRate = gstText.trim() ? parsePercent(gstText) : 0;
  const dateOk = isRealDate(firstDate);

  const terms =
    principal !== null && annualRate !== null && months !== null && fee !== null && gstRate !== null && principal >= months * 100
      ? { principal, rateType, annualRate, months, fee, gstRate, firstDate: dateOk ? firstDate : todayISO() }
      : null;
  const schedule = terms && emiSchedule(terms);
  const first = schedule?.instalments[0];
  const lastEmi = schedule?.instalments.at(-1);
  const today = todayISO();
  const earlier = schedule && dateOk && !initial ? schedule.instalments.filter((x) => x.date < today).length : 0;

  const submit = async () => {
    if (saving) return;
    if (!name.trim()) return setError('Say what you bought, e.g. “iPhone”');
    if (principal === null) return setError('Enter the amount turned into EMIs');
    if (annualRate === null) return setError('Enter the yearly interest rate (0 if there’s none)');
    if (months === null) return setError('Enter the number of months, up to 120');
    if (fee === null) return setError('Check the processing fee');
    if (gstRate === null) return setError('Check the GST rate');
    if (!dateOk) return setError('Pick the date of the first EMI');
    if (!categoryId) return setError('Pick a category');
    setSaving(true);
    try {
      const input = { name, principal, rateType, annualRate, months, fee, gstRate, firstDate, categoryId, necessity };
      const { posted } = await api.saveEmi(initial?.id ?? null, input, backfill && earlier > 0);
      onSaved(name.trim(), !initial, posted);
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  };

  return (
    <Sheet
      title={initial ? 'Edit EMI' : 'New credit card EMI'}
      onClose={onClose}
      onSubmit={submit}
      actions={
        <button type="submit" className="btn primary" disabled={saving}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      }
    >
      <label className="field">
        <span>What did you buy?</span>
        <input autoFocus={!initial} placeholder="e.g. iPhone, Washing machine" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoComplete="off" />
      </label>
      <label className="field amount-field">
        <span>{rateType === 'no_cost' ? 'Price you pay' : 'Amount turned into EMIs'}</span>
        <input inputMode="decimal" placeholder="0" value={amountText} onChange={(e) => setAmountText(e.target.value)} autoComplete="off" />
      </label>
      <div className="field">
        <span id="emi-interest">Interest</span>
        <div className="segmented three" role="radiogroup" aria-labelledby="emi-interest">
          {EMI_RATE_TYPES.map((r) => (
            <button key={r} type="button" role="radio" aria-checked={rateType === r} className={rateType === r ? 'seg active' : 'seg'} onClick={() => setRateType(r)}>
              {RATE_LABELS[r]}
            </button>
          ))}
        </div>
        <small className="hint">{RATE_HINTS[rateType]}</small>
      </div>
      <div className="row-2 keep">
        <label className="field">
          <span>Rate (% a year)</span>
          <input inputMode="decimal" placeholder="e.g. 15.99" value={rateText} onChange={(e) => setRateText(e.target.value)} autoComplete="off" />
        </label>
        <label className="field">
          <span>Months</span>
          <input inputMode="numeric" placeholder="e.g. 12" value={monthsText} onChange={(e) => setMonthsText(e.target.value)} autoComplete="off" />
        </label>
      </div>
      <div className="row-2 keep">
        <label className="field">
          <span>Processing fee, before GST</span>
          <input inputMode="decimal" placeholder="0" value={feeText} onChange={(e) => setFeeText(e.target.value)} autoComplete="off" />
        </label>
        <label className="field">
          <span>GST (%)</span>
          <input inputMode="decimal" value={gstText} onChange={(e) => setGstText(e.target.value)} autoComplete="off" />
        </label>
      </div>
      <div className="row-2">
        <label className="field">
          <span>First EMI date</span>
          <input type="date" value={firstDate} onChange={(e) => setFirstDate(e.target.value)} />
        </label>
        <label className="field">
          <span>Category</span>
          <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">Choose…</option>
            {categories
              .filter((c) => c.kind === 'expense')
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </select>
        </label>
      </div>
      <fieldset className="field">
        <legend>Was it a need or a want?</legend>
        <div className="chips">
          {(['need', 'want'] as const).map((n) => (
            <button type="button" key={n} className={necessity === n ? 'chip active' : 'chip'} aria-pressed={necessity === n} onClick={() => setNecessity(necessity === n ? null : n)}>
              {n === 'need' ? 'Need' : 'Want'}
            </button>
          ))}
        </div>
      </fieldset>
      {earlier > 0 && (
        <label className="check">
          <input type="checkbox" checked={backfill} onChange={(e) => setBackfill(e.target.checked)} />
          Also add the {earlier === 1 ? 'EMI' : `${earlier} EMIs`} due before today. Leave off if you’ve already logged them.
        </label>
      )}

      {schedule && first && lastEmi && terms && (
        <div className="split emi-preview" aria-live="polite">
          <div className="tile-label">Each month</div>
          <div className="emi-monthly num">
            {money(schedule.emi)}
            {schedule.interestGst > 0 && <span className="muted small"> + GST on interest</span>}
          </div>
          {schedule.interestGst > 0 && first.total !== lastEmi.total && (
            <p className="muted small emi-line">
              {money(first.total)} in the first month, {money(lastEmi.total)} in the last.
            </p>
          )}
          <CostTable emi={{ schedule, principal: terms.principal, rateType }} />
          {schedule.reducingEquivalent !== null && terms.annualRate > 0 && (
            <p className="small emi-line">
              {percent(terms.annualRate)} flat is really about <strong>{percent(schedule.reducingEquivalent)}</strong> reducing.
            </p>
          )}
          {schedule.extra > 0 && (
            <p className="muted small emi-line">With every charge included, it costs about {percent(schedule.effectiveRate)} a year.</p>
          )}
        </div>
      )}
      <p className="muted small rec-hint">
        {initial
          ? 'Changes apply to EMIs that haven’t been added yet.'
          : 'Don’t log the purchase itself as well: the EMIs already add up to it.'}
        {fee ? ' The processing fee is added as its own entry with the first EMI.' : ''}
      </p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </Sheet>
  );
}

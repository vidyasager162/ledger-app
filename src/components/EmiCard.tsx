import { useState } from 'react';
import type { Category, EmiItem, Transaction } from '../types';
import { api } from '../api';
import { outstandingOn } from '../data/emi';
import { dateLabel, futureLabel, money, parseAmount, todayISO } from '../format';
import { Sheet } from './Sheet';
import { EmiForm, percent } from './EmiForm';
import type { ToastMsg } from './Toast';

interface Props {
  items: EmiItem[];
  categories: Category[];
  notify: (m: ToastMsg) => void;
  onPosted: (name: string, isNew: boolean, posted: Transaction[]) => void;
}

const RATE_NAMES = { reducing: 'reducing', flat: 'flat', no_cost: 'no-cost' } as const;

function standing(e: EmiItem) {
  if (e.closedOn) return e.closedOn === todayISO() ? 'Closed early today' : `Closed early on ${dateLabel(e.closedOn)}`;
  if (!e.next) return 'All paid';
  return `Next ${futureLabel(e.next.date)} · ${money(e.remaining, { short: true })} to go`;
}

export function EmiCard({ items, categories, notify, onPosted }: Props) {
  const [open, setOpen] = useState<EmiItem | null>(null);
  const [editing, setEditing] = useState<EmiItem | 'new' | null>(null);
  const [closing, setClosing] = useState<EmiItem | null>(null);
  const running = items.filter((e) => e.next);

  return (
    <div className="card emi-card">
      <div className="card-head">
        <h3>Credit card EMIs</h3>
        <button className="link-btn" onClick={() => setEditing('new')}>
          New EMI
        </button>
      </div>
      {items.length === 0 ? (
        <p className="muted goal-empty">Bought something on EMI? Add it once, and each month’s EMI is logged with its interest and GST.</p>
      ) : (
        <>
          {running.length > 1 && (
            <p className="muted small emi-total">
              <strong>{money(running.reduce((a, e) => a + e.outstanding, 0), { short: true })}</strong> still owed across {running.length} EMIs, before interest
            </p>
          )}
          <ul className="goals">
            {items.map((e) => (
              <li key={e.id} className={e.next ? undefined : 'emi-done'}>
                <button className="goal-main" onClick={() => setOpen(e)} aria-label={`Details of ${e.name}`}>
                  <span className="hbar-label">
                    <span className="txn-name">{e.name}</span>
                    <span className="num">
                      {e.next ? money(e.next.total) : money(e.schedule.emi)} <span className="muted">/ month</span>
                    </span>
                  </span>
                  <span className="hbar-track" role="progressbar" aria-label="EMIs paid" aria-valuenow={e.paidCount} aria-valuemin={0} aria-valuemax={e.months}>
                    <span className={e.next ? 'hbar-fill' : 'hbar-fill status-good'} style={{ width: `${(e.paidCount / e.months) * 100}%` }} />
                  </span>
                  <span className="emi-foot muted small">
                    <span>{standing(e)}</span>
                    <span>
                      {e.paidCount} of {e.months} paid
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {open && (
        <EmiDetails
          emi={open}
          onClose={() => setOpen(null)}
          onEdit={() => {
            setEditing(open);
            setOpen(null);
          }}
          onCloseEarly={() => {
            setClosing(open);
            setOpen(null);
          }}
          onDelete={async () => {
            setOpen(null);
            const undo = await api.deleteEmi(open.id);
            notify({ text: `Deleted “${open.name}”. EMIs already logged stay.`, action: { label: 'Undo', run: undo } });
          }}
        />
      )}
      {editing && <EmiForm initial={editing === 'new' ? null : editing} categories={categories} onClose={() => setEditing(null)} onSaved={onPosted} />}
      {closing && <CloseForm emi={closing} onClose={() => setClosing(null)} notify={notify} />}
    </div>
  );
}

function EmiDetails(p: { emi: EmiItem; onClose: () => void; onEdit: () => void; onCloseEarly: () => void; onDelete: () => void }) {
  const { emi: e } = p;
  const s = e.schedule;
  return (
    <Sheet
      title={e.name}
      onClose={p.onClose}
      onSubmit={p.onClose}
      actions={
        <>
          <button type="button" className="btn ghost danger-text" onClick={p.onDelete}>
            Delete
          </button>
          {e.next && (
            <button type="button" className="btn" onClick={p.onCloseEarly}>
              Close early
            </button>
          )}
          {!e.closedOn && (
            <button type="button" className="btn primary" onClick={p.onEdit}>
              Edit
            </button>
          )}
        </>
      }
    >
      <p className="muted emi-line">
        {e.months} months at {percent(e.annualRate)} {RATE_NAMES[e.rateType]}. {standing(e)}.
      </p>
      {e.next && (
        <div className="row-2 emi-figures">
          <div>
            <div className="tile-label">Still owed</div>
            <strong className="num">{money(e.outstanding)}</strong>
            <div className="muted small">before interest</div>
          </div>
          <div>
            <div className="tile-label">Left to pay</div>
            <strong className="num">{money(e.remaining)}</strong>
            <div className="muted small">with interest and GST</div>
          </div>
        </div>
      )}
      <CostTable emi={e} />
      <div>
        <h4 className="sub-head">Schedule</h4>
        <div className="emi-scroll">
          <table className="mini-table emi-schedule">
            <thead>
              <tr>
                <th>EMI</th>
                <th className="num">Principal</th>
                <th className="num">Interest</th>
                <th className="num">GST</th>
                <th className="num">Total</th>
              </tr>
            </thead>
            <tbody>
              {s.instalments.map((x) => (
                <tr key={x.n} className={x.n <= e.paidCount ? 'paid' : e.closedOn ? 'skipped' : undefined}>
                  <td>
                    {x.n <= e.paidCount && <span aria-label="Paid">✓ </span>}
                    {monthYear(x.date)}
                  </td>
                  <td className="num">{money(x.principal, { short: true })}</td>
                  <td className="num">{money(x.interest, { short: true })}</td>
                  <td className="num">{money(x.gst, { short: true })}</td>
                  <td className="num">{money(x.total, { short: true })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Sheet>
  );
}

function monthYear(date: string) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: '2-digit' });
}

/** Where the money goes over the whole plan. */
export function CostTable({ emi }: { emi: Pick<EmiItem, 'schedule' | 'principal' | 'rateType'> }) {
  const s = emi.schedule;
  const noCost = emi.rateType === 'no_cost';
  const rows: [string, number][] = [[noCost ? 'Price, interest included' : 'Purchase', emi.principal]];
  if (!noCost && s.interest) rows.push(['Interest', s.interest]);
  if (s.interestGst) rows.push([noCost ? `GST on ${money(s.interest, { short: true })} interest` : 'GST on interest', s.interestGst]);
  if (s.fee) rows.push([s.feeGst ? 'Processing fee + GST' : 'Processing fee', s.fee + s.feeGst]);
  return (
    <table className="mini-table">
      <tbody>
        {rows.map(([label, amount]) => (
          <tr key={label}>
            <td>{label}</td>
            <td className="num">{money(amount)}</td>
          </tr>
        ))}
        <tr className="emi-sum">
          <td>
            Total you pay
            {s.extra > 0 && <span className="muted small emi-extra">{money(s.extra)} more than the price</span>}
          </td>
          <td className="num">{money(s.total)}</td>
        </tr>
      </tbody>
    </table>
  );
}

function CloseForm({ emi, onClose, notify }: { emi: EmiItem; onClose: () => void; notify: (m: ToastMsg) => void }) {
  const [date, setDate] = useState(todayISO());
  const [text, setText] = useState(String(outstandingOn(emi.schedule, todayISO()) / 100));
  const [log, setLog] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    if (saving) return;
    const amount = log ? parseAmount(text) : null;
    if (log && amount === null) return setError('Enter what you paid to close it');
    setSaving(true);
    try {
      const undo = await api.closeEmi(emi.id, date, amount);
      notify({ text: `Closed “${emi.name}”`, action: { label: 'Undo', run: undo } });
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  };

  return (
    <Sheet
      title={`Close ${emi.name} early`}
      onClose={onClose}
      onSubmit={submit}
      actions={
        <button type="submit" className="btn primary" disabled={saving}>
          {saving ? 'Saving…' : 'Close EMI'}
        </button>
      }
    >
      <p className="muted emi-line">
        No more EMIs will be added. About {money(outstandingOn(emi.schedule, date))} of the principal is still owed; your bank usually adds a closing charge and GST.
      </p>
      <div className="row-2">
        <label className="field">
          <span>Amount paid to close</span>
          <input inputMode="decimal" value={text} disabled={!log} onChange={(e) => setText(e.target.value)} autoComplete="off" />
        </label>
        <label className="field">
          <span>Date</span>
          <input type="date" value={date} max={todayISO()} onChange={(e) => setDate(e.target.value)} required />
        </label>
      </div>
      <label className="check">
        <input type="checkbox" checked={log} onChange={(e) => setLog(e.target.checked)} />
        Log this payment as a transaction
      </label>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </Sheet>
  );
}

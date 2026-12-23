// The on-device data store. Every read and write happens here first, so the app is
// instant and works offline; sync.ts mirrors this data to GitHub in the background.

import {
  ACCOUNT_KINDS,
  EMI_RATE_TYPES,
  FREQUENCIES,
  PAYMENT_METHODS,
  type Account,
  type AccountInput,
  type Balance,
  type Bill,
  type BillInput,
  type BillView,
  type Category,
  type CategoryInput,
  type CategorySpend,
  type Contribution,
  type EmiInput,
  type EmiItem,
  type EmiPlan,
  type Frequency,
  type Goal,
  type GoalInput,
  type GoalItem,
  type MonthSummary,
  type Necessity,
  type NetWorth,
  type PaymentMethod,
  type PeopleSummary,
  type RecurringInput,
  type RecurringItem,
  type RecurringRule,
  type Settings,
  type Settlement,
  type SettlementInput,
  type StoredAccount,
  type StoredBalance,
  type StoredBill,
  type StoredCategory,
  type StoredContribution,
  type StoredEmi,
  type StoredGoal,
  type StoredRule,
  type StoredSettings,
  type StoredSettlement,
  type StoredTxn,
  type Transaction,
  type TransactionInput,
  type TxnType,
} from '../types';
import { idbGet, idbSet } from './idb';
import { myShare, normalizeSplit, othersShare, personLabel } from './split';
import { money, shiftMonth, todayISO } from '../format';
import { balanceId, computeNetWorth } from './networth';
import { isSaving } from './budget';
import { computePeople } from './people';
import { goalProgress, goalTxnId } from './goals';
import { emiProgress, emiSchedule, emiTxnId, isEmiTxnId } from './emi';
import { addDays, isRealDate, isScheduledTxnId, occurrenceId, occurrences } from './recurrence';

export interface LedgerData {
  transactions: Map<string, StoredTxn>;
  categories: Map<string, StoredCategory>;
  recurring: Map<string, StoredRule>;
  accounts: Map<string, StoredAccount>;
  balances: Map<string, StoredBalance>;
  settlements: Map<string, StoredSettlement>;
  goals: Map<string, StoredGoal>;
  contributions: Map<string, StoredContribution>;
  emis: Map<string, StoredEmi>;
  bills: Map<string, StoredBill>;
  settings: StoredSettings;
}

interface PersistedData {
  version: 1;
  transactions: StoredTxn[];
  categories: StoredCategory[];
  /** Absent in data saved before recurring transactions existed. */
  recurring?: StoredRule[];
  /** Absent in data saved before net worth existed. */
  accounts?: StoredAccount[];
  balances?: StoredBalance[];
  /** Absent in data saved before settling up and goals existed. */
  settlements?: StoredSettlement[];
  goals?: StoredGoal[];
  contributions?: StoredContribution[];
  /** Absent in data saved before EMIs existed. */
  emis?: StoredEmi[];
  /** Absent in data saved before credit card bills existed. */
  bills?: StoredBill[];
  settings: StoredSettings;
}

/** Timestamp for built-in defaults, so any real edit (from any device) wins over them. */
export const EPOCH = '1970-01-01T00:00:00.000Z';

// Fixed ids for built-in categories, so two devices that start fresh agree on them.
const DEFAULT_CATEGORIES: [string, string, 'expense' | 'income'][] = [
  ['exp-food', 'Food & Dining', 'expense'],
  ['exp-groceries', 'Groceries', 'expense'],
  ['exp-transport', 'Transport', 'expense'],
  ['exp-rent', 'Rent & Housing', 'expense'],
  ['exp-bills', 'Bills & Utilities', 'expense'],
  ['exp-shopping', 'Shopping', 'expense'],
  ['exp-entertainment', 'Entertainment', 'expense'],
  ['exp-subscriptions', 'Subscriptions', 'expense'],
  ['exp-health', 'Health', 'expense'],
  ['exp-education', 'Education', 'expense'],
  ['exp-travel', 'Travel', 'expense'],
  ['exp-personal-care', 'Personal Care', 'expense'],
  ['exp-gifts', 'Gifts & Donations', 'expense'],
  ['exp-investments', 'Savings & Investments', 'expense'],
  ['exp-other', 'Other', 'expense'],
  ['inc-salary', 'Salary', 'income'],
  ['inc-freelance', 'Freelance', 'income'],
  ['inc-refunds', 'Refunds & Cashback', 'income'],
  ['inc-interest', 'Interest & Dividends', 'income'],
  ['inc-other', 'Other Income', 'income'],
];

let data: LedgerData;
const listeners = new Set<() => void>();
let localChangeHandler: () => void = () => {};

export const nowISO = () => new Date().toISOString();

/** Random id. crypto.randomUUID needs HTTPS; getRandomValues works everywhere (e.g. LAN dev over http). */
export function newId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function freshData(): LedgerData {
  return {
    transactions: new Map(),
    categories: new Map(
      DEFAULT_CATEGORIES.map(([id, name, kind]) => [id, { id, name, kind, monthlyBudget: null, updatedAt: EPOCH }]),
    ),
    recurring: new Map(),
    accounts: new Map(),
    balances: new Map(),
    settlements: new Map(),
    goals: new Map(),
    contributions: new Map(),
    emis: new Map(),
    bills: new Map(),
    settings: { currency: 'INR', updatedAt: EPOCH },
  };
}

export async function initStore() {
  const saved = await idbGet<PersistedData>('data');
  data = saved
    ? {
        transactions: new Map(saved.transactions.map((t) => [t.id, t])),
        categories: new Map(saved.categories.map((c) => [c.id, c])),
        recurring: new Map((saved.recurring ?? []).map((r) => [r.id, r])),
        accounts: new Map((saved.accounts ?? []).map((a) => [a.id, a])),
        balances: new Map((saved.balances ?? []).map((b) => [b.id, b])),
        settlements: new Map((saved.settlements ?? []).map((s) => [s.id, s])),
        goals: new Map((saved.goals ?? []).map((g) => [g.id, g])),
        contributions: new Map((saved.contributions ?? []).map((c) => [c.id, c])),
        emis: new Map((saved.emis ?? []).map((e) => [e.id, e])),
        bills: new Map((saved.bills ?? []).map((b) => [b.id, b])),
        settings: saved.settings,
      }
    : freshData();
  // Ask the browser not to evict our storage under pressure (granted silently for installed apps).
  navigator.storage?.persist?.().catch(() => {});
}

/** Drops `split: undefined`, so an unshared record looks the same however it was made. */
function tidy<T extends { split?: unknown }>(r: T): T {
  if (r.split === undefined) delete r.split;
  return r;
}

async function persist() {
  const out: PersistedData = {
    version: 1,
    transactions: [...data.transactions.values()],
    categories: [...data.categories.values()],
    recurring: [...data.recurring.values()],
    accounts: [...data.accounts.values()],
    balances: [...data.balances.values()],
    settlements: [...data.settlements.values()],
    goals: [...data.goals.values()],
    contributions: [...data.contributions.values()],
    emis: [...data.emis.values()],
    bills: [...data.bills.values()],
    settings: data.settings,
  };
  await idbSet('data', out);
}

/** Save and notify. `local` = the user changed something here (needs pushing to GitHub). */
export async function commit(local: boolean) {
  await persist();
  listeners.forEach((l) => l());
  if (local) localChangeHandler();
}

export function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function onLocalChange(fn: () => void) {
  localChangeHandler = fn;
}

/** Live data, for the sync engine. */
export const getData = () => data;

// ---------- helpers ----------

const isLiveTxn = (t: StoredTxn): t is Transaction => !('deleted' in t);
const isLiveCat = (c: StoredCategory): c is Category => !('deleted' in c);
const liveTxns = () => [...data.transactions.values()].filter(isLiveTxn);
const isLiveRule = (r: StoredRule): r is RecurringRule => !('deleted' in r);
const liveRules = () => [...data.recurring.values()].filter(isLiveRule);
const liveCats = () => [...data.categories.values()].filter(isLiveCat);

const liveAccounts = () => [...data.accounts.values()].filter((a): a is Account => !('deleted' in a));
const liveBalances = () => [...data.balances.values()].filter((b): b is Balance => !('deleted' in b));

const liveSettlements = () => [...data.settlements.values()].filter((s): s is Settlement => !('deleted' in s));
const liveGoals = () => [...data.goals.values()].filter((g): g is Goal => !('deleted' in g));
const liveContributions = () => [...data.contributions.values()].filter((c): c is Contribution => !('deleted' in c));
const liveEmis = () => [...data.emis.values()].filter((e): e is EmiPlan => !('deleted' in e));
const liveBills = () => [...data.bills.values()].filter((b): b is Bill => !('deleted' in b));
/** The bill a transaction is on, if that bill still exists. */
function billOf(t: Transaction): Bill | undefined {
  const b = t.bill && data.bills.get(t.bill.id);
  return b && !('deleted' in b) ? b : undefined;
}
/** Entered as part of a bill, rather than logged on its own and linked to one. */
const isBillItem = (t: Transaction) => Boolean(t.bill && !t.bill.linked && billOf(t));
const savingIds = () => new Set(liveCats().filter(isSaving).map((c) => c.id));

function checkPastDate(date: string) {
  if (!isRealDate(date) || date < '2000-01-01') throw new Error('Pick a valid date');
  if (date > todayISO()) throw new Error('The date can’t be in the future');
}

/** Records balances in memory; callers commit. */
function setBalances(date: string, entries: { accountId: string; amount: number }[]) {
  if (!isRealDate(date) || date < '2000-01-01') throw new Error('Pick a valid date');
  if (date > todayISO()) throw new Error('A balance can’t be dated in the future');
  for (const e of entries)
    if (!Number.isInteger(e.amount) || e.amount < 0) throw new Error('Enter the balance (0 is fine)');
  const ts = nowISO();
  for (const e of entries) {
    const id = balanceId(e.accountId, date);
    data.balances.set(id, { id, accountId: e.accountId, date, amount: e.amount, updatedAt: ts });
  }
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function validateTxn(b: TransactionInput): TransactionInput {
  const name = (b.name ?? '').trim();
  if (!name) throw new Error('Name is required');
  if (name.length > 120) throw new Error('Name is too long');
  if (!Number.isInteger(b.amount) || b.amount <= 0) throw new Error('Amount must be greater than zero');
  if (b.type !== 'debit' && b.type !== 'credit') throw new Error('Type must be debit or credit');
  const cat = data.categories.get(b.categoryId);
  if (!cat || !isLiveCat(cat)) throw new Error('Pick a valid category');
  if (!DATE_RE.test(b.date) || Number.isNaN(Date.parse(b.date))) throw new Error('Pick a valid date');
  if (!PAYMENT_METHODS.includes(b.paymentMethod)) throw new Error('Unknown payment method');
  const necessity: Necessity | null = b.type === 'credit' ? null : b.necessity === 'need' || b.necessity === 'want' ? b.necessity : null;
  const tags = [...new Set((b.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean))].slice(0, 20);
  return {
    name,
    amount: b.amount,
    type: b.type,
    categoryId: b.categoryId,
    date: b.date,
    paymentMethod: b.paymentMethod,
    necessity,
    notes: (b.notes ?? '').trim().slice(0, 1000),
    tags,
    // Always set, so that un-sharing a transaction clears its old split.
    split: normalizeSplit(b.split, b.amount),
  };
}

function validateCategory(b: CategoryInput, selfId?: string): CategoryInput {
  const name = (b.name ?? '').trim();
  if (!name) throw new Error('Category name is required');
  if (name.length > 40) throw new Error('Category name is too long');
  if (b.kind !== 'expense' && b.kind !== 'income') throw new Error('Kind must be expense or income');
  const clash = liveCats().some((c) => c.id !== selfId && c.kind === b.kind && c.name.toLowerCase() === name.toLowerCase());
  if (clash) throw new Error('A category with that name already exists');
  let budget = b.monthlyBudget;
  if (budget !== null && budget !== undefined) {
    if (!Number.isInteger(budget) || budget < 0) throw new Error('Budget must be a positive amount');
    if (budget === 0) budget = null;
  }
  return { name, kind: b.kind, monthlyBudget: budget ?? null };
}

// ---------- recurring ----------

function validateRule(b: RecurringInput): RecurringInput {
  const { date: startDate, ...fields } = validateTxn({ ...b, date: b.startDate });
  if (!isRealDate(startDate) || startDate < '2000-01-01') throw new Error('Pick a valid date');
  if (!FREQUENCIES.includes(b.frequency)) throw new Error('Pick how often it repeats');
  const endDate = b.endDate || null;
  if (endDate && !isRealDate(endDate)) throw new Error('Pick a valid end date');
  if (endDate && endDate < startDate) throw new Error('The end date is before the first date');
  return { ...fields, startDate, frequency: b.frequency, endDate, paused: Boolean(b.paused) };
}

/** Upcoming dates that will actually be added: skips periods this rule has already covered. */
function pendingDates(r: RecurringRule, from: string, to: string) {
  if (r.paused) return [];
  return occurrences(r, from > r.postFrom ? from : r.postFrom, to).filter(
    (d) => !data.transactions.has(occurrenceId(r.id, d, r.frequency)),
  );
}

function nextDate(r: RecurringRule): string | null {
  // Two years ahead always contains the next yearly date, even if this year's is already covered.
  const from = [todayISO(), r.startDate, r.postFrom].sort()[2];
  return pendingDates(r, from, addDays(from, 800))[0] ?? null;
}

/** The next date a rule would add if saved now; for showing in the form before saving. */
export function previewNext(
  draft: Pick<RecurringRule, 'startDate' | 'frequency' | 'endDate' | 'paused'>,
  id = 'new',
): string | null {
  return nextDate({ ...draft, id, postFrom: todayISO() } as RecurringRule);
}

/**
 * Automatic entries are stamped in January 1970 (scaled from the rule's own timestamp, so a newer
 * version of a rule beats an older one). Any edit or delete a person makes is therefore always newer,
 * even when another device adds the same entry days later.
 */
const autoStamp = (rule: { updatedAt: string }) => new Date(Math.floor(Date.parse(rule.updatedAt) / 1000)).toISOString();

/** A category may have been deleted on another device; fall back to "Other" if it still exists. */
function usableCategory(id: string, type: TxnType) {
  const cat = data.categories.get(id);
  const other = type === 'debit' ? 'exp-other' : 'inc-other';
  const fallback = data.categories.get(other);
  return (!cat || !isLiveCat(cat)) && fallback && isLiveCat(fallback) ? other : id;
}

function buildEntry(r: RecurringRule, date: string): Transaction {
  return {
    id: occurrenceId(r.id, date, r.frequency),
    name: r.name,
    amount: r.amount,
    type: r.type,
    categoryId: usableCategory(r.categoryId, r.type),
    date,
    paymentMethod: r.paymentMethod,
    necessity: r.necessity,
    notes: r.notes,
    tags: r.tags,
    ...(r.split ? { split: r.split } : {}),
    createdAt: `${date}T00:00:00.000Z`,
    updatedAt: autoStamp(r),
  };
}

/** Adds due entries to memory without saving; callers commit. */
function addDue(rules: RecurringRule[]): Transaction[] {
  const today = todayISO();
  const posted: Transaction[] = [];
  for (const r of rules) {
    for (const date of pendingDates(r, r.postFrom, today)) {
      const t = buildEntry(r, date);
      // Re-check: two dates can share a period (e.g. after a hand edit in the repo).
      if (data.transactions.has(t.id)) continue;
      data.transactions.set(t.id, t);
      posted.push(t);
    }
  }
  return posted;
}

// ---------- EMIs ----------

function validateEmi(b: EmiInput): EmiInput {
  const name = (b.name ?? '').trim();
  if (!name) throw new Error('Say what you bought');
  if (name.length > 60) throw new Error('Name is too long');
  if (!Number.isInteger(b.principal) || b.principal <= 0) throw new Error('Enter the amount turned into EMIs');
  if (!EMI_RATE_TYPES.includes(b.rateType)) throw new Error('Pick how interest is charged');
  if (!(b.annualRate >= 0 && b.annualRate <= 100)) throw new Error('Enter an interest rate between 0 and 100');
  if (!Number.isInteger(b.months) || b.months < 1 || b.months > 120) throw new Error('Enter between 1 and 120 months');
  if (!(b.gstRate >= 0 && b.gstRate <= 100)) throw new Error('Enter a GST rate between 0 and 100');
  if (!Number.isInteger(b.fee) || b.fee < 0) throw new Error('Check the processing fee');
  if (!isRealDate(b.firstDate) || b.firstDate < '2000-01-01') throw new Error('Pick the date of the first EMI');
  const cat = data.categories.get(b.categoryId);
  if (!cat || !isLiveCat(cat) || cat.kind !== 'expense') throw new Error('Pick a category');
  if (b.principal < b.months * 100) throw new Error('The amount is too small to split into that many EMIs');
  return {
    name,
    principal: b.principal,
    rateType: b.rateType,
    annualRate: b.annualRate,
    months: b.months,
    gstRate: b.gstRate,
    fee: b.fee,
    firstDate: b.firstDate,
    categoryId: b.categoryId,
    necessity: b.necessity,
  };
}

function emiEntry(p: EmiPlan, id: string, name: string, amount: number, date: string, notes: string): Transaction {
  return {
    id,
    name,
    amount,
    type: 'debit',
    categoryId: usableCategory(p.categoryId, 'debit'),
    date,
    paymentMethod: 'credit_card',
    necessity: p.necessity,
    notes,
    tags: ['emi'],
    createdAt: `${date}T00:00:00.000Z`,
    updatedAt: autoStamp(p),
  };
}

/** The plan's entries dated from `from` to `to` that haven't been added (or deleted) yet. */
function pendingEmi(p: EmiPlan, from: string, to: string): Transaction[] {
  const start = from > p.postFrom ? from : p.postFrom;
  const end = p.closedOn && p.closedOn < to ? p.closedOn : to;
  if (start > end) return [];
  const s = emiSchedule(p);
  const out: Transaction[] = [];
  if (s.fee) {
    const notes = `One-time fee ${money(s.fee)}${s.feeGst ? ` + GST ${money(s.feeGst)}` : ''}`;
    out.push(emiEntry(p, emiTxnId(p.id, 'fee'), `${p.name} EMI processing fee`, s.fee + s.feeGst, p.firstDate, notes));
  }
  for (const x of s.instalments) {
    const parts = [`Principal ${money(x.principal)}`];
    if (x.interest) parts.push(`interest ${money(x.interest)}`);
    if (x.gst) parts.push(`GST ${money(x.gst)}`);
    out.push(emiEntry(p, emiTxnId(p.id, x.n), `${p.name} EMI ${x.n}/${p.months}`, x.total, x.date, parts.join(' + ')));
  }
  return out.filter((t) => t.date >= start && t.date <= end && !data.transactions.has(t.id));
}

/** Adds due instalments to memory without saving; callers commit. */
function addDueEmis(plans: EmiPlan[]): Transaction[] {
  const posted = plans.flatMap((p) => pendingEmi(p, p.postFrom, todayISO()));
  for (const t of posted) data.transactions.set(t.id, t);
  return posted;
}

/** Add every recurring entry and EMI that is due and not yet added. Returns the new entries. */
export async function postDue(): Promise<Transaction[]> {
  const posted = [...addDue(liveRules()), ...addDueEmis(liveEmis())];
  if (posted.length) await commit(true);
  return posted;
}

// ---------- public API (async to keep the UI agnostic of where data lives) ----------

export interface TxnFilters {
  month?: string;
  type?: TxnType | '';
  categoryId?: string;
  paymentMethod?: PaymentMethod | '';
  q?: string;
}

/** Something that will be added on `date`, from a recurring rule or an EMI plan. */
export interface UpcomingItem {
  rule: Pick<Transaction, 'id' | 'name' | 'type' | 'amount' | 'split'>;
  date: string;
}

export interface Suggestion {
  name: string;
  type: TxnType;
  categoryId: string;
  paymentMethod: PaymentMethod;
  necessity: Necessity | null;
  uses: number;
}

const byNewest = (a: Transaction, b: Transaction) =>
  b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt);

export const api = {
  async transactions(f: TxnFilters): Promise<Transaction[]> {
    const q = f.q?.trim().toLowerCase();
    return liveTxns()
      .filter(
        (t) =>
          (!f.month || t.date.startsWith(f.month)) &&
          (!f.type || t.type === f.type) &&
          (!f.categoryId || t.categoryId === f.categoryId) &&
          (!f.paymentMethod || t.paymentMethod === f.paymentMethod) &&
          (!q ||
            t.name.toLowerCase().includes(q) ||
            t.notes.toLowerCase().includes(q) ||
            t.tags.some((tag) => tag.includes(q.replace(/^#/, ''))) ||
            t.split?.people.some((p) => p.name.toLowerCase().includes(q)) ||
            billOf(t)?.name.toLowerCase().includes(q)),
      )
      .sort(byNewest);
  },

  async createTransaction(input: TransactionInput): Promise<Transaction> {
    const v = validateTxn(input);
    const ts = nowISO();
    const t: Transaction = tidy({ id: newId(), ...v, createdAt: ts, updatedAt: ts });
    data.transactions.set(t.id, t);
    await commit(true);
    return t;
  },

  async updateTransaction(id: string, input: TransactionInput): Promise<Transaction> {
    const existing = data.transactions.get(id);
    if (!existing || !isLiveTxn(existing)) throw new Error('Transaction not found');
    const t: Transaction = tidy({ ...existing, ...validateTxn(input), updatedAt: nowISO() });
    if (isBillItem(existing)) t.date = existing.date; // follows the bill
    data.transactions.set(id, t);
    await commit(true);
    return t;
  },

  async deleteTransaction(id: string): Promise<void> {
    const existing = data.transactions.get(id);
    if (!existing || !isLiveTxn(existing)) return;
    data.transactions.set(id, { id, date: existing.date, deleted: true, updatedAt: nowISO() });
    await commit(true);
  },

  /** Undo a delete: bring the same record back (same id, so other devices see it reappear). */
  async restoreTransaction(t: Transaction): Promise<void> {
    data.transactions.set(t.id, { ...t, updatedAt: nowISO() });
    await commit(true);
  },

  // ----- recurring -----

  async recurring(): Promise<RecurringItem[]> {
    return liveRules()
      .map((r) => ({ ...r, nextDate: nextDate(r) }))
      .sort((a, b) => (a.nextDate ?? '9999').localeCompare(b.nextDate ?? '9999') || a.name.localeCompare(b.name));
  },

  /** Entries that will be added from tomorrow (or today, if still due) up to `days` ahead, soonest first. */
  async upcoming(days: number): Promise<UpcomingItem[]> {
    const today = todayISO();
    const until = addDays(today, days);
    const rules: UpcomingItem[] = liveRules().flatMap((rule) => pendingDates(rule, today, until).map((date) => ({ rule, date })));
    const emis: UpcomingItem[] = liveEmis().flatMap((p) => pendingEmi(p, today, until).map((t) => ({ rule: t, date: t.date })));
    return [...rules, ...emis]
      .sort((a, b) => a.date.localeCompare(b.date) || a.rule.name.localeCompare(b.rule.name));
  },

  /** `backfill` also adds entries for dates between the first date and today. */
  async createRecurring(input: RecurringInput, backfill = false): Promise<{ rule: RecurringRule; posted: Transaction[] }> {
    const v = validateRule(input);
    const ts = nowISO();
    const rule: RecurringRule = {
      id: newId(),
      ...v,
      postFrom: backfill ? v.startDate : todayISO(),
      createdAt: ts,
      updatedAt: ts,
    };
    data.recurring.set(rule.id, tidy(rule));
    const posted = addDue([rule]);
    await commit(true);
    return { rule, posted };
  },

  /** Log a transaction now and repeat it from here on. The transaction counts as the first occurrence. */
  async createRepeating(input: TransactionInput, frequency: Frequency): Promise<Transaction> {
    const { date, ...fields } = validateTxn(input);
    const v = validateRule({ ...fields, startDate: date, frequency, endDate: null, paused: false });
    const ts = nowISO();
    const today = todayISO();
    const rule: RecurringRule = {
      id: newId(),
      ...v,
      postFrom: addDays(date > today ? date : today, 1),
      createdAt: ts,
      updatedAt: ts,
    };
    const t: Transaction = tidy({ id: occurrenceId(rule.id, date, frequency), ...fields, date, createdAt: ts, updatedAt: ts });
    data.recurring.set(rule.id, tidy(rule));
    data.transactions.set(t.id, t);
    await commit(true);
    return t;
  },

  /** Changes apply to future entries only; ones already added stay as they are. */
  async updateRecurring(id: string, input: RecurringInput): Promise<{ rule: RecurringRule; posted: Transaction[] }> {
    const existing = data.recurring.get(id);
    if (!existing || !isLiveRule(existing)) throw new Error('Recurring transaction not found');
    const v = validateRule(input);
    const posted = addDue([existing]); // anything already due is added with the old details first
    const rescheduled =
      v.frequency !== existing.frequency ||
      v.startDate !== existing.startDate ||
      v.endDate !== existing.endDate ||
      v.paused !== existing.paused;
    const rule: RecurringRule = {
      ...existing,
      ...v,
      // A new schedule starts from today, so it never fills in past dates.
      postFrom: rescheduled ? todayISO() : existing.postFrom,
      updatedAt: nowISO(),
    };
    data.recurring.set(id, tidy(rule));
    posted.push(...addDue([rule]));
    await commit(true);
    return { rule, posted };
  },

  /** Stops future entries. Ones already added stay. */
  async deleteRecurring(id: string): Promise<void> {
    if (!data.recurring.has(id)) return;
    data.recurring.set(id, { id, deleted: true, updatedAt: nowISO() });
    await commit(true);
  },

  async restoreRecurring(rule: RecurringRule): Promise<void> {
    data.recurring.set(rule.id, { ...rule, updatedAt: nowISO() });
    await commit(true);
  },

  /** Exact repeats (same name and amount) logged at least 3 times in 60 days, most frequent first. */
  async frequent(): Promise<Transaction[]> {
    const since = addDays(todayISO(), -60);
    const groups = new Map<string, { latest: Transaction; uses: number }>();
    for (const t of liveTxns().sort(byNewest)) {
      if (t.type !== 'debit' || t.split || t.date < since || t.date > todayISO() || /^(rec|goal|emi):/.test(t.id)) continue;
      const key = `${t.name.toLowerCase()}|${t.amount}`;
      const g = groups.get(key);
      if (g) g.uses++;
      else groups.set(key, { latest: t, uses: 1 });
    }
    return [...groups.values()]
      .filter((g) => g.uses >= 3)
      .sort((a, b) => b.uses - a.uses || byNewest(a.latest, b.latest))
      .slice(0, 6)
      .map((g) => g.latest);
  },

  /** Log the same thing again, dated today. */
  async repeatToday(t: Transaction): Promise<Transaction> {
    const { name, amount, type, categoryId, paymentMethod, necessity, tags } = t;
    return api.createTransaction({ name, amount, type, categoryId, paymentMethod, necessity, tags, notes: '', date: todayISO() });
  },

  // ----- credit card bills -----

  /** Newest first. */
  async bills(): Promise<BillView[]> {
    const txns = liveTxns().filter((t) => t.bill);
    return liveBills()
      .map((b) => {
        const mine = txns.filter((t) => t.bill!.id === b.id);
        return {
          ...b,
          items: mine.filter((t) => !t.bill!.linked).sort((x, y) => x.createdAt.localeCompare(y.createdAt)),
          linked: mine.filter((t) => t.bill!.linked).sort((x, y) => x.date.localeCompare(y.date)),
          sum: mine.reduce((a, t) => a + (t.type === 'debit' ? t.amount : -t.amount), 0),
        };
      })
      .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
  },

  /** Card transactions already logged in the 60 days up to a bill, that aren't on another bill. */
  async billCandidates(date: string, billId: string | null): Promise<Transaction[]> {
    if (!isRealDate(date)) return [];
    const since = addDays(date, -60);
    return liveTxns()
      .filter((t) => {
        const on = billOf(t);
        if (on) return on.id === billId && Boolean(t.bill!.linked);
        return t.paymentMethod === 'credit_card' && t.date >= since && t.date <= date;
      })
      .sort(byNewest);
  },

  /** Create (id null) or edit a bill together with its items. Nothing is saved unless everything is valid. */
  async saveBill(id: string | null, input: BillInput): Promise<Bill> {
    const name = input.name.trim();
    if (!name) throw new Error('Give the bill a name, e.g. your card’s name');
    if (name.length > 60) throw new Error('Name is too long');
    checkPastDate(input.date);
    if (input.total !== null && (!Number.isInteger(input.total) || input.total <= 0)) throw new Error('Check the bill total');
    if (!input.items.length && !input.linked.length) throw new Error('Add at least one item');
    const existing = id ? liveBills().find((b) => b.id === id) : undefined;
    if (id && !existing) throw new Error('Bill not found');

    const now = Date.now();
    const ts = new Date(now).toISOString();
    const bill: Bill = { id: existing?.id ?? newId(), name, date: input.date, total: input.total, createdAt: existing?.createdAt ?? ts, updatedAt: ts };
    const current = existing ? liveTxns().filter((t) => t.bill?.id === bill.id) : [];
    const own = new Map(current.filter((t) => !t.bill!.linked).map((t) => [t.id, t]));
    const writes: StoredTxn[] = [];

    input.items.forEach((item, index) => {
      const base = item.id ? own.get(item.id) : undefined;
      if (item.id && !base) throw new Error('One of these items was removed on another device. Close and reopen the bill.');
      const cat = data.categories.get(item.categoryId);
      const v = validateTxn({
        name: item.name,
        amount: item.amount,
        type: cat && isLiveCat(cat) && cat.kind === 'income' ? 'credit' : 'debit',
        categoryId: item.categoryId,
        date: bill.date,
        necessity: item.necessity,
        // Details that are set on the item itself, not in the bill form.
        paymentMethod: base?.paymentMethod ?? 'credit_card',
        notes: base?.notes ?? '',
        tags: base?.tags ?? [],
        split: base?.split,
      });
      if (base) {
        own.delete(base.id);
        const next = tidy({ ...base, ...v });
        if (JSON.stringify(next) !== JSON.stringify(base)) writes.push({ ...next, updatedAt: ts });
      } else {
        // A millisecond apart, so items keep the order they were typed in.
        writes.push(tidy({ id: newId(), ...v, bill: { id: bill.id }, createdAt: new Date(now + index).toISOString(), updatedAt: ts }));
      }
    });
    for (const t of own.values()) writes.push({ id: t.id, date: t.date, deleted: true, updatedAt: ts });

    const linked = new Set(input.linked);
    for (const t of current) {
      if (!t.bill!.linked) continue;
      if (!linked.delete(t.id)) {
        const { bill: _bill, ...rest } = t;
        writes.push({ ...rest, updatedAt: ts });
      }
    }
    for (const txnId of linked) {
      const t = data.transactions.get(txnId);
      if (!t || !isLiveTxn(t) || billOf(t)) throw new Error('One of the ticked transactions has changed. Close and reopen the bill.');
      writes.push({ ...t, bill: { id: bill.id, linked: true }, updatedAt: ts });
    }

    data.bills.set(bill.id, bill);
    for (const t of writes) data.transactions.set(t.id, t);
    await commit(true);
    return bill;
  },

  /** Deletes a bill and the items entered on it; linked transactions stay. Returns a function that puts it all back. */
  async deleteBill(id: string): Promise<() => Promise<void>> {
    const bill = liveBills().find((b) => b.id === id);
    if (!bill) return async () => {};
    const mine = liveTxns().filter((t) => t.bill?.id === id);
    const ts = nowISO();
    for (const t of mine) {
      const { bill: ref, ...rest } = t;
      data.transactions.set(t.id, ref!.linked ? { ...rest, updatedAt: ts } : { id: t.id, date: t.date, deleted: true, updatedAt: ts });
    }
    data.bills.set(id, { id, deleted: true, updatedAt: ts });
    await commit(true);
    return async () => {
      const now = nowISO();
      data.bills.set(id, { ...bill, updatedAt: now });
      for (const t of mine) data.transactions.set(t.id, { ...t, updatedAt: now });
      await commit(true);
    };
  },

  // ----- EMIs -----

  /** Running plans first, by next date; finished ones after, newest first. */
  async emis(): Promise<EmiItem[]> {
    return liveEmis()
      .map((p) => emiProgress(p, todayISO()))
      .sort((a, b) => {
        if (a.next && b.next) return a.next.date.localeCompare(b.next.date) || a.name.localeCompare(b.name);
        if (a.next || b.next) return a.next ? -1 : 1;
        return b.firstDate.localeCompare(a.firstDate) || a.name.localeCompare(b.name);
      });
  },

  /**
   * Create (id null) or edit a plan. `backfill` also adds the EMIs between the first date and today.
   * Editing changes only EMIs that haven't been added yet.
   */
  async saveEmi(id: string | null, input: EmiInput, backfill = false): Promise<{ plan: EmiPlan; posted: Transaction[] }> {
    const v = validateEmi(input);
    const existing = id ? liveEmis().find((p) => p.id === id) : undefined;
    if (id && !existing) throw new Error('EMI not found');
    if (existing?.closedOn) throw new Error('This EMI is closed');
    const today = todayISO();
    const ts = nowISO();
    const posted = existing ? addDueEmis([existing]) : []; // anything already due uses the old details
    const plan: EmiPlan = existing
      ? { ...existing, ...v, postFrom: v.firstDate === existing.firstDate ? existing.postFrom : today, updatedAt: ts }
      : { id: newId(), ...v, postFrom: backfill ? v.firstDate : today, closedOn: null, createdAt: ts, updatedAt: ts };
    data.emis.set(plan.id, plan);
    posted.push(...addDueEmis([plan]));
    await commit(true);
    return { plan, posted };
  },

  /**
   * Stop a plan early. `amount` is what you paid the bank to close it (logged as one entry), or null to
   * log nothing. Returns a function that reopens it.
   */
  async closeEmi(id: string, date: string, amount: number | null): Promise<() => Promise<void>> {
    const plan = liveEmis().find((p) => p.id === id);
    if (!plan) throw new Error('EMI not found');
    if (plan.closedOn) throw new Error('This EMI is already closed');
    checkPastDate(date);
    if (amount !== null && (!Number.isInteger(amount) || amount <= 0)) throw new Error('Enter an amount greater than zero');
    const known = [...data.transactions.values()].filter((t) => isLiveTxn(t) && t.id.startsWith(emiTxnId(id, 'fee').slice(0, -3)));
    if (known.some((t) => t.date > date)) throw new Error('An EMI has already been added after that date. Pick a later date, or delete that entry first.');
    addDueEmis([{ ...plan, closedOn: date }]);
    const ts = nowISO();
    data.emis.set(id, { ...plan, closedOn: date, updatedAt: ts });
    const payId = emiTxnId(id, 'close');
    if (amount !== null) {
      const t = emiEntry(plan, payId, `${plan.name} EMI closed early`, amount, date, 'Paid to close the EMI early');
      data.transactions.set(payId, { ...t, createdAt: ts, updatedAt: ts });
    }
    await commit(true);
    return async () => {
      const now = nowISO();
      data.emis.set(id, { ...plan, updatedAt: now });
      if (amount !== null) data.transactions.set(payId, { id: payId, date, deleted: true, updatedAt: now });
      await commit(true);
    };
  },

  /** Stops future EMIs; entries already added stay. Returns a function that puts the plan back. */
  async deleteEmi(id: string): Promise<() => Promise<void>> {
    const existing = data.emis.get(id);
    if (!existing || 'deleted' in existing) return async () => {};
    data.emis.set(id, { id, deleted: true, updatedAt: nowISO() });
    await commit(true);
    return async () => {
      data.emis.set(id, { ...existing, updatedAt: nowISO() });
      await commit(true);
    };
  },

  // ----- people -----

  async peopleSummary(): Promise<PeopleSummary> {
    return computePeople(liveTxns(), liveSettlements(), todayISO());
  },

  async settle(input: SettlementInput): Promise<Settlement> {
    const person = input.person.trim().slice(0, 40);
    if (!person) throw new Error('Who was it with?');
    if (!Number.isInteger(input.amount) || input.amount <= 0) throw new Error('Enter an amount greater than zero');
    checkPastDate(input.date);
    const s: Settlement = { id: newId(), person, direction: input.direction, amount: input.amount, date: input.date, updatedAt: nowISO() };
    data.settlements.set(s.id, s);
    await commit(true);
    return s;
  },

  /** Returns a function that puts it back. */
  async deleteSettlement(id: string): Promise<() => Promise<void>> {
    const existing = data.settlements.get(id);
    if (!existing || 'deleted' in existing) return async () => {};
    data.settlements.set(id, { id, deleted: true, updatedAt: nowISO() });
    await commit(true);
    return async () => {
      data.settlements.set(id, { ...existing, updatedAt: nowISO() });
      await commit(true);
    };
  },

  // ----- goals -----

  async goals(): Promise<GoalItem[]> {
    const all = liveContributions();
    return liveGoals()
      .map((g) => goalProgress(g, all, todayISO()))
      .sort((a, b) => Number(!a.remaining) - Number(!b.remaining) || a.createdAt.localeCompare(b.createdAt));
  },

  /** Create (id null) or edit a goal, optionally removing some of its contributions. */
  async saveGoal(id: string | null, input: GoalInput, removeIds: string[] = []): Promise<Goal> {
    const name = input.name.trim().slice(0, 60);
    if (!name) throw new Error('Give the goal a name');
    if (!Number.isInteger(input.target) || input.target <= 0) throw new Error('Enter how much you want to save');
    if (!Number.isInteger(input.startAmount) || input.startAmount < 0) throw new Error('Check the amount already saved');
    if (input.deadline && !isRealDate(input.deadline)) throw new Error('Pick a valid date');
    const existing = id ? liveGoals().find((g) => g.id === id) : undefined;
    if (id && !existing) throw new Error('Goal not found');
    const ts = nowISO();
    const goal: Goal = {
      id: existing?.id ?? newId(),
      name,
      target: input.target,
      startAmount: input.startAmount,
      deadline: input.deadline || null,
      createdAt: existing?.createdAt ?? ts,
      updatedAt: ts,
    };
    data.goals.set(goal.id, goal);
    for (const cid of removeIds) {
      data.contributions.set(cid, { id: cid, deleted: true, updatedAt: ts });
      const t = data.transactions.get(goalTxnId(cid));
      if (t && isLiveTxn(t)) data.transactions.set(t.id, { id: t.id, date: t.date, deleted: true, updatedAt: ts });
    }
    await commit(true);
    return goal;
  },

  /** Add money (or take it out, if negative). `log` also records it as this month's saving. */
  async addToGoal(goalId: string, amount: number, date: string, log: boolean): Promise<void> {
    const goal = liveGoals().find((g) => g.id === goalId);
    if (!goal) throw new Error('Goal not found');
    if (!Number.isInteger(amount) || amount === 0) throw new Error('Enter an amount greater than zero');
    checkPastDate(date);
    if (goalProgress(goal, liveContributions(), todayISO()).saved + amount < 0) throw new Error('That’s more than this goal has');
    const ts = nowISO();
    const c: Contribution = { id: newId(), goalId, amount, date, updatedAt: ts };
    if (log && amount > 0) {
      const saving = savingIds();
      const categoryId = saving.has('exp-investments') ? 'exp-investments' : [...saving][0];
      if (!categoryId) throw new Error('No category counts as saving. Choose one in Settings first.');
      const v = validateTxn({ name: goal.name, amount, type: 'debit', categoryId, date, paymentMethod: 'net_banking', necessity: null, notes: '', tags: ['goal'] });
      const t: Transaction = tidy({ id: goalTxnId(c.id), ...v, createdAt: ts, updatedAt: ts });
      data.transactions.set(t.id, t);
    }
    data.contributions.set(c.id, c);
    await commit(true);
  },

  /** Its contributions stay stored but stop showing, so Undo brings everything back. */
  async deleteGoal(id: string): Promise<() => Promise<void>> {
    const existing = data.goals.get(id);
    if (!existing || 'deleted' in existing) return async () => {};
    data.goals.set(id, { id, deleted: true, updatedAt: nowISO() });
    await commit(true);
    return async () => {
      data.goals.set(id, { ...existing, updatedAt: nowISO() });
      await commit(true);
    };
  },

  /** Names you've shared with before, most frequent first. */
  async people(): Promise<string[]> {
    const uses = new Map<string, number>();
    for (const t of [...liveTxns(), ...liveRules()])
      for (const p of t.split?.people ?? []) if (p.name) uses.set(p.name, (uses.get(p.name) ?? 0) + 1);
    return [...uses].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name]) => name);
  },

  /** Most-used past names, so the entry form can autocomplete and prefill category. */
  async suggestions(): Promise<Suggestion[]> {
    const groups = new Map<string, Suggestion & { last: string }>();
    for (const t of liveTxns().sort(byNewest)) {
      if (isEmiTxnId(t.id)) continue; // "iPhone EMI 3/12" is never typed again
      const key = `${t.type}|${t.name.toLowerCase()}`;
      const g = groups.get(key);
      if (g) g.uses++;
      else
        groups.set(key, {
          name: t.name,
          type: t.type,
          categoryId: t.categoryId,
          paymentMethod: t.paymentMethod,
          necessity: t.necessity,
          uses: 1,
          last: t.date,
        });
    }
    return [...groups.values()]
      .sort((a, b) => b.uses - a.uses || b.last.localeCompare(a.last))
      .slice(0, 200)
      .map(({ last: _last, ...s }) => s);
  },

  async categories(): Promise<Category[]> {
    const counts = new Map<string, number>();
    for (const t of liveTxns()) counts.set(t.categoryId, (counts.get(t.categoryId) ?? 0) + 1);
    return liveCats()
      .map((c) => ({
        ...c,
        transactionCount: counts.get(c.id) ?? 0,
        recurringCount: [...liveRules(), ...liveEmis()].filter((r) => r.categoryId === c.id).length,
      }))
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  },

  async createCategory(input: CategoryInput): Promise<Category> {
    const c: Category = { id: newId(), ...validateCategory(input), updatedAt: nowISO() };
    data.categories.set(c.id, c);
    await commit(true);
    return c;
  },

  async updateCategory(id: string, input: CategoryInput): Promise<Category> {
    const existing = data.categories.get(id);
    if (!existing || !isLiveCat(existing)) throw new Error('Category not found');
    const v = validateCategory(input, id);
    if (v.kind !== existing.kind && [...liveTxns(), ...liveRules(), ...liveEmis()].some((t) => t.categoryId === id))
      throw new Error('Cannot change kind of a category that already has transactions');
    const c: Category = { ...existing, ...v, updatedAt: nowISO() };
    delete c.transactionCount;
    data.categories.set(id, c);
    await commit(true);
    return c;
  },

  /** Choose whether money in this category counts as set aside rather than spent. */
  async setCategorySaving(id: string, saving: boolean): Promise<void> {
    const c = data.categories.get(id);
    if (!c || !isLiveCat(c) || c.kind !== 'expense') throw new Error('Category not found');
    data.categories.set(id, { ...c, saving, updatedAt: nowISO() });
    await commit(true);
  },

  /** Delete a category; its transactions, recurring rules and EMIs move to `reassignTo` (required if any exist). */
  async deleteCategory(id: string, reassignTo?: string): Promise<void> {
    const used = liveTxns().filter((t) => t.categoryId === id);
    const rules = liveRules().filter((r) => r.categoryId === id);
    const emis = liveEmis().filter((p) => p.categoryId === id);
    if (used.length || rules.length || emis.length) {
      const target = reassignTo ? data.categories.get(reassignTo) : undefined;
      if (!target || !isLiveCat(target) || reassignTo === id)
        throw new Error('This category is in use; choose where to move its transactions');
      const ts = nowISO();
      for (const t of used) data.transactions.set(t.id, { ...t, categoryId: target.id, updatedAt: ts });
      for (const r of rules) data.recurring.set(r.id, { ...r, categoryId: target.id, updatedAt: ts });
      for (const p of emis) data.emis.set(p.id, { ...p, categoryId: target.id, updatedAt: ts });
    }
    data.categories.set(id, { id, deleted: true, updatedAt: nowISO() });
    await commit(true);
  },

  async summary(month: string): Promise<MonthSummary> {
    const all = liveTxns();
    const txns = all.filter((t) => t.date.startsWith(month));
    const prevMonth = shiftMonth(month, -1);
    const sum = (list: Transaction[]) => list.reduce((a, t) => a + myShare(t), 0);
    const saving = savingIds();
    const isDebit = (t: Transaction) => t.type === 'debit';
    const isSpend = (t: Transaction) => isDebit(t) && !saving.has(t.categoryId);
    const debits = txns.filter(isSpend);
    const credits = txns.filter((t) => t.type === 'credit');

    const [y, m] = month.split('-').map(Number);
    const days = new Date(y, m, 0).getDate();
    const today = todayISO();
    const isCurrent = today.startsWith(month);
    /** Your share of recurring debits and EMIs still to come this month, by category. */
    const due = new Map<string, number>();
    if (isCurrent) {
      const monthEnd = `${month}-${String(days).padStart(2, '0')}`;
      const addTo = (id: string, amount: number) => amount && due.set(id, (due.get(id) ?? 0) + amount);
      for (const r of liveRules()) if (r.type === 'debit') addTo(r.categoryId, pendingDates(r, today, monthEnd).length * myShare(r));
      for (const p of liveEmis()) for (const t of pendingEmi(p, today, monthEnd)) addTo(t.categoryId, t.amount);
    }

    const perCategory = (kind: 'expense' | 'income', list: Transaction[]): CategorySpend[] =>
      liveCats()
        .filter((c) => c.kind === kind && !saving.has(c.id))
        .map((c) => {
          const mine = list.filter((t) => t.categoryId === c.id);
          // A bill lands on one day but covers a month, so it says nothing about the daily pace.
          const fixed = mine.filter((t) => isScheduledTxnId(t.id) || isBillItem(t));
          return {
            categoryId: c.id,
            name: c.name,
            budget: c.monthlyBudget,
            amount: sum(mine),
            count: mine.length,
            fixed: sum(fixed),
            variableCount: mine.length - fixed.length,
            due: due.get(c.id) ?? 0,
          };
        })
        .filter((c) => c.amount > 0 || c.budget !== null)
        .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));

    const daily = Array.from({ length: days }, (_, i) => {
      const date = `${month}-${String(i + 1).padStart(2, '0')}`;
      return {
        date,
        debit: sum(debits.filter((t) => t.date === date)),
        credit: sum(credits.filter((t) => t.date === date)),
      };
    });

    const methods = new Map<PaymentMethod, number>();
    for (const t of debits) methods.set(t.paymentMethod, (methods.get(t.paymentMethod) ?? 0) + myShare(t));

    const workingAmount = sum(all.filter((t) => t.type === 'credit' && t.date.startsWith(prevMonth)));
    const spent = sum(debits);
    const invested = sum(txns.filter((t) => isDebit(t) && saving.has(t.categoryId)));
    let stillDue = 0;
    let savingDue = 0;
    for (const [categoryId, amount] of due) saving.has(categoryId) ? (savingDue += amount) : (stillDue += amount);
    // The target applies from this month on; what actually happened in past months isn't rewritten.
    const savingsTarget = data.settings.savingsTarget ?? null;
    const target = month >= today.slice(0, 7) ? (savingsTarget ?? 0) : 0;
    const setAside = Math.max(target, invested);

    return {
      month,
      workingAmount,
      invested,
      setAside,
      savingsTarget,
      left: workingAmount - spent - setAside,
      stillDue,
      // Recurring investments still to come fill up the target before they take anything extra.
      free: workingAmount - spent - stillDue - Math.max(target, invested + savingDue),
      totalDebit: spent,
      totalCredit: sum(credits),
      othersDebit: txns.filter(isDebit).reduce((a, t) => a + othersShare(t), 0),
      transactionCount: txns.length,
      previousMonthDebit: sum(all.filter((t) => isSpend(t) && t.date.startsWith(prevMonth))),
      byCategory: perCategory('expense', debits),
      incomeByCategory: perCategory('income', credits),
      daily,
      necessity: {
        need: sum(debits.filter((t) => t.necessity === 'need')),
        want: sum(debits.filter((t) => t.necessity === 'want')),
        unmarked: sum(debits.filter((t) => !t.necessity)),
      },
      byPaymentMethod: [...methods.entries()].map(([method, amount]) => ({ method, amount })).filter((m) => m.amount > 0).sort((a, b) => b.amount - a.amount),
    };
  },

  // ----- net worth -----

  async netWorth(): Promise<NetWorth> {
    return computeNetWorth(liveAccounts(), liveBalances(), todayISO());
  },

  /** Create (id null) or edit an account, optionally recording a balance and removing old ones by date. */
  async saveAccount(
    id: string | null,
    input: AccountInput,
    balance: { date: string; amount: number } | null,
    removeDates: string[] = [],
  ): Promise<Account> {
    const name = (input.name ?? '').trim().slice(0, 60);
    if (!name) throw new Error('Give the account a name');
    if (!Object.hasOwn(ACCOUNT_KINDS, input.kind)) throw new Error('Pick a type');
    const existing = id ? liveAccounts().find((a) => a.id === id) : undefined;
    if (id && !existing) throw new Error('Account not found');
    if (liveAccounts().some((a) => a.id !== id && a.name.toLowerCase() === name.toLowerCase()))
      throw new Error('You already have an account with that name');
    const ts = nowISO();
    const account: Account = { id: existing?.id ?? newId(), name, kind: input.kind, createdAt: existing?.createdAt ?? ts, updatedAt: ts };
    if (balance) setBalances(balance.date, [{ accountId: account.id, amount: balance.amount }]); // throws before anything changes
    for (const date of removeDates) {
      if (date === balance?.date) continue; // replaced, not removed
      const bid = balanceId(account.id, date);
      if (data.balances.has(bid)) data.balances.set(bid, { id: bid, deleted: true, updatedAt: ts });
    }
    data.accounts.set(account.id, account);
    await commit(true);
    return account;
  },

  async recordBalances(date: string, entries: { accountId: string; amount: number }[]): Promise<void> {
    const known = new Set(liveAccounts().map((a) => a.id));
    if (entries.some((e) => !known.has(e.accountId))) throw new Error('Account not found');
    setBalances(date, entries);
    await commit(true);
  },

  /** Its balances stay stored but stop counting, so Undo brings everything back. */
  async deleteAccount(id: string): Promise<void> {
    if (!data.accounts.has(id)) return;
    data.accounts.set(id, { id, deleted: true, updatedAt: nowISO() });
    await commit(true);
  },

  async restoreAccount({ id, name, kind, createdAt }: Account): Promise<void> {
    data.accounts.set(id, { id, name, kind, createdAt, updatedAt: nowISO() });
    await commit(true);
  },

  async settings(): Promise<Settings> {
    return { currency: data.settings.currency, savingsTarget: data.settings.savingsTarget ?? null };
  },

  async updateSettings(s: Pick<Settings, 'currency'>): Promise<Settings> {
    const currency = String(s.currency ?? '').toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) throw new Error('Currency must be a 3-letter ISO code');
    data.settings = { ...data.settings, currency, updatedAt: nowISO() };
    await commit(true);
    return api.settings();
  },

  async setSavingsTarget(amount: number | null): Promise<void> {
    if (amount !== null && (!Number.isInteger(amount) || amount <= 0)) throw new Error('Enter an amount greater than zero');
    data.settings = { ...data.settings, savingsTarget: amount, updatedAt: nowISO() };
    await commit(true);
  },

  /** All transactions as CSV (amounts in major units), for spreadsheets. */
  exportCsv(): string {
    const catName = new Map(liveCats().map((c) => [c.id, c.name]));
    const esc = (v: unknown) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const sharedWith = (t: Transaction) =>
      t.split?.people.map((p, i) => `${personLabel(p, i)}: ${(p.amount / 100).toFixed(2)}`).join('; ') ?? '';
    const header = ['date', 'name', 'type', 'amount', 'category', 'payment_method', 'necessity', 'tags', 'notes', 'my_share', 'shared_with', 'card_bill'];
    const rows = liveTxns()
      .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt))
      .map((t) =>
        [t.date, t.name, t.type, (t.amount / 100).toFixed(2), catName.get(t.categoryId) ?? '', t.paymentMethod, t.necessity, t.tags.join(' '), t.notes, (myShare(t) / 100).toFixed(2), sharedWith(t), billOf(t)?.name ?? '']
          .map(esc)
          .join(','),
      );
    return [header.join(','), ...rows].join('\n');
  },
};

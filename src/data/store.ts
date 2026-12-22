// The on-device data store. Every read and write happens here first, so the app is
// instant and works offline; sync.ts mirrors this data to GitHub in the background.

import {
  ACCOUNT_KINDS,
  FREQUENCIES,
  PAYMENT_METHODS,
  type Account,
  type AccountInput,
  type Balance,
  type Category,
  type CategoryInput,
  type CategorySpend,
  type Contribution,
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
  type StoredCategory,
  type StoredContribution,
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
import { shiftMonth, todayISO } from '../format';
import { balanceId, computeNetWorth } from './networth';
import { isSaving } from './budget';
import { computePeople } from './people';
import { goalProgress, goalTxnId } from './goals';
import { addDays, isRealDate, isRecurringTxnId, occurrenceId, occurrences } from './recurrence';

export interface LedgerData {
  transactions: Map<string, StoredTxn>;
  categories: Map<string, StoredCategory>;
  recurring: Map<string, StoredRule>;
  accounts: Map<string, StoredAccount>;
  balances: Map<string, StoredBalance>;
  settlements: Map<string, StoredSettlement>;
  goals: Map<string, StoredGoal>;
  contributions: Map<string, StoredContribution>;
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
const autoStamp = (rule: RecurringRule) => new Date(Math.floor(Date.parse(rule.updatedAt) / 1000)).toISOString();

function buildEntry(r: RecurringRule, date: string): Transaction {
  const cat = data.categories.get(r.categoryId);
  // The category may have been deleted on another device; fall back to "Other" if it still exists.
  const other = r.type === 'debit' ? 'exp-other' : 'inc-other';
  const fallback = data.categories.get(other);
  const categoryId = (!cat || !isLiveCat(cat)) && fallback && isLiveCat(fallback) ? other : r.categoryId;
  return {
    id: occurrenceId(r.id, date, r.frequency),
    name: r.name,
    amount: r.amount,
    type: r.type,
    categoryId,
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

/** Add every recurring entry that is due and not yet added. Returns the new entries. */
export async function postDue(): Promise<Transaction[]> {
  const posted = addDue(liveRules());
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
            t.split?.people.some((p) => p.name.toLowerCase().includes(q))),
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
  async upcoming(days: number): Promise<{ rule: RecurringRule; date: string }[]> {
    const today = todayISO();
    return liveRules()
      .flatMap((rule) => pendingDates(rule, today, addDays(today, days)).map((date) => ({ rule, date })))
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
      if (t.type !== 'debit' || t.split || t.date < since || t.date > todayISO() || /^(rec|goal):/.test(t.id)) continue;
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
        recurringCount: liveRules().filter((r) => r.categoryId === c.id).length,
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
    if (v.kind !== existing.kind && [...liveTxns(), ...liveRules()].some((t) => t.categoryId === id))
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

  /** Delete a category; its transactions and recurring rules move to `reassignTo` (required if any exist). */
  async deleteCategory(id: string, reassignTo?: string): Promise<void> {
    const used = liveTxns().filter((t) => t.categoryId === id);
    const rules = liveRules().filter((r) => r.categoryId === id);
    if (used.length || rules.length) {
      const target = reassignTo ? data.categories.get(reassignTo) : undefined;
      if (!target || !isLiveCat(target) || reassignTo === id)
        throw new Error('This category is in use; choose where to move its transactions');
      const ts = nowISO();
      for (const t of used) data.transactions.set(t.id, { ...t, categoryId: target.id, updatedAt: ts });
      for (const r of rules) data.recurring.set(r.id, { ...r, categoryId: target.id, updatedAt: ts });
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
    /** Your share of recurring debits still to come this month, by category. */
    const due = new Map<string, number>();
    if (isCurrent)
      for (const r of liveRules()) {
        if (r.type !== 'debit') continue;
        const n = pendingDates(r, today, `${month}-${String(days).padStart(2, '0')}`).length;
        if (n) due.set(r.categoryId, (due.get(r.categoryId) ?? 0) + n * myShare(r));
      }

    const perCategory = (kind: 'expense' | 'income', list: Transaction[]): CategorySpend[] =>
      liveCats()
        .filter((c) => c.kind === kind && !saving.has(c.id))
        .map((c) => {
          const mine = list.filter((t) => t.categoryId === c.id);
          const fixed = mine.filter((t) => isRecurringTxnId(t.id));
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
    const header = ['date', 'name', 'type', 'amount', 'category', 'payment_method', 'necessity', 'tags', 'notes', 'my_share', 'shared_with'];
    const rows = liveTxns()
      .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt))
      .map((t) =>
        [t.date, t.name, t.type, (t.amount / 100).toFixed(2), catName.get(t.categoryId) ?? '', t.paymentMethod, t.necessity, t.tags.join(' '), t.notes, (myShare(t) / 100).toFixed(2), sharedWith(t)]
          .map(esc)
          .join(','),
      );
    return [header.join(','), ...rows].join('\n');
  },
};

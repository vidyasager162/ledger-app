// The on-device data store. Every read and write happens here first, so the app is
// instant and works offline; sync.ts mirrors this data to GitHub in the background.

import {
  PAYMENT_METHODS,
  type Category,
  type CategoryInput,
  type CategorySpend,
  type MonthSummary,
  type Necessity,
  type PaymentMethod,
  type Settings,
  type StoredCategory,
  type StoredSettings,
  type StoredTxn,
  type Transaction,
  type TransactionInput,
  type TxnType,
} from '../types';
import { idbGet, idbSet } from './idb';
import { shiftMonth } from '../format';

export interface LedgerData {
  transactions: Map<string, StoredTxn>;
  categories: Map<string, StoredCategory>;
  settings: StoredSettings;
}

interface PersistedData {
  version: 1;
  transactions: StoredTxn[];
  categories: StoredCategory[];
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
    settings: { currency: 'INR', updatedAt: EPOCH },
  };
}

export async function initStore() {
  const saved = await idbGet<PersistedData>('data');
  data = saved
    ? {
        transactions: new Map(saved.transactions.map((t) => [t.id, t])),
        categories: new Map(saved.categories.map((c) => [c.id, c])),
        settings: saved.settings,
      }
    : freshData();
  // Ask the browser not to evict our storage under pressure (granted silently for installed apps).
  navigator.storage?.persist?.().catch(() => {});
}

async function persist() {
  const out: PersistedData = {
    version: 1,
    transactions: [...data.transactions.values()],
    categories: [...data.categories.values()],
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
const liveCats = () => [...data.categories.values()].filter(isLiveCat);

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
            t.tags.some((tag) => tag.includes(q.replace(/^#/, '')))),
      )
      .sort(byNewest);
  },

  async createTransaction(input: TransactionInput): Promise<Transaction> {
    const v = validateTxn(input);
    const ts = nowISO();
    const t: Transaction = { id: newId(), ...v, createdAt: ts, updatedAt: ts };
    data.transactions.set(t.id, t);
    await commit(true);
    return t;
  },

  async updateTransaction(id: string, input: TransactionInput): Promise<Transaction> {
    const existing = data.transactions.get(id);
    if (!existing || !isLiveTxn(existing)) throw new Error('Transaction not found');
    const t: Transaction = { ...existing, ...validateTxn(input), updatedAt: nowISO() };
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
      .map((c) => ({ ...c, transactionCount: counts.get(c.id) ?? 0 }))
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
    if (v.kind !== existing.kind && liveTxns().some((t) => t.categoryId === id))
      throw new Error('Cannot change kind of a category that already has transactions');
    const c: Category = { ...existing, ...v, updatedAt: nowISO() };
    delete c.transactionCount;
    data.categories.set(id, c);
    await commit(true);
    return c;
  },

  /** Delete a category; its transactions move to `reassignTo` (required if any exist). */
  async deleteCategory(id: string, reassignTo?: string): Promise<void> {
    const used = liveTxns().filter((t) => t.categoryId === id);
    if (used.length) {
      const target = reassignTo ? data.categories.get(reassignTo) : undefined;
      if (!target || !isLiveCat(target) || reassignTo === id)
        throw new Error(`This category has ${used.length} transactions; choose where to move them`);
      const ts = nowISO();
      for (const t of used) data.transactions.set(t.id, { ...t, categoryId: target.id, updatedAt: ts });
    }
    data.categories.set(id, { id, deleted: true, updatedAt: nowISO() });
    await commit(true);
  },

  async summary(month: string): Promise<MonthSummary> {
    const all = liveTxns();
    const txns = all.filter((t) => t.date.startsWith(month));
    const prevMonth = shiftMonth(month, -1);
    const sum = (list: Transaction[]) => list.reduce((a, t) => a + t.amount, 0);
    const debits = txns.filter((t) => t.type === 'debit');
    const credits = txns.filter((t) => t.type === 'credit');

    const perCategory = (kind: 'expense' | 'income', list: Transaction[]): CategorySpend[] =>
      liveCats()
        .filter((c) => c.kind === kind)
        .map((c) => {
          const mine = list.filter((t) => t.categoryId === c.id);
          return { categoryId: c.id, name: c.name, budget: c.monthlyBudget, amount: sum(mine), count: mine.length };
        })
        .filter((c) => c.amount > 0 || c.budget !== null)
        .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));

    const [y, m] = month.split('-').map(Number);
    const days = new Date(y, m, 0).getDate();
    const daily = Array.from({ length: days }, (_, i) => {
      const date = `${month}-${String(i + 1).padStart(2, '0')}`;
      return {
        date,
        debit: sum(debits.filter((t) => t.date === date)),
        credit: sum(credits.filter((t) => t.date === date)),
      };
    });

    const methods = new Map<PaymentMethod, number>();
    for (const t of debits) methods.set(t.paymentMethod, (methods.get(t.paymentMethod) ?? 0) + t.amount);

    return {
      month,
      totalDebit: sum(debits),
      totalCredit: sum(credits),
      net: sum(credits) - sum(debits),
      transactionCount: txns.length,
      previousMonthDebit: sum(all.filter((t) => t.type === 'debit' && t.date.startsWith(prevMonth))),
      byCategory: perCategory('expense', debits),
      incomeByCategory: perCategory('income', credits),
      daily,
      necessity: {
        need: sum(debits.filter((t) => t.necessity === 'need')),
        want: sum(debits.filter((t) => t.necessity === 'want')),
        unmarked: sum(debits.filter((t) => !t.necessity)),
      },
      byPaymentMethod: [...methods.entries()].map(([method, amount]) => ({ method, amount })).sort((a, b) => b.amount - a.amount),
    };
  },

  async settings(): Promise<Settings> {
    return { currency: data.settings.currency };
  },

  async updateSettings(s: Settings): Promise<Settings> {
    const currency = String(s.currency ?? '').toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) throw new Error('Currency must be a 3-letter ISO code');
    data.settings = { currency, updatedAt: nowISO() };
    await commit(true);
    return { currency };
  },

  /** All transactions as CSV (amounts in major units), for spreadsheets. */
  exportCsv(): string {
    const catName = new Map(liveCats().map((c) => [c.id, c.name]));
    const esc = (v: unknown) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = ['date', 'name', 'type', 'amount', 'category', 'payment_method', 'necessity', 'tags', 'notes'];
    const rows = liveTxns()
      .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt))
      .map((t) =>
        [t.date, t.name, t.type, (t.amount / 100).toFixed(2), catName.get(t.categoryId) ?? '', t.paymentMethod, t.necessity, t.tags.join(' '), t.notes]
          .map(esc)
          .join(','),
      );
    return [header.join(','), ...rows].join('\n');
  },
};

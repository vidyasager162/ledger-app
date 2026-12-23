// How ledger data is laid out as files in the GitHub repo, and how two copies merge.
//
//   categories.json            all categories
//   settings.json              currency etc.
//   recurring.json             recurring rules (only once there is one)
//   accounts.json             what counts towards net worth (only once there is one)
//   balances.json             the balances entered for those accounts
//   settlements.json          payments between you and people you share with
//   goals.json                savings goals
//   contributions.json        money added to those goals
//   emis.json                 credit card EMI plans (only once there is one)
//   bills.json                credit card bills; their items are transactions
//   transactions/2026-12.json  one file per month, one transaction per line
//
// Merging is per record, "last write wins" on updatedAt. Deletions are kept as small
// tombstones so they propagate. A record missing from a file never means "deleted".

import {
  ACCOUNT_KINDS,
  EMI_RATE_TYPES,
  FREQUENCIES,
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
} from '../types';
import { balanceId } from './networth';
import { parseSplit } from './split';
import { isRealDate, isScheduledTxnId } from './recurrence';
import type { LedgerData } from './store';

export const CATEGORIES_PATH = 'categories.json';
export const SETTINGS_PATH = 'settings.json';
export const RECURRING_PATH = 'recurring.json';
export const ACCOUNTS_PATH = 'accounts.json';
export const BALANCES_PATH = 'balances.json';
export const monthPath = (month: string) => `transactions/${month}.json`;
const MONTH_PATH_RE = /^transactions\/(\d{4}-\d{2})\.json$/;

export const SETTLEMENTS_PATH = 'settlements.json';
export const GOALS_PATH = 'goals.json';
export const CONTRIBUTIONS_PATH = 'contributions.json';
export const EMIS_PATH = 'emis.json';
export const BILLS_PATH = 'bills.json';
const FIXED_PATHS = [
  CATEGORIES_PATH,
  SETTINGS_PATH,
  RECURRING_PATH,
  ACCOUNTS_PATH,
  BALANCES_PATH,
  SETTLEMENTS_PATH,
  GOALS_PATH,
  CONTRIBUTIONS_PATH,
  EMIS_PATH,
  BILLS_PATH,
];
export const isLedgerPath = (p: string) => FIXED_PATHS.includes(p) || MONTH_PATH_RE.test(p);

/** Tombstones older than this are dropped; every device will have synced long before. */
const TOMBSTONE_TTL_MS = 180 * 24 * 3600 * 1000;

// ---------- serialisation (stable key order + sorting so git diffs stay minimal) ----------

function txnLine(t: StoredTxn) {
  if ('deleted' in t) return JSON.stringify({ id: t.id, date: t.date, deleted: true, updatedAt: t.updatedAt });
  return JSON.stringify({
    id: t.id,
    date: t.date,
    name: t.name,
    amount: t.amount,
    type: t.type,
    categoryId: t.categoryId,
    paymentMethod: t.paymentMethod,
    necessity: t.necessity,
    tags: t.tags,
    notes: t.notes,
    split: t.split, // left out of the file when undefined
    bill: t.bill,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  });
}

function categoryLine(c: StoredCategory) {
  if ('deleted' in c) return JSON.stringify({ id: c.id, deleted: true, updatedAt: c.updatedAt });
  return JSON.stringify({ id: c.id, name: c.name, kind: c.kind, monthlyBudget: c.monthlyBudget, saving: c.saving, updatedAt: c.updatedAt });
}

function ruleLine(r: StoredRule) {
  if ('deleted' in r) return JSON.stringify({ id: r.id, deleted: true, updatedAt: r.updatedAt });
  return JSON.stringify({
    id: r.id,
    name: r.name,
    amount: r.amount,
    type: r.type,
    frequency: r.frequency,
    startDate: r.startDate,
    endDate: r.endDate,
    paused: r.paused,
    postFrom: r.postFrom,
    categoryId: r.categoryId,
    paymentMethod: r.paymentMethod,
    necessity: r.necessity,
    tags: r.tags,
    notes: r.notes,
    split: r.split,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  });
}

function accountLine(a: StoredAccount) {
  if ('deleted' in a) return JSON.stringify({ id: a.id, deleted: true, updatedAt: a.updatedAt });
  return JSON.stringify({ id: a.id, name: a.name, kind: a.kind, createdAt: a.createdAt, updatedAt: a.updatedAt });
}

function balanceLine(b: StoredBalance) {
  if ('deleted' in b) return JSON.stringify({ id: b.id, deleted: true, updatedAt: b.updatedAt });
  return JSON.stringify({ id: b.id, accountId: b.accountId, date: b.date, amount: b.amount, updatedAt: b.updatedAt });
}

function settlementLine(s: StoredSettlement) {
  if ('deleted' in s) return JSON.stringify({ id: s.id, deleted: true, updatedAt: s.updatedAt });
  return JSON.stringify({ id: s.id, date: s.date, person: s.person, direction: s.direction, amount: s.amount, updatedAt: s.updatedAt });
}

function goalLine(g: StoredGoal) {
  if ('deleted' in g) return JSON.stringify({ id: g.id, deleted: true, updatedAt: g.updatedAt });
  return JSON.stringify({
    id: g.id,
    name: g.name,
    target: g.target,
    startAmount: g.startAmount,
    deadline: g.deadline,
    createdAt: g.createdAt,
    updatedAt: g.updatedAt,
  });
}

function contributionLine(c: StoredContribution) {
  if ('deleted' in c) return JSON.stringify({ id: c.id, deleted: true, updatedAt: c.updatedAt });
  return JSON.stringify({ id: c.id, goalId: c.goalId, date: c.date, amount: c.amount, updatedAt: c.updatedAt });
}

function emiLine(e: StoredEmi) {
  if ('deleted' in e) return JSON.stringify({ id: e.id, deleted: true, updatedAt: e.updatedAt });
  return JSON.stringify({
    id: e.id,
    name: e.name,
    principal: e.principal,
    rateType: e.rateType,
    annualRate: e.annualRate,
    months: e.months,
    gstRate: e.gstRate,
    fee: e.fee,
    firstDate: e.firstDate,
    categoryId: e.categoryId,
    necessity: e.necessity,
    postFrom: e.postFrom,
    closedOn: e.closedOn,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
  });
}

function billLine(b: StoredBill) {
  if ('deleted' in b) return JSON.stringify({ id: b.id, deleted: true, updatedAt: b.updatedAt });
  return JSON.stringify({ id: b.id, name: b.name, date: b.date, total: b.total, createdAt: b.createdAt, updatedAt: b.updatedAt });
}

const listBlock = (lines: string[]) => (lines.length ? `[\n    ${lines.join(',\n    ')}\n  ]` : '[]');

function serializeMonth(month: string, records: StoredTxn[]) {
  const sorted = [...records].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      ('createdAt' in a ? a.createdAt : '').localeCompare('createdAt' in b ? b.createdAt : '') ||
      a.id.localeCompare(b.id),
  );
  return `{\n  "format": "ledger/transactions@1",\n  "month": "${month}",\n  "transactions": ${listBlock(sorted.map(txnLine))}\n}\n`;
}

function serializeCategories(records: StoredCategory[]) {
  const sorted = [...records].sort((a, b) => a.id.localeCompare(b.id));
  return `{\n  "format": "ledger/categories@1",\n  "categories": ${listBlock(sorted.map(categoryLine))}\n}\n`;
}

function serializeRules(records: StoredRule[]) {
  const sorted = [...records].sort((a, b) => a.id.localeCompare(b.id));
  return `{\n  "format": "ledger/recurring@1",\n  "recurring": ${listBlock(sorted.map(ruleLine))}\n}\n`;
}

function serializeList<T extends { id: string }>(key: string, records: Iterable<T>, line: (r: T) => string) {
  const sorted = [...records].sort((a, b) => a.id.localeCompare(b.id));
  return `{\n  "format": "ledger/${key}@1",\n  "${key}": ${listBlock(sorted.map(line))}\n}\n`;
}

function serializeSettings(s: StoredSettings) {
  return JSON.stringify({ format: 'ledger/settings@1', currency: s.currency, savingsTarget: s.savingsTarget, updatedAt: s.updatedAt }, null, 2) + '\n';
}

/**
 * The full set of files that represent `data`. `existingPaths` are files already in the repo:
 * a month file whose records have all moved elsewhere is rewritten as empty, not left stale.
 */
export function buildFiles(data: LedgerData, existingPaths: string[] = []): Map<string, string> {
  const files = new Map<string, string>();
  files.set(CATEGORIES_PATH, serializeCategories([...data.categories.values()]));
  files.set(SETTINGS_PATH, serializeSettings(data.settings));
  if (data.recurring.size || existingPaths.includes(RECURRING_PATH))
    files.set(RECURRING_PATH, serializeRules([...data.recurring.values()]));
  if (data.accounts.size || existingPaths.includes(ACCOUNTS_PATH))
    files.set(ACCOUNTS_PATH, serializeList('accounts', data.accounts.values(), accountLine));
  if (data.balances.size || existingPaths.includes(BALANCES_PATH))
    files.set(BALANCES_PATH, serializeList('balances', data.balances.values(), balanceLine));
  if (data.settlements.size || existingPaths.includes(SETTLEMENTS_PATH))
    files.set(SETTLEMENTS_PATH, serializeList('settlements', data.settlements.values(), settlementLine));
  if (data.goals.size || existingPaths.includes(GOALS_PATH))
    files.set(GOALS_PATH, serializeList('goals', data.goals.values(), goalLine));
  if (data.contributions.size || existingPaths.includes(CONTRIBUTIONS_PATH))
    files.set(CONTRIBUTIONS_PATH, serializeList('contributions', data.contributions.values(), contributionLine));
  if (data.emis.size || existingPaths.includes(EMIS_PATH)) files.set(EMIS_PATH, serializeList('emis', data.emis.values(), emiLine));
  if (data.bills.size || existingPaths.includes(BILLS_PATH)) files.set(BILLS_PATH, serializeList('bills', data.bills.values(), billLine));
  const byMonth = new Map<string, StoredTxn[]>();
  for (const p of existingPaths) {
    const m = p.match(MONTH_PATH_RE);
    if (m) byMonth.set(m[1], []);
  }
  for (const t of data.transactions.values()) {
    const m = t.date.slice(0, 7);
    if (!byMonth.has(m)) byMonth.set(m, []);
    byMonth.get(m)!.push(t);
  }
  for (const [m, list] of byMonth) files.set(monthPath(m), serializeMonth(m, list));
  return files;
}

// ---------- parsing (defensive: the repo is plain text anyone with access can edit) ----------

export type ParsedFile =
  | { kind: 'transactions'; records: StoredTxn[] }
  | { kind: 'categories'; records: StoredCategory[] }
  | { kind: 'recurring'; records: StoredRule[] }
  | { kind: 'accounts'; records: StoredAccount[] }
  | { kind: 'balances'; records: StoredBalance[] }
  | { kind: 'settlements'; records: StoredSettlement[] }
  | { kind: 'goals'; records: StoredGoal[] }
  | { kind: 'contributions'; records: StoredContribution[] }
  | { kind: 'emis'; records: StoredEmi[] }
  | { kind: 'bills'; records: StoredBill[] }
  | { kind: 'settings'; settings: StoredSettings };

const str = (v: unknown): v is string => typeof v === 'string';

function validTxn(r: any): StoredTxn | null {
  if (!r || !str(r.id) || !str(r.date) || !str(r.updatedAt) || !/^\d{4}-\d{2}-\d{2}$/.test(r.date)) return null;
  if (r.deleted === true) return { id: r.id, date: r.date, deleted: true, updatedAt: r.updatedAt };
  if (!str(r.name) || !Number.isInteger(r.amount) || r.amount <= 0) return null;
  if (r.type !== 'debit' && r.type !== 'credit') return null;
  if (!str(r.categoryId)) return null;
  const split = parseSplit(r.split, r.amount);
  return {
    id: r.id,
    date: r.date,
    name: r.name,
    amount: r.amount,
    type: r.type,
    categoryId: r.categoryId,
    paymentMethod: str(r.paymentMethod) ? r.paymentMethod : 'other',
    necessity: r.necessity === 'need' || r.necessity === 'want' ? r.necessity : null,
    tags: Array.isArray(r.tags) ? r.tags.filter(str) : [],
    notes: str(r.notes) ? r.notes : '',
    ...(split ? { split } : {}),
    ...(str(r.bill?.id) ? { bill: { id: r.bill.id, ...(r.bill.linked === true ? { linked: true as const } : {}) } } : {}),
    createdAt: str(r.createdAt) ? r.createdAt : r.updatedAt,
    updatedAt: r.updatedAt,
  };
}

function validCategory(r: any): StoredCategory | null {
  if (!r || !str(r.id) || !str(r.updatedAt)) return null;
  if (r.deleted === true) return { id: r.id, deleted: true, updatedAt: r.updatedAt };
  if (!str(r.name) || (r.kind !== 'expense' && r.kind !== 'income')) return null;
  const budget = Number.isInteger(r.monthlyBudget) && r.monthlyBudget > 0 ? r.monthlyBudget : null;
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    monthlyBudget: budget,
    ...(typeof r.saving === 'boolean' ? { saving: r.saving } : {}),
    updatedAt: r.updatedAt,
  };
}

function validRule(r: any): StoredRule | null {
  if (!r || !str(r.id) || !str(r.updatedAt)) return null;
  if (r.deleted === true) return { id: r.id, deleted: true, updatedAt: r.updatedAt };
  if (!FREQUENCIES.includes(r.frequency) || !str(r.startDate) || !isRealDate(r.startDate)) return null;
  const base = validTxn({ ...r, date: r.startDate });
  if (!base || 'deleted' in base) return null;
  const { date: startDate, ...rest } = base;
  return {
    ...rest,
    frequency: r.frequency,
    startDate,
    endDate: str(r.endDate) && isRealDate(r.endDate) ? r.endDate : null,
    paused: r.paused === true,
    postFrom: str(r.postFrom) && isRealDate(r.postFrom) ? r.postFrom : startDate,
  };
}

function validAccount(r: any): StoredAccount | null {
  if (!r || !str(r.id) || !str(r.updatedAt)) return null;
  if (r.deleted === true) return { id: r.id, deleted: true, updatedAt: r.updatedAt };
  if (!str(r.name) || !str(r.kind) || !Object.hasOwn(ACCOUNT_KINDS, r.kind)) return null;
  return { id: r.id, name: r.name, kind: r.kind, createdAt: str(r.createdAt) ? r.createdAt : r.updatedAt, updatedAt: r.updatedAt };
}

function validBalance(r: any): StoredBalance | null {
  if (!r || !str(r.id) || !str(r.updatedAt)) return null;
  if (r.deleted === true) return { id: r.id, deleted: true, updatedAt: r.updatedAt };
  if (!str(r.accountId) || !str(r.date) || !isRealDate(r.date) || !Number.isInteger(r.amount) || r.amount < 0) return null;
  // The id must match, or one account could end up with two balances for the same day.
  if (r.id !== balanceId(r.accountId, r.date)) return null;
  return { id: r.id, accountId: r.accountId, date: r.date, amount: r.amount, updatedAt: r.updatedAt };
}

const positive = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;

function validSettlement(r: any): StoredSettlement | null {
  if (!r || !str(r.id) || !str(r.updatedAt)) return null;
  if (r.deleted === true) return { id: r.id, deleted: true, updatedAt: r.updatedAt };
  if (!str(r.person) || !r.person.trim() || !str(r.date) || !isRealDate(r.date) || !positive(r.amount)) return null;
  if (r.direction !== 'in' && r.direction !== 'out') return null;
  return { id: r.id, person: r.person, direction: r.direction, amount: r.amount, date: r.date, updatedAt: r.updatedAt };
}

function validGoal(r: any): StoredGoal | null {
  if (!r || !str(r.id) || !str(r.updatedAt)) return null;
  if (r.deleted === true) return { id: r.id, deleted: true, updatedAt: r.updatedAt };
  if (!str(r.name) || !positive(r.target)) return null;
  return {
    id: r.id,
    name: r.name,
    target: r.target,
    startAmount: positive(r.startAmount) ? r.startAmount : 0,
    deadline: str(r.deadline) && isRealDate(r.deadline) ? r.deadline : null,
    createdAt: str(r.createdAt) ? r.createdAt : r.updatedAt,
    updatedAt: r.updatedAt,
  };
}

function validContribution(r: any): StoredContribution | null {
  if (!r || !str(r.id) || !str(r.updatedAt)) return null;
  if (r.deleted === true) return { id: r.id, deleted: true, updatedAt: r.updatedAt };
  if (!str(r.goalId) || !str(r.date) || !isRealDate(r.date) || !Number.isInteger(r.amount) || r.amount === 0) return null;
  return { id: r.id, goalId: r.goalId, amount: r.amount, date: r.date, updatedAt: r.updatedAt };
}

function validEmi(r: any): StoredEmi | null {
  if (!r || !str(r.id) || !str(r.updatedAt)) return null;
  if (r.deleted === true) return { id: r.id, deleted: true, updatedAt: r.updatedAt };
  const percent = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= 100;
  if (!str(r.name) || !positive(r.principal) || !EMI_RATE_TYPES.includes(r.rateType) || !percent(r.annualRate)) return null;
  if (!positive(r.months) || r.months > 120 || !str(r.firstDate) || !isRealDate(r.firstDate) || !str(r.categoryId)) return null;
  return {
    id: r.id,
    name: r.name,
    principal: r.principal,
    rateType: r.rateType,
    annualRate: r.annualRate,
    months: r.months,
    gstRate: percent(r.gstRate) ? r.gstRate : 18,
    fee: positive(r.fee) ? r.fee : 0,
    firstDate: r.firstDate,
    categoryId: r.categoryId,
    necessity: r.necessity === 'need' || r.necessity === 'want' ? r.necessity : null,
    // Without a valid start, add nothing old.
    postFrom: str(r.postFrom) && isRealDate(r.postFrom) ? r.postFrom : r.updatedAt.slice(0, 10),
    closedOn: str(r.closedOn) && isRealDate(r.closedOn) ? r.closedOn : null,
    createdAt: str(r.createdAt) ? r.createdAt : r.updatedAt,
    updatedAt: r.updatedAt,
  };
}

function validBill(r: any): StoredBill | null {
  if (!r || !str(r.id) || !str(r.updatedAt)) return null;
  if (r.deleted === true) return { id: r.id, deleted: true, updatedAt: r.updatedAt };
  if (!str(r.name) || !str(r.date) || !isRealDate(r.date)) return null;
  return {
    id: r.id,
    name: r.name,
    date: r.date,
    total: positive(r.total) ? r.total : null,
    createdAt: str(r.createdAt) ? r.createdAt : r.updatedAt,
    updatedAt: r.updatedAt,
  };
}

/** Returns null if the file can't be understood; the caller must then leave it untouched. */
export function parseFile(path: string, text: string): ParsedFile | null {
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  if (path === CATEGORIES_PATH) {
    if (!Array.isArray(json?.categories)) return null;
    return { kind: 'categories', records: json.categories.map(validCategory).filter(Boolean) };
  }
  if (path === RECURRING_PATH) {
    if (!Array.isArray(json?.recurring)) return null;
    return { kind: 'recurring', records: json.recurring.map(validRule).filter(Boolean) };
  }
  if (path === ACCOUNTS_PATH) {
    if (!Array.isArray(json?.accounts)) return null;
    return { kind: 'accounts', records: json.accounts.map(validAccount).filter(Boolean) };
  }
  if (path === BALANCES_PATH) {
    if (!Array.isArray(json?.balances)) return null;
    return { kind: 'balances', records: json.balances.map(validBalance).filter(Boolean) };
  }
  if (path === SETTLEMENTS_PATH) {
    if (!Array.isArray(json?.settlements)) return null;
    return { kind: 'settlements', records: json.settlements.map(validSettlement).filter(Boolean) };
  }
  if (path === GOALS_PATH) {
    if (!Array.isArray(json?.goals)) return null;
    return { kind: 'goals', records: json.goals.map(validGoal).filter(Boolean) };
  }
  if (path === CONTRIBUTIONS_PATH) {
    if (!Array.isArray(json?.contributions)) return null;
    return { kind: 'contributions', records: json.contributions.map(validContribution).filter(Boolean) };
  }
  if (path === EMIS_PATH) {
    if (!Array.isArray(json?.emis)) return null;
    return { kind: 'emis', records: json.emis.map(validEmi).filter(Boolean) };
  }
  if (path === BILLS_PATH) {
    if (!Array.isArray(json?.bills)) return null;
    return { kind: 'bills', records: json.bills.map(validBill).filter(Boolean) };
  }
  if (path === SETTINGS_PATH) {
    if (!str(json?.currency) || !str(json?.updatedAt)) return null;
    const target = positive(json.savingsTarget) || json.savingsTarget === null ? { savingsTarget: json.savingsTarget } : {};
    return { kind: 'settings', settings: { currency: json.currency, ...target, updatedAt: json.updatedAt } };
  }
  if (MONTH_PATH_RE.test(path)) {
    if (!Array.isArray(json?.transactions)) return null;
    return { kind: 'transactions', records: json.transactions.map(validTxn).filter(Boolean) };
  }
  return null;
}

// ---------- merging ----------

/** Deterministic winner so every device picks the same one, even on equal timestamps. */
function newer<T extends { updatedAt: string }>(a: T, b: T): T {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? a : b;
  // A device still running an older version drops fields it doesn't know, without touching updatedAt.
  // Prefer the copy that still has them, so nothing is lost while devices update.
  for (const field of ['split', 'bill', 'saving', 'savingsTarget']) if (field in a !== field in b) return field in a ? a : b;
  return JSON.stringify(a) >= JSON.stringify(b) ? a : b;
}

/** Merge a parsed remote file into local data. Returns true if local data changed. */
export function mergeInto(data: LedgerData, file: ParsedFile): boolean {
  let changed = false;
  if (file.kind === 'settings') {
    const win = newer(data.settings, file.settings);
    if (win !== data.settings) {
      data.settings = win;
      changed = true;
    }
    return changed;
  }
  const map = data[file.kind] as Map<string, { updatedAt: string }>;
  for (const remote of file.records) {
    const local = map.get(remote.id);
    if (!local || newer(local, remote) === remote) {
      if (!local || JSON.stringify(local) !== JSON.stringify(remote)) {
        map.set(remote.id, remote);
        changed = true;
      }
    }
  }
  return changed;
}

/** Drop tombstones every device has had ample time to see. Returns true if anything was removed. */
export function pruneTombstones(data: LedgerData, now = Date.now()): boolean {
  let changed = false;
  for (const map of [
    data.transactions,
    data.categories,
    data.recurring,
    data.accounts,
    data.balances,
    data.settlements,
    data.goals,
    data.contributions,
    data.emis,
    data.bills,
  ] as Map<string, { deleted?: true; updatedAt: string }>[]) {
    for (const [id, r] of map) {
      // A deleted recurring entry or EMI keeps its tombstone for good: it's what stops it being re-added.
      if (isScheduledTxnId(id)) continue;
      if (r.deleted && now - Date.parse(r.updatedAt) > TOMBSTONE_TTL_MS) {
        map.delete(id);
        changed = true;
      }
    }
  }
  return changed;
}

export const DATA_REPO_README = `# Ledger data

This private repository is the sync store for the Ledger expense tracker app.
The app keeps its own copy on each device and commits here whenever something changes.

## Files

- \`categories.json\`: expense and income categories, with optional monthly budgets
- \`settings.json\`: display currency and monthly savings target
- \`recurring.json\`: recurring transactions (rent, subscriptions, salary) and their schedules
- \`accounts.json\`: what you own and owe, for net worth
- \`balances.json\`: the balances you recorded for those accounts, one per account per day
- \`settlements.json\`: payments between you and people you share with (\`in\` = they paid you)
- \`goals.json\`, \`contributions.json\`: savings goals and the money added to them
- \`emis.json\`: credit card EMI plans; each instalment is a transaction whose id starts with \`emi:\`
- \`bills.json\`: credit card bills; a transaction with \`bill\` is an item of that bill (\`linked\` = logged separately, on its own date)
- \`transactions/YYYY-MM.json\`: one file per month, one transaction per line

## Conventions

- **Amounts are integers in minor units** (paise/cents): \`16550\` means 165.50.
- \`type\` is \`debit\` (money out) or \`credit\` (money in).
- \`amount\` is the full amount. If \`split\` is present, it lists the other people's shares; yours is what's left.
- Records carry an \`updatedAt\` timestamp; when two devices edit the same record, the newer edit wins.
- A deleted record stays for a while as \`{ "id", "deleted": true, "updatedAt" }\` so the deletion reaches every device.

You can edit these files by hand: keep them valid JSON and set \`updatedAt\` on any record you change to the
current time (e.g. \`2026-12-13T10:00:00.000Z\`) so your edit wins. The app merges it on its next sync.
A file the app can't parse is left untouched and reported in the app's sync status.
`;

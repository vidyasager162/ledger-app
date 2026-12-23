// End-to-end sync tests: two simulated devices against an in-memory fake of the GitHub API.
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BillInput, EmiInput, RecurringInput, Split, TransactionInput } from '../types';


// ---------- fake GitHub ----------

class FakeGitHub {
  blobs = new Map<string, string>();
  trees = new Map<string, Map<string, string>>(); // tree sha -> path -> blob sha
  commits = new Map<string, { tree: string; parent: string | null; message: string }>();
  head: string | null = null;
  isPrivate = true;
  requests = 0;
  /** Runs once, just before the next ref update is applied (to simulate another device pushing first). */
  beforePatch: (() => Promise<void>) | null = null;

  private sha(kind: string, s: string) {
    return createHash('sha1').update(kind + s).digest('hex');
  }
  putBlob(content: string) {
    const sha = this.sha('blob', content);
    this.blobs.set(sha, content);
    return sha;
  }
  putTree(entries: Map<string, string>) {
    const sha = this.sha('tree', JSON.stringify([...entries].sort()));
    this.trees.set(sha, entries);
    return sha;
  }
  putCommit(tree: string, parent: string | null, message: string) {
    const sha = this.sha('commit', tree + parent + message + this.commits.size);
    this.commits.set(sha, { tree, parent, message });
    return sha;
  }
  files(): Record<string, string> {
    if (!this.head) return {};
    const tree = this.trees.get(this.commits.get(this.head)!.tree)!;
    return Object.fromEntries([...tree].map(([p, b]) => [p, this.blobs.get(b)!]));
  }
  commitCount() {
    let n = 0;
    for (let c = this.head; c; c = this.commits.get(c)!.parent) n++;
    return n;
  }
  /** Edit a file directly, as if by hand on github.com. */
  editFile(path: string, content: string) {
    const tree = new Map(this.trees.get(this.commits.get(this.head!)!.tree)!);
    tree.set(path, this.putBlob(content));
    this.head = this.putCommit(this.putTree(tree), this.head, `edit ${path}`);
  }

  fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    this.requests++;
    const url = new URL(input);
    const path = url.pathname.replace(/^\/repos\/me\/ledger-data/, '');
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body as string) : null;
    const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status });

    if (method === 'GET' && path === '') return json(200, { private: this.isPrivate, default_branch: 'main' });
    if (method === 'PUT' && path === '/contents/README.md') {
      if (this.head) return json(422, { message: 'exists' });
      const content = Buffer.from(body.content, 'base64').toString('utf8');
      this.head = this.putCommit(this.putTree(new Map([['README.md', this.putBlob(content)]])), null, body.message);
      return json(201, {});
    }
    if (method === 'GET' && path === '/git/ref/heads/main')
      return this.head ? json(200, { object: { sha: this.head } }) : json(409, { message: 'Git Repository is empty.' });
    let m;
    if (method === 'GET' && (m = path.match(/^\/git\/commits\/(\w+)$/))) return json(200, { tree: { sha: this.commits.get(m[1])!.tree } });
    if (method === 'GET' && (m = path.match(/^\/git\/trees\/(\w+)$/))) {
      const t = this.trees.get(m[1])!;
      return json(200, { truncated: false, tree: [...t].map(([p, sha]) => ({ path: p, type: 'blob', sha })) });
    }
    if (method === 'GET' && (m = path.match(/^\/git\/blobs\/(\w+)$/)))
      return json(200, { content: Buffer.from(this.blobs.get(m[1])!, 'utf8').toString('base64') });
    if (method === 'POST' && path === '/git/trees') {
      const t = new Map(this.trees.get(body.base_tree)!);
      for (const e of body.tree) t.set(e.path, this.putBlob(e.content));
      return json(201, { sha: this.putTree(t) });
    }
    if (method === 'POST' && path === '/git/commits')
      return json(201, { sha: this.putCommit(body.tree, body.parents[0], body.message) });
    if (method === 'PATCH' && path === '/git/refs/heads/main') {
      if (this.beforePatch) {
        const hook = this.beforePatch;
        this.beforePatch = null;
        await hook();
      }
      if (this.commits.get(body.sha)!.parent !== this.head) return json(422, { message: 'Update is not a fast forward' });
      this.head = body.sha;
      return json(200, {});
    }
    return json(500, { message: `unhandled ${method} ${path}` });
  };
}

// ---------- simulated devices ----------

type Device = {
  store: typeof import('./store');
  sync: typeof import('./sync');
};

async function newDevice(autopost = false): Promise<Device> {
  vi.resetModules();
  // Each simulated device gets its own private storage.
  const m = new Map<string, unknown>();
  vi.doMock('./idb', () => ({
    idbGet: async (k: string) => structuredClone(m.get(k)),
    idbSet: async (k: string, v: unknown) => void m.set(k, structuredClone(v)),
    idbDelete: async (k: string) => void m.delete(k),
  }));
  const store = await import('./store');
  const sync = await import('./sync');
  await store.initStore();
  await sync.initSync();
  if (autopost) (await import('./autopost')).startAutopost();
  return { store, sync };
}

const txn = (over: Partial<TransactionInput> = {}): TransactionInput => ({
  name: 'Coffee',
  amount: 15000,
  type: 'debit',
  categoryId: 'exp-food',
  date: '2026-12-10',
  paymentMethod: 'upi',
  necessity: 'want',
  notes: '',
  tags: [],
  ...over,
});

const names = async (d: Device, month?: string) =>
  (await d.store.api.transactions({ month })).map((t) => t.name).sort();

let gh: FakeGitHub;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'], now: new Date('2026-12-13T09:00:00Z') });
  gh = new FakeGitHub();
  vi.stubGlobal('fetch', gh.fetch);
  vi.stubGlobal('navigator', { onLine: true, userAgent: 'test-phone iPhone' });
  vi.stubGlobal('window', { addEventListener() {} });
  vi.stubGlobal('document', { addEventListener() {}, visibilityState: 'visible' });
});

describe('GitHub sync', () => {
  it('initialises an empty repo and uploads existing local data', async () => {
    const a = await newDevice();
    await a.store.api.createTransaction(txn({ name: 'Rent', amount: 2200000, categoryId: 'exp-rent', date: '2026-12-02' }));
    await a.store.api.createTransaction(txn({ name: 'Groceries', date: '2026-11-28', categoryId: 'exp-groceries' }));
    await a.sync.connect('me/ledger-data', 'tok');

    const files = gh.files();
    expect(Object.keys(files).sort()).toEqual([
      'README.md',
      'categories.json',
      'settings.json',
      'transactions/2026-11.json',
      'transactions/2026-12.json',
    ]);
    const dec = JSON.parse(files['transactions/2026-12.json']);
    expect(dec.transactions).toHaveLength(1);
    expect(dec.transactions[0]).toMatchObject({ name: 'Rent', amount: 2200000, type: 'debit' });
    // one transaction per line, for readable diffs
    expect(files['transactions/2026-12.json'].split('\n').filter((l) => l.includes('"Rent"'))).toHaveLength(1);
    expect(gh.commitCount()).toBe(2); // README + one data commit
    expect(a.sync.getSyncStatus()).toMatchObject({ state: 'idle', pending: false });
  });

  it('refuses a public repository', async () => {
    gh.isPrivate = false;
    const a = await newDevice();
    await expect(a.sync.connect('me/ledger-data', 'tok')).rejects.toThrow(/public/);
  });

  it('a second device pulls everything without writing anything back', async () => {
    const a = await newDevice();
    await a.store.api.createTransaction(txn({ name: 'Rent' }));
    await a.sync.connect('me/ledger-data', 'tok');
    const commits = gh.commitCount();

    const b = await newDevice();
    await b.sync.connect('me/ledger-data', 'tok');
    expect(await names(b)).toEqual(['Rent']);
    expect(gh.commitCount()).toBe(commits);
  });

  it('a sync with nothing new costs a single request', async () => {
    const a = await newDevice();
    await a.sync.connect('me/ledger-data', 'tok');
    const before = gh.requests;
    await a.sync.syncNow();
    expect(gh.requests - before).toBe(1);
  });

  it('edits and deletes on different devices converge', async () => {
    const a = await newDevice();
    const coffee = await a.store.api.createTransaction(txn({ name: 'Coffee' }));
    const lunch = await a.store.api.createTransaction(txn({ name: 'Lunch' }));
    await a.sync.connect('me/ledger-data', 'tok');
    const b = await newDevice();
    await b.sync.connect('me/ledger-data', 'tok');

    vi.setSystemTime(Date.now() + 1000);
    await b.store.api.updateTransaction(coffee.id, txn({ name: 'Coffee (large)' }));
    await a.store.api.deleteTransaction(lunch.id);
    await b.sync.syncNow();
    await a.sync.syncNow();
    await b.sync.syncNow();

    expect(await names(a)).toEqual(['Coffee (large)']);
    expect(await names(b)).toEqual(['Coffee (large)']);
  });

  it('when both devices edit the same transaction, the later edit wins everywhere', async () => {
    const a = await newDevice();
    const t = await a.store.api.createTransaction(txn({ name: 'Taxi' }));
    await a.sync.connect('me/ledger-data', 'tok');
    const b = await newDevice();
    await b.sync.connect('me/ledger-data', 'tok');

    vi.setSystemTime(new Date('2030-01-01T10:00:00Z'));
    await a.store.api.updateTransaction(t.id, txn({ name: 'Taxi', amount: 30000 }));
    vi.setSystemTime(new Date('2030-01-01T10:05:00Z'));
    await b.store.api.updateTransaction(t.id, txn({ name: 'Taxi', amount: 45000 }));
    await a.sync.syncNow();
    await b.sync.syncNow();
    await a.sync.syncNow();

    for (const d of [a, b]) expect((await d.store.api.transactions({}))[0].amount).toBe(45000);
  });

  it('retries cleanly when another device pushes mid-sync (no lost writes)', async () => {
    const a = await newDevice();
    await a.sync.connect('me/ledger-data', 'tok');
    const b = await newDevice();
    await b.sync.connect('me/ledger-data', 'tok');

    await a.store.api.createTransaction(txn({ name: 'From A' }));
    await b.store.api.createTransaction(txn({ name: 'From B' }));
    // B is about to move the branch, but A gets there first.
    gh.beforePatch = () => a.sync.syncNow();
    await b.sync.syncNow();
    await a.sync.syncNow();

    expect(await names(a)).toEqual(['From A', 'From B']);
    expect(await names(b)).toEqual(['From A', 'From B']);
    const dec = JSON.parse(gh.files()['transactions/2026-12.json']);
    expect(dec.transactions.map((t: { name: string }) => t.name).sort()).toEqual(['From A', 'From B']);
  });

  it('moving a transaction to another month moves it between files', async () => {
    const a = await newDevice();
    const t = await a.store.api.createTransaction(txn({ name: 'Insurance', date: '2026-11-30' }));
    await a.sync.connect('me/ledger-data', 'tok');
    const b = await newDevice();
    await b.sync.connect('me/ledger-data', 'tok');

    vi.setSystemTime(Date.now() + 1000);
    await a.store.api.updateTransaction(t.id, txn({ name: 'Insurance', date: '2026-12-01' }));
    await a.sync.syncNow();
    await b.sync.syncNow();

    expect(await names(b, '2026-11')).toEqual([]);
    expect(await names(b, '2026-12')).toEqual(['Insurance']);
    expect(JSON.parse(gh.files()['transactions/2026-11.json']).transactions).toHaveLength(0);
  });

  it('undoing a delete brings the same record back on other devices', async () => {
    const a = await newDevice();
    const t = await a.store.api.createTransaction(txn({ name: 'Gym' }));
    await a.sync.connect('me/ledger-data', 'tok');
    const b = await newDevice();
    await b.sync.connect('me/ledger-data', 'tok');

    vi.setSystemTime(Date.now() + 1000);
    await a.store.api.deleteTransaction(t.id);
    await a.sync.syncNow();
    await b.sync.syncNow();
    expect(await names(b)).toEqual([]);

    vi.setSystemTime(Date.now() + 2000);
    await a.store.api.restoreTransaction(t);
    await a.sync.syncNow();
    await b.sync.syncNow();
    expect((await b.store.api.transactions({}))[0].id).toBe(t.id);
  });

  it('categories and budgets sync, and a deleted category reassigns its transactions', async () => {
    const a = await newDevice();
    const cat = await a.store.api.createCategory({ name: 'Pets', kind: 'expense', monthlyBudget: 300000 });
    await a.store.api.createTransaction(txn({ name: 'Vet', categoryId: cat.id }));
    await a.sync.connect('me/ledger-data', 'tok');
    const b = await newDevice();
    await b.sync.connect('me/ledger-data', 'tok');
    expect((await b.store.api.categories()).find((c) => c.name === 'Pets')?.monthlyBudget).toBe(300000);

    vi.setSystemTime(Date.now() + 1000);
    await b.store.api.deleteCategory(cat.id, 'exp-other');
    await b.sync.syncNow();
    await a.sync.syncNow();
    expect((await a.store.api.categories()).some((c) => c.name === 'Pets')).toBe(false);
    expect((await a.store.api.transactions({}))[0].categoryId).toBe('exp-other');
  });

  it('picks up hand edits made on github.com, and leaves a broken file untouched', async () => {
    const a = await newDevice();
    await a.store.api.createTransaction(txn({ name: 'Snacks' }));
    await a.sync.connect('me/ledger-data', 'tok');

    const file = gh.files()['transactions/2026-12.json'].replace('"Snacks"', '"Snacks & chai"').replace(
      /"updatedAt":"[^"]+"/,
      '"updatedAt":"2099-01-01T00:00:00.000Z"',
    );
    gh.editFile('transactions/2026-12.json', file);
    await a.sync.syncNow();
    expect(await names(a)).toEqual(['Snacks & chai']);

    gh.editFile('categories.json', '{ this is not json');
    await a.store.api.createCategory({ name: 'Pets', kind: 'expense', monthlyBudget: null });
    await a.sync.syncNow();
    expect(gh.files()['categories.json']).toBe('{ this is not json');
    expect(a.sync.getSyncStatus().skippedFiles).toEqual(['categories.json']);
  });

  it('works offline and catches up when back online', async () => {
    const a = await newDevice();
    await a.sync.connect('me/ledger-data', 'tok');
    vi.stubGlobal('navigator', { onLine: false, userAgent: 'test-phone iPhone' });
    await a.store.api.createTransaction(txn({ name: 'Metro' }));
    await a.sync.syncNow();
    expect(a.sync.getSyncStatus()).toMatchObject({ state: 'offline', pending: true });

    vi.stubGlobal('navigator', { onLine: true, userAgent: 'test-phone iPhone' });
    await a.sync.syncNow();
    expect(a.sync.getSyncStatus()).toMatchObject({ state: 'idle', pending: false });
    expect(gh.files()['transactions/2026-12.json']).toContain('Metro');
  });
});

// ---------- recurring transactions ----------

const rule = (over: Partial<RecurringInput> = {}): RecurringInput => ({
  name: 'Rent',
  amount: 2200000,
  type: 'debit',
  categoryId: 'exp-rent',
  paymentMethod: 'net_banking',
  necessity: 'need',
  notes: '',
  tags: [],
  frequency: 'monthly',
  startDate: '2027-01-02',
  endDate: null,
  paused: false,
  ...over,
});

const at = (date: string) => vi.setSystemTime(new Date(`${date}T09:00:00`));
const dates = async (d: Device) => (await d.store.api.transactions({})).map((t) => t.date).sort();
const nextOf = async (d: Device) => (await d.store.api.recurring())[0].nextDate;

/** Two devices that both know the same rule and add entries automatically. */
async function pairWithRule(over: Partial<RecurringInput> = {}) {
  const [a, b] = [await newDevice(true), await newDevice(true)];
  const { rule: r } = await a.store.api.createRecurring(rule(over));
  await a.sync.connect('me/ledger-data', 'tok');
  await b.sync.connect('me/ledger-data', 'tok');
  return { a, b, r };
}

describe('recurring transactions', () => {
  beforeEach(() => at('2026-12-22'));

  it('adds each due entry once, dated on its due day, however late the app is opened', async () => {
    const a = await newDevice();
    await a.store.api.createRecurring(rule());
    expect(await a.store.postDue()).toEqual([]);
    at('2027-03-10');
    expect(await a.store.postDue()).toHaveLength(3);
    expect(await a.store.postDue()).toHaveLength(0);
    expect(await dates(a)).toEqual(['2027-01-02', '2027-02-02', '2027-03-02']);
    expect(await nextOf(a)).toBe('2027-04-02');
  });

  it('uses the last day of short months without drifting', async () => {
    const a = await newDevice();
    await a.store.api.createRecurring(rule({ startDate: '2026-12-31' }));
    at('2027-04-30');
    await a.store.postDue();
    expect(await dates(a)).toEqual(['2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
  });

  it('handles weekly, quarterly and yearly (including 29 Feb)', async () => {
    const { occurrences } = await import('./recurrence');
    const occ = (startDate: string, frequency: RecurringInput['frequency'], to: string) =>
      occurrences({ startDate, frequency, endDate: null }, startDate, to);
    expect(occ('2026-12-28', 'weekly', '2027-01-12')).toEqual(['2026-12-28', '2027-01-04', '2027-01-11']);
    expect(occ('2026-11-30', 'quarterly', '2027-06-01')).toEqual(['2026-11-30', '2027-02-28', '2027-05-30']);
    expect(occ('2024-02-29', 'yearly', '2028-12-31')).toEqual(['2024-02-29', '2025-02-28', '2026-02-28', '2027-02-28', '2028-02-29']);
  });

  it('a past first date adds nothing old unless asked to', async () => {
    const a = await newDevice();
    expect((await a.store.api.createRecurring(rule({ startDate: '2026-10-02' }))).posted).toHaveLength(0);
    expect(await nextOf(a)).toBe('2027-01-02');
    const back = await a.store.api.createRecurring(rule({ name: 'SIP', startDate: '2026-10-02' }), true);
    expect(back.posted.map((t) => t.date)).toEqual(['2026-10-02', '2026-11-02', '2026-12-02']);
  });

  it('"Repeat" on a new transaction counts it as the first occurrence', async () => {
    const a = await newDevice();
    await a.store.api.createRepeating(txn({ name: 'Netflix', date: '2026-12-22' }), 'monthly');
    await a.store.postDue();
    expect(await dates(a)).toEqual(['2026-12-22']);
    expect(await nextOf(a)).toBe('2027-01-22');
  });

  it('two devices adding the same entry independently end up with one', async () => {
    const { a, b } = await pairWithRule();
    at('2027-01-05');
    await a.store.postDue();
    await b.store.postDue();
    await a.sync.syncNow();
    await b.sync.syncNow();
    await a.sync.syncNow();
    for (const d of [a, b]) expect(await dates(d)).toEqual(['2027-01-02']);
    expect(JSON.parse(gh.files()['transactions/2027-01.json']).transactions).toHaveLength(1);
  });

  it('syncing adds what is due and uploads it in the same go', async () => {
    const { a } = await pairWithRule();
    at('2027-01-05');
    await a.sync.syncNow();
    expect(gh.files()['transactions/2027-01.json']).toContain('Rent');
    expect(a.sync.getSyncStatus()).toMatchObject({ state: 'idle', pending: false });
  });

  it('an edited or deleted entry is not undone by a device that adds it later', async () => {
    const { a, b, r } = await pairWithRule();
    at('2027-01-02');
    const [jan] = await a.store.postDue();
    await a.store.api.updateTransaction(jan.id, { ...jan, amount: 2300000 });
    at('2027-01-20');
    await b.store.postDue(); // offline until now
    await a.sync.syncNow();
    await b.sync.syncNow();
    for (const d of [a, b]) expect((await d.store.api.transactions({}))[0].amount).toBe(2300000);

    await a.store.api.deleteTransaction(jan.id);
    await a.sync.syncNow();
    await b.sync.syncNow();
    // Long after ordinary deletion markers are cleaned up, it still must not come back.
    at('2027-09-01');
    await a.sync.syncNow();
    await a.store.api.deleteRecurring(r.id);
    await a.sync.syncNow();
    expect(await dates(a)).not.toContain('2027-01-02');
  });

  it('changing the day mid-month does not charge the same month twice', async () => {
    const a = await newDevice();
    const { rule: r } = await a.store.api.createRecurring(rule());
    at('2027-01-03');
    await a.store.postDue();
    await a.store.api.updateRecurring(r.id, rule({ startDate: '2027-01-10', amount: 2400000 }));
    at('2027-02-11');
    await a.store.postDue();
    expect(await dates(a)).toEqual(['2027-01-02', '2027-02-10']);
    expect((await a.store.api.transactions({})).map((t) => t.amount)).toEqual([2400000, 2200000]);
  });

  it('pausing skips those months for good, and an end date stops it', async () => {
    const a = await newDevice();
    const { rule: r } = await a.store.api.createRecurring(rule());
    await a.store.api.updateRecurring(r.id, rule({ paused: true }));
    at('2027-03-15');
    expect(await a.store.postDue()).toHaveLength(0);
    expect(await nextOf(a)).toBeNull();
    await a.store.api.updateRecurring(r.id, rule({ endDate: '2027-04-30' }));
    at('2027-08-01');
    await a.store.postDue();
    expect(await dates(a)).toEqual(['2027-04-02']);
    // Removing the end date later doesn't fill the gap.
    await a.store.api.updateRecurring(r.id, rule());
    expect(await dates(a)).toEqual(['2027-04-02']);
  });

  it('rule edits and deletes sync, and deleting a category moves its rules', async () => {
    const { a, b, r } = await pairWithRule();
    at('2026-12-23');
    await b.store.api.deleteCategory('exp-rent', 'exp-other');
    await b.sync.syncNow();
    await a.sync.syncNow();
    expect((await a.store.api.recurring())[0].categoryId).toBe('exp-other');
    at('2026-12-24');
    await a.store.api.deleteRecurring(r.id);
    await a.sync.syncNow();
    at('2027-01-05');
    await b.sync.syncNow(); // must see the deletion before adding January
    expect(await b.store.api.recurring()).toEqual([]);
    expect(await dates(b)).toEqual([]);
  });

  it('opens data saved before recurring existed, and adds no file until one is needed', async () => {
    const a = await newDevice();
    await a.sync.connect('me/ledger-data', 'tok');
    expect(gh.files()['recurring.json']).toBeUndefined();
    expect(await a.store.api.recurring()).toEqual([]);
  });
});

// ---------- shared transactions ----------

const equal = (...names: string[]): Split => ({ mode: 'equal', people: names.map((name) => ({ name, amount: 0 })) });
const custom = (...amounts: number[]): Split => ({ mode: 'custom', people: amounts.map((amount, i) => ({ name: `P${i}`, amount })) });

describe('shared transactions', () => {
  beforeEach(() => at('2026-12-22'));

  it('rent split with 3 others counts a quarter everywhere, and keeps the full amount', async () => {
    const a = await newDevice();
    const t = await a.store.api.createTransaction(
      txn({ name: 'Rent', amount: 2200000, categoryId: 'exp-rent', split: equal('Asha', 'Ravi', '') }),
    );
    expect(t.amount).toBe(2200000);
    expect(t.split!.people.map((p) => p.amount)).toEqual([550000, 550000, 550000]);
    const s = await a.store.api.summary('2026-12');
    expect(s).toMatchObject({ totalDebit: 550000, othersDebit: 1650000, left: -550000 });
    expect(s.byCategory[0].amount).toBe(550000);
    expect(s.daily[9].debit).toBe(550000);
    expect(s.necessity.want).toBe(550000);
    expect(s.byPaymentMethod).toEqual([{ method: 'upi', amount: 550000 }]);
    expect((await a.store.api.summary('2027-01')).previousMonthDebit).toBe(550000);
    expect((await a.store.api.transactions({ q: 'asha' })).length).toBe(1);
    expect(await a.store.api.people()).toEqual(['Asha', 'Ravi']);
    const csv = a.store.api.exportCsv().split('\n')[1];
    expect(csv).toContain('22000.00');
    expect(csv).toContain('5500.00,Asha: 5500.00; Ravi: 5500.00; Person 3: 5500.00');
  });

  it('uneven equal splits still add up to the last paisa', async () => {
    const { myShare } = await import('./split');
    const a = await newDevice();
    for (const [amount, others] of [[10000, 2], [10001, 6], [99999, 3], [7, 6]]) {
      const t = await a.store.api.createTransaction(txn({ amount, split: equal(...Array(others).fill('')) }));
      const parts = t.split!.people.map((p) => p.amount);
      expect(new Set(parts).size).toBe(1);
      expect(myShare(t) + parts.reduce((x, y) => x + y, 0)).toBe(amount);
      expect(myShare(t)).toBeGreaterThanOrEqual(parts[0]);
    }
  });

  it('custom splits: any amounts up to the total, including all of it', async () => {
    const a = await newDevice();
    const make = (split: Split) => a.store.api.createTransaction(txn({ amount: 100000, split }));
    await make(custom(20000, 50000));
    expect((await a.store.api.summary('2026-12')).totalDebit).toBe(30000);
    await make(custom(100000)); // paid entirely for someone else
    expect(await a.store.api.summary('2026-12')).toMatchObject({ totalDebit: 30000, othersDebit: 170000 });
    await expect(make(custom(60000, 50000))).rejects.toThrow(/more than the total/);
    await expect(make(custom(20000, 0))).rejects.toThrow(/amount for each person/);
    await expect(a.store.api.createTransaction(txn({ amount: 2, split: equal('', '') }))).rejects.toThrow(/too small/);
  });

  it('changing the amount re-splits an equal share, and un-sharing removes it on every device', async () => {
    const a = await newDevice();
    const t = await a.store.api.createTransaction(txn({ amount: 40000, split: equal('Asha') }));
    await a.sync.connect('me/ledger-data', 'tok');
    const b = await newDevice();
    await b.sync.connect('me/ledger-data', 'tok');
    const onB = async () => (await b.store.api.transactions({}))[0];
    expect((await onB()).split).toEqual({ mode: 'equal', people: [{ name: 'Asha', amount: 20000 }] });

    at('2026-12-23');
    await a.store.api.updateTransaction(t.id, { ...t, amount: 60000 });
    await a.sync.syncNow();
    await b.sync.syncNow();
    expect((await onB()).split!.people[0].amount).toBe(30000);

    at('2026-12-24');
    await a.store.api.updateTransaction(t.id, txn({ amount: 60000 }));
    await a.sync.syncNow();
    await b.sync.syncNow();
    expect('split' in (await onB())).toBe(false);
    expect((await b.store.api.summary('2026-12')).totalDebit).toBe(60000);
  });

  it('unshared data is written exactly as before, so nothing is rewritten on update', async () => {
    const a = await newDevice();
    await a.store.api.createTransaction(txn());
    await a.sync.connect('me/ledger-data', 'tok');
    expect(gh.files()['transactions/2026-12.json']).not.toContain('split');
  });

  it('a device on the previous version stripping splits does not lose them', async () => {
    const a = await newDevice();
    await a.store.api.createTransaction(txn({ amount: 40000, split: equal('Asha') }));
    await a.sync.connect('me/ledger-data', 'tok');
    const path = 'transactions/2026-12.json';
    const stripped = gh.files()[path].replace(/,"split":\{.*?\]\}/, '');
    expect(stripped).not.toContain('Asha');
    gh.editFile(path, stripped);
    await a.sync.syncNow();
    expect((await a.store.api.summary('2026-12')).totalDebit).toBe(20000);
    expect(gh.files()[path]).toContain('Asha');
  });

  it('ignores a nonsense split from a hand edit', async () => {
    const { parseSplit } = await import('./split');
    for (const bad of [null, 'x', { mode: 'equal' }, { mode: 'custom', people: [{ name: 'A', amount: -5 }] }, { mode: 'custom', people: [{ amount: 900 }] }, { mode: 'custom', people: [null] }])
      expect(parseSplit(bad, 100)).toBeUndefined();
  });

  it('recurring items carry their split into every entry', async () => {
    const a = await newDevice();
    const { rule: r } = await a.store.api.createRecurring(rule({ split: equal('Asha', 'Ravi', 'Meera') }));
    at('2027-01-05');
    await a.store.postDue();
    await a.store.api.updateRecurring(r.id, rule({ split: custom(700000) }));
    at('2027-02-05');
    await a.store.postDue();
    expect((await a.store.api.summary('2027-01')).totalDebit).toBe(550000);
    expect((await a.store.api.summary('2027-02')).totalDebit).toBe(1500000);
    await a.store.api.createRepeating(txn({ amount: 1000, split: equal('Asha') }), 'monthly');
    expect((await a.store.api.recurring()).every((x) => x.split)).toBe(true);
    await a.sync.connect('me/ledger-data', 'tok');
    const b = await newDevice();
    await b.sync.connect('me/ledger-data', 'tok');
    expect((await b.store.api.recurring()).every((x) => x.split)).toBe(true);
  });
});

// ---------- working amount ----------

describe('working amount', () => {
  beforeEach(() => at('2026-12-22'));
  const salary = (amount: number, date: string) =>
    txn({ name: 'Salary', type: 'credit', categoryId: 'inc-salary', necessity: null, amount, date });

  it("a month runs on the previous month's income, not its own", async () => {
    const a = await newDevice();
    const add = a.store.api.createTransaction;
    await add(salary(8000000, '2026-11-30'));
    await add(salary(50000, '2026-11-01')); // all of November's income counts, whatever the day
    await add(salary(9000000, '2026-12-31'));
    await add(txn({ amount: 3000000, date: '2026-12-05' }));
    await add(txn({ amount: 100000, date: '2026-11-20' }));
    expect(await a.store.api.summary('2026-12')).toMatchObject({ workingAmount: 8050000, left: 5050000, totalCredit: 9000000 });
    // Nothing is carried over: January starts from December's income alone.
    expect(await a.store.api.summary('2027-01')).toMatchObject({ workingAmount: 9000000, left: 9000000 });
    expect(await a.store.api.summary('2026-11')).toMatchObject({ workingAmount: 0, left: -100000 });
  });

  it('counts recurring spending still due this month, at your share, and only in the current month', async () => {
    const a = await newDevice();
    await a.store.api.createRecurring(rule({ startDate: '2026-12-28', amount: 400000, split: equal('Asha') }));
    await a.store.api.createRecurring(rule({ name: 'Maid', startDate: '2026-12-23', amount: 1000, frequency: 'weekly' })); // 23rd, 30th
    await a.store.api.createRecurring(rule({ name: 'Old', startDate: '2026-12-29', paused: true }));
    await a.store.api.createRecurring(rule({ name: 'Pay', type: 'credit', categoryId: 'inc-salary', startDate: '2026-12-31' }));
    expect((await a.store.api.summary('2026-12')).stillDue).toBe(202000);
    expect((await a.store.api.summary('2027-01')).stillDue).toBe(0);
    at('2026-12-28');
    await a.store.postDue();
    expect((await a.store.api.summary('2026-12')).stillDue).toBe(1000);
  });
});

// ---------- net worth ----------

describe('net worth', () => {
  beforeEach(() => at('2026-12-22'));
  const totals = async (d: Device) => (await d.store.api.netWorth()).history.map((p) => [p.month, p.total]);

  it('adds what you own, subtracts what you owe, and carries balances forward month to month', async () => {
    const a = await newDevice();
    const { saveAccount, recordBalances, netWorth } = a.store.api;
    expect((await netWorth()).history).toEqual([]);
    const bank = await saveAccount(null, { name: 'Bank', kind: 'bank' }, { date: '2026-09-30', amount: 100000 });
    const loan = await saveAccount(null, { name: 'Loan', kind: 'loan' }, { date: '2026-10-31', amount: 250000 });
    await recordBalances('2026-12-01', [{ accountId: bank.id, amount: 180000 }, { accountId: loan.id, amount: 0 }]);
    expect(await totals(a)).toEqual([['2026-09', 100000], ['2026-10', -150000], ['2026-11', -150000], ['2026-12', 180000]]);
    expect(await netWorth()).toMatchObject({ lastUpdated: '2026-12-01' });
    // Logging transactions doesn't move it.
    await a.store.api.createTransaction(txn());
    expect((await totals(a)).at(-1)).toEqual(['2026-12', 180000]);
  });

  it('a second balance on the same day corrects the first; removing and deleting work, with undo', async () => {
    const a = await newDevice();
    const { saveAccount, recordBalances, netWorth, deleteAccount, restoreAccount } = a.store.api;
    const bank = await saveAccount(null, { name: 'Bank', kind: 'bank' }, { date: '2026-11-30', amount: 100 });
    await recordBalances('2026-12-22', [{ accountId: bank.id, amount: 500 }]);
    await recordBalances('2026-12-22', [{ accountId: bank.id, amount: 300 }]);
    expect((await netWorth()).accounts[0].history.map((h) => h.amount)).toEqual([300, 100]);
    await saveAccount(bank.id, { name: 'Savings', kind: 'bank' }, null, ['2026-12-22']);
    expect(await totals(a)).toEqual([['2026-11', 100], ['2026-12', 100]]);
    const [item] = (await netWorth()).accounts;
    await deleteAccount(bank.id);
    expect(await netWorth()).toEqual({ accounts: [], history: [], lastUpdated: null });
    await restoreAccount(item);
    expect((await netWorth()).accounts[0]).toMatchObject({ name: 'Savings', history: [{ amount: 100 }] });
    expect('history' in a.store.getData().accounts.get(bank.id)!).toBe(false);
  });

  it('rejects bad input without changing anything', async () => {
    const a = await newDevice();
    const { saveAccount, netWorth } = a.store.api;
    const bank = { name: 'Bank', kind: 'bank' } as const;
    await expect(saveAccount(null, bank, { date: '2026-12-23', amount: 1 })).rejects.toThrow(/future/);
    await expect(saveAccount(null, bank, { date: '2026-12-01', amount: -1 })).rejects.toThrow(/balance/);
    expect((await netWorth()).accounts).toEqual([]);
    await saveAccount(null, bank, { date: '2026-12-01', amount: 1 });
    await expect(saveAccount(null, { name: 'bank ', kind: 'gold' }, { date: '2026-12-01', amount: 1 })).rejects.toThrow(/already/);
  });

  it('two devices updating different accounts, or different days, keep everything', async () => {
    const a = await newDevice();
    const bank = await a.store.api.saveAccount(null, { name: 'Bank', kind: 'bank' }, { date: '2026-11-30', amount: 100 });
    const mf = await a.store.api.saveAccount(null, { name: 'Funds', kind: 'investment' }, { date: '2026-11-30', amount: 1000 });
    await a.sync.connect('me/ledger-data', 'tok');
    const b = await newDevice();
    await b.sync.connect('me/ledger-data', 'tok');
    await a.store.api.recordBalances('2026-12-20', [{ accountId: bank.id, amount: 200 }]);
    await b.store.api.recordBalances('2026-12-21', [{ accountId: mf.id, amount: 3000 }]);
    await b.store.api.recordBalances('2026-12-19', [{ accountId: bank.id, amount: 150 }]);
    await a.sync.syncNow();
    await b.sync.syncNow();
    await a.sync.syncNow();
    for (const d of [a, b]) expect(await totals(d)).toEqual([['2026-11', 1100], ['2026-12', 3200]]);
    at('2026-12-23');
    await b.store.api.deleteAccount(mf.id);
    await b.sync.syncNow();
    await a.sync.syncNow();
    expect((await totals(a)).at(-1)).toEqual(['2026-12', 200]);
  });

  it('creates no files until needed, and an updated app finds files its old version ignored', async () => {
    const a = await newDevice();
    await a.store.api.createTransaction(txn());
    await a.sync.connect('me/ledger-data', 'tok');
    expect(Object.keys(gh.files()).filter((f) => /accounts|balances/.test(f))).toEqual([]);

    // Another device adds net worth; this one, on the old version, sees the commit but skips the files.
    const b = await newDevice();
    await b.sync.connect('me/ledger-data', 'tok');
    await b.store.api.saveAccount(null, { name: 'Bank', kind: 'bank' }, { date: '2026-12-01', amount: 700 });
    await b.sync.syncNow();

    const m = new Map<string, unknown>();
    const files = Object.fromEntries(Object.entries(gh.files()).filter(([f]) => !/accounts|balances|README/.test(f)).map(([f, content]) => [f, { sha: gh.putBlob(content), content }]));
    m.set('sync-config', { owner: 'me', repo: 'ledger-data', token: 'tok', branch: 'main' });
    m.set('sync-cache', { headSha: gh.head, files }); // no version, as the old app saved it
    m.set('sync-state', { lastSyncAt: null, pending: false });
    m.set('data', { version: 1, transactions: [], categories: [], settings: { currency: 'INR', updatedAt: '1970-01-01T00:00:00.000Z' } });
    vi.resetModules();
    vi.doMock('./idb', () => ({ idbGet: async (k: string) => structuredClone(m.get(k)), idbSet: async (k: string, v: unknown) => void m.set(k, structuredClone(v)), idbDelete: async (k: string) => void m.delete(k) }));
    const store = await import('./store');
    const sync = await import('./sync');
    await store.initStore();
    await sync.initSync();
    await sync.syncNow();
    expect((await store.api.netWorth()).accounts.map((x) => x.name)).toEqual(['Bank']);
  });

  it('chart ticks always cover the data, including flat, tiny and negative ranges', async () => {
    const { niceTicks } = await import('../components/NetWorthChart');
    for (const [lo, hi] of [[0, 0], [500, 500], [-300, -300], [-15000000, 42000000], [99900000, 100100000], [0, 1]]) {
      const t = niceTicks(lo, hi);
      expect(t[0]).toBeLessThanOrEqual(lo);
      expect(t.at(-1)!).toBeGreaterThanOrEqual(hi);
      expect(t.length).toBeGreaterThan(1);
      expect(t.length).toBeLessThan(7);
    }
  });
});

// ---------- saving vs spending, target, pace ----------

const income = (amount: number, date = '2026-11-30') =>
  txn({ name: 'Salary', type: 'credit', categoryId: 'inc-salary', necessity: null, amount, date });
const sip = (amount: number, date = '2026-12-05') => txn({ name: 'SIP', categoryId: 'exp-investments', amount, date });

describe('investing and the savings target', () => {
  beforeEach(() => at('2026-12-22'));

  it('investing is not spending anywhere, but does reduce what is left', async () => {
    const a = await newDevice();
    const { createTransaction: add, summary, setCategorySaving } = a.store.api;
    await add(income(8000000));
    await add(sip(1000000));
    await add(txn({ amount: 500000 }));
    const s = await summary('2026-12');
    expect(s).toMatchObject({ totalDebit: 500000, invested: 1000000, setAside: 1000000, left: 6500000 });
    expect(s.byCategory.map((c) => c.categoryId)).toEqual(['exp-food']);
    expect(s.daily.reduce((x, d) => x + d.debit, 0)).toBe(500000);
    expect(s.necessity.want + s.necessity.need + s.necessity.unmarked).toBe(500000);
    expect((await summary('2027-01')).previousMonthDebit).toBe(500000);
    await setCategorySaving('exp-investments', false);
    expect(await summary('2026-12')).toMatchObject({ totalDebit: 1500000, invested: 0, left: 6500000 });
    await setCategorySaving('exp-food', true);
    expect(await summary('2026-12')).toMatchObject({ totalDebit: 1000000, invested: 500000 });
    await expect(setCategorySaving('inc-salary', true)).rejects.toThrow();
  });

  it('a target reserves money, investments count towards it, and past months are not rewritten', async () => {
    const a = await newDevice();
    const { createTransaction: add, summary, setSavingsTarget, updateSettings, settings } = a.store.api;
    await add(income(8000000));
    await add(income(8000000, '2026-10-31'));
    await add(sip(500000));
    await setSavingsTarget(2000000);
    expect(await summary('2026-12')).toMatchObject({ setAside: 2000000, left: 6000000 });
    await add(sip(2500000));
    expect(await summary('2026-12')).toMatchObject({ setAside: 3000000, left: 5000000 });
    expect(await summary('2026-11')).toMatchObject({ setAside: 0, left: 8000000 });
    await updateSettings({ currency: 'USD' });
    expect(await settings()).toEqual({ currency: 'USD', savingsTarget: 2000000 });
    await setSavingsTarget(null);
    expect((await summary('2026-12')).left).toBe(5000000);
    await expect(setSavingsTarget(0)).rejects.toThrow();
  });

  it('a recurring investment still to come fills the target instead of being counted twice', async () => {
    const a = await newDevice();
    await a.store.api.createTransaction(income(8000000));
    await a.store.api.setSavingsTarget(2000000);
    await a.store.api.createRecurring(rule({ name: 'SIP', categoryId: 'exp-investments', amount: 1500000, startDate: '2026-12-28' }));
    expect(await a.store.api.summary('2026-12')).toMatchObject({ stillDue: 0, free: 6000000 });
    await a.store.api.createRecurring(rule({ name: 'SIP2', categoryId: 'exp-investments', amount: 1000000, startDate: '2026-12-29' }));
    await a.store.api.createRecurring(rule({ name: 'Wifi', categoryId: 'exp-bills', amount: 100000, startDate: '2026-12-29' }));
    expect(await a.store.api.summary('2026-12')).toMatchObject({ stillDue: 100000, left: 6000000, free: 5400000 });
  });
});

describe('budget pace', () => {
  it('warns only when there is a real reason to', async () => {
    const { budgetPace } = await import('./budget');
    const p = (over: object, day: number | null = 10) =>
      budgetPace({ amount: 0, budget: 10000, fixed: 0, due: 0, variableCount: 5, ...over }, day, 30);
    expect(p({ amount: 3000 })).toMatchObject({ status: 'good', perDay: 333 });
    expect(p({ amount: 5000 })).toMatchObject({ reason: 'pace', overBy: 5000, perDay: 238 });
    expect(p({ amount: 5000, variableCount: 2 }).status).toBe('good'); // too few entries to project
    expect(p({ amount: 5000 }, 3).status).toBe('good'); // too early
    expect(p({ amount: 5000 }, null).status).toBe('good'); // a past month has no pace
    expect(p({ amount: 10001 })).toMatchObject({ status: 'critical', reason: 'over', overBy: 1 });
    expect(p({ amount: 10000, fixed: 10000, variableCount: 0 }).status).toBe('good'); // rent, paid in full
    expect(p({ amount: 1000, due: 9500 })).toMatchObject({ reason: 'due', overBy: 500, perDay: 0 });
    expect(p({ amount: 8000 }, 29)).toMatchObject({ reason: 'near', perDay: 1000 });
  });

  it('the summary separates recurring entries from the rest', async () => {
    at('2026-12-01');
    const a = await newDevice();
    await a.store.api.createRecurring(rule({ startDate: '2026-12-02', categoryId: 'exp-food', amount: 700 }));
    await a.store.api.createRecurring(rule({ name: 'B', startDate: '2026-12-28', categoryId: 'exp-food', amount: 50 }));
    at('2026-12-22');
    await a.store.postDue();
    await a.store.api.createTransaction(txn({ amount: 100 }));
    expect((await a.store.api.summary('2026-12')).byCategory[0]).toMatchObject({ amount: 800, fixed: 700, variableCount: 1, due: 50 });
  });
});

describe('one-tap repeats', () => {
  it('offers exact repeats only, and logs them dated today', async () => {
    at('2026-12-22');
    const a = await newDevice();
    const { createTransaction: add, frequent, repeatToday, createRecurring } = a.store.api;
    for (const d of ['2026-12-01', '2026-12-02', '2026-12-03']) {
      await add(txn({ name: 'Chai', amount: 2000, date: d, notes: 'with Ravi' }));
      await add(txn({ name: 'Lunch', amount: 10000 + Number(d.slice(-1)), date: d }));
      await add(txn({ name: 'Old', date: d.replace('2026-12', '2026-09') }));
      await add(txn({ name: 'Cab', date: d, split: equal('Asha') }));
      await add(sip(100, d));
    }
    await createRecurring(rule({ name: 'Paper', amount: 500, frequency: 'weekly', startDate: '2026-11-20' }), true);
    expect((await frequent()).map((t) => t.name).sort()).toEqual(['Chai', 'SIP']);
    const t = await repeatToday((await frequent()).find((x) => x.name === 'Chai')!);
    expect(t).toMatchObject({ name: 'Chai', amount: 2000, date: '2026-12-22', notes: '' });
    expect((await frequent())[0].name).toBe('Chai');
  });
});

// ---------- people ----------

describe('who owes whom', () => {
  beforeEach(() => at('2026-12-22'));
  const balances = async (d: Device) => Object.fromEntries((await d.store.api.peopleSummary()).people.map((p) => [p.name, p.balance]));

  it('adds up shares, and payments settle them without touching income or spending', async () => {
    const a = await newDevice();
    const { createTransaction: add, settle, deleteSettlement, peopleSummary, summary, updateTransaction } = a.store.api;
    const rent = await add(txn({ amount: 2200000, split: equal('Asha', 'Ravi', '') }));
    await add(txn({ amount: 10000, split: equal(' asha ') }));
    await add(txn({ name: 'Deposit back', type: 'credit', categoryId: 'inc-other', necessity: null, amount: 40000, split: equal('Ravi') }));
    await add(txn({ amount: 9000, date: '2026-12-30', split: equal('Asha') })); // hasn't happened yet
    expect(await balances(a)).toEqual({ Asha: 555000, Ravi: 530000 });
    expect((await peopleSummary()).unnamed).toBe(550000);

    const before = await summary('2026-12');
    const s = await settle({ person: 'ASHA', direction: 'in', amount: 555000, date: '2026-12-22' });
    await settle({ person: 'Ravi', direction: 'in', amount: 600000, date: '2026-12-22' });
    expect(await balances(a)).toEqual({ Ravi: -70000, Asha: 0 });
    await settle({ person: 'Ravi', direction: 'out', amount: 70000, date: '2026-12-22' });
    expect(await summary('2026-12')).toEqual(before);

    const undo = await deleteSettlement(s.id);
    expect((await balances(a)).Asha).toBe(555000);
    await undo();
    expect((await balances(a)).Asha).toBe(0);
    await updateTransaction(rent.id, txn({ amount: 2200000 })); // un-sharing corrects the balance
    expect((await balances(a)).asha).toBe(-550000);
    await expect(settle({ person: 'X', direction: 'in', amount: 1, date: '2026-12-23' })).rejects.toThrow(/future/);
    await expect(settle({ person: 'X', direction: 'in', amount: 0, date: '2026-12-22' })).rejects.toThrow();
  });
});

// ---------- goals ----------

describe('goals', () => {
  beforeEach(() => at('2026-12-22'));
  const goal = { name: 'Trip', target: 6000000, startAmount: 1000000, deadline: null };

  it('estimates the finish from recent months, ignoring what was saved beforehand', async () => {
    const a = await newDevice();
    const { saveGoal, addToGoal, goals } = a.store.api;
    const g = await saveGoal(null, goal);
    expect((await goals())[0]).toMatchObject({ saved: 1000000, perMonth: 0, finishMonth: null });
    await addToGoal(g.id, 1000000, '2026-10-10', false);
    await addToGoal(g.id, 1000000, '2026-11-10', false);
    // Nothing yet in December doesn't drag the average down.
    expect((await goals())[0]).toMatchObject({ saved: 3000000, remaining: 3000000, perMonth: 1000000, finishMonth: '2027-02' });
    await addToGoal(g.id, 1000000, '2026-12-10', false);
    expect((await goals())[0]).toMatchObject({ perMonth: 1000000, finishMonth: '2027-02' });
    await saveGoal(g.id, { ...goal, deadline: '2027-01-31' });
    expect((await goals())[0].neededPerMonth).toBe(2000000);
    await saveGoal(g.id, { ...goal, deadline: '2020-01-31' });
    expect((await goals())[0].neededPerMonth).toBe(2000000);
    await addToGoal(g.id, 2000000, '2026-12-11', false);
    expect((await goals())[0]).toMatchObject({ remaining: 0, finishMonth: null, neededPerMonth: null });
  });

  it('logging alongside creates one saving entry, removed together; bad amounts change nothing', async () => {
    const a = await newDevice();
    const { saveGoal, addToGoal, goals, summary, transactions, setCategorySaving, deleteGoal } = a.store.api;
    const g = await saveGoal(null, { ...goal, startAmount: 0 });
    await addToGoal(g.id, 500000, '2026-12-20', true);
    expect(await summary('2026-12')).toMatchObject({ invested: 500000, totalDebit: 0 });
    await expect(addToGoal(g.id, -600000, '2026-12-20', true)).rejects.toThrow(/more than/);
    await addToGoal(g.id, -100000, '2026-12-21', true); // taking out never logs
    expect(await transactions({})).toHaveLength(1);
    expect((await goals())[0].saved).toBe(400000);
    await setCategorySaving('exp-investments', false);
    await expect(addToGoal(g.id, 100, '2026-12-20', true)).rejects.toThrow(/Settings/);
    expect((await goals())[0].contributions).toHaveLength(2);
    const first = (await goals())[0].contributions.find((c) => c.amount > 0)!;
    await saveGoal(g.id, { ...goal, startAmount: 0 }, [first.id]);
    expect(await transactions({})).toHaveLength(0);
    const undo = await deleteGoal(g.id);
    expect(await goals()).toEqual([]);
    await undo();
    expect((await goals())[0].contributions).toHaveLength(1);
  });
});

describe('syncing settlements, goals and saving settings', () => {
  beforeEach(() => at('2026-12-22'));

  it('reaches another device, and survives a device on the previous version', async () => {
    const a = await newDevice();
    await a.sync.connect('me/ledger-data', 'tok');
    expect(Object.keys(gh.files()).filter((f) => /settlements|goals|contributions/.test(f))).toEqual([]);
    const g = await a.store.api.saveGoal(null, { name: 'Trip', target: 100000, startAmount: 0, deadline: '2027-06-30' });
    await a.store.api.addToGoal(g.id, 5000, '2026-12-20', true);
    await a.store.api.settle({ person: 'Asha', direction: 'in', amount: 700, date: '2026-12-21' });
    await a.store.api.setSavingsTarget(20000);
    await a.store.api.setCategorySaving('exp-gifts', true);
    await a.sync.syncNow();
    const b = await newDevice();
    await b.sync.connect('me/ledger-data', 'tok');
    const same = async () => {
      expect(await b.store.api.goals()).toEqual(await a.store.api.goals());
      expect(await b.store.api.peopleSummary()).toEqual(await a.store.api.peopleSummary());
      expect(await b.store.api.summary('2026-12')).toEqual(await a.store.api.summary('2026-12'));
      expect((await b.store.api.settings()).savingsTarget).toBe(20000);
      expect((await b.store.api.categories()).find((c) => c.id === 'exp-gifts')!.saving).toBe(true);
    };
    await same();

    // The previous version rewrites these files without the fields it doesn't know.
    gh.editFile('categories.json', gh.files()['categories.json'].replaceAll(',"saving":true', ''));
    gh.editFile('settings.json', gh.files()['settings.json'].replace(/\s*"savingsTarget": 20000,/, ''));
    expect(gh.files()['categories.json'] + gh.files()['settings.json']).not.toMatch(/saving"|savingsTarget/);
    await b.sync.syncNow();
    await a.sync.syncNow();
    await same();
    expect(gh.files()['settings.json']).toContain('savingsTarget');
  });
});

describe('credit card EMIs', () => {
  const emi = (over: Partial<EmiInput> = {}): EmiInput => ({
    name: 'Phone', principal: 10000000, rateType: 'reducing', annualRate: 12, months: 12, gstRate: 18, fee: 19900,
    firstDate: '2026-12-05', categoryId: 'exp-shopping', necessity: 'want', ...over,
  });
  beforeEach(() => at('2026-12-22'));

  it('reducing rate: matches the standard EMI formula, and GST follows the falling interest', async () => {
    const { emiSchedule } = await import('./emi');
    const s = emiSchedule(emi());
    expect(s.emi).toBe(888488); // 8,884.88 on 1,00,000 at 12% for 12 months
    expect(s.instalments[0]).toMatchObject({ interest: 100000, gst: 18000, principal: 788488, total: 906488 });
    expect(s.instalments[11].total).toBeLessThan(s.instalments[0].total);
    expect(Math.abs(s.interest - 661855)).toBeLessThan(10);
    expect(s).toMatchObject({ feeGst: 3582, reducingEquivalent: null });
    expect(s.extra).toBe(s.interest + s.interestGst + 19900 + 3582);
  });

  it('flat rate: same interest every month, and shows the reducing rate it really is', async () => {
    const { emiSchedule } = await import('./emi');
    const s = emiSchedule(emi({ rateType: 'flat', fee: 0, gstRate: 0 }));
    expect(s).toMatchObject({ emi: 933333, interest: 1200000, total: 11200000 });
    expect(new Set(s.instalments.map((x) => x.interest))).toEqual(new Set([100000]));
    expect(s.reducingEquivalent).toBeCloseTo(21.46, 1);
    expect(emiSchedule(emi({ fee: 0, gstRate: 0 })).effectiveRate).toBeCloseTo(12, 1);
  });

  it('no-cost: EMIs add up to the price, but GST on the hidden interest is still paid', async () => {
    const { emiSchedule } = await import('./emi');
    const s = emiSchedule(emi({ rateType: 'no_cost', annualRate: 15, months: 6, principal: 6000000, fee: 0 }));
    expect(s.emi).toBe(1000000);
    expect(s.loan + s.interest).toBe(6000000);
    expect(s.interest).toBeGreaterThan(0);
    expect(s.extra).toBe(s.interestGst);
  });

  it('always adds up to the paisa, for awkward amounts, rates and lengths', async () => {
    const { emiSchedule } = await import('./emi');
    for (const rateType of ['reducing', 'flat', 'no_cost'] as const)
      for (const principal of [12000, 12345, 99999, 1234567, 7990000])
        for (const annualRate of [0, 0.5, 15.99, 42, 100])
          for (const months of [1, 3, 7, 24, 120]) {
            const s = emiSchedule(emi({ rateType, principal, annualRate, months }));
            const label = [rateType, principal, annualRate, months].join();
            expect(s.instalments.reduce((a, x) => a + x.principal, 0), label).toBe(s.loan);
            expect(s.instalments.at(-1)!.balance, label).toBe(0);
            expect(s.instalments.every((x) => x.principal >= 0 && x.interest >= 0), label).toBe(true);
            if (rateType === 'no_cost') expect(s.loan + s.interest, label).toBe(principal);
            if (rateType === 'flat') expect(s.interest, label).toBe(Math.round((principal * annualRate * months) / 1200));
          }
  });

  it('adds one entry per month plus the fee, and counts the next one as due', async () => {
    const a = await newDevice();
    const { posted } = await a.store.api.saveEmi(null, emi({ firstDate: '2026-12-22', months: 3 }));
    expect(posted.map((t) => [t.name, t.date, t.paymentMethod])).toEqual([
      ['Phone EMI processing fee', '2026-12-22', 'credit_card'],
      ['Phone EMI 1/3', '2026-12-22', 'credit_card'],
    ]);
    expect(posted[0].amount).toBe(23482);
    expect(posted[1].notes).toMatch(/Principal .* \+ interest .* \+ GST/);
    expect(await a.store.postDue()).toHaveLength(0);
    expect((await a.store.api.upcoming(40)).map((u) => u.date)).toEqual(['2027-01-22']);
    at('2027-01-10');
    expect((await a.store.api.summary('2027-01')).stillDue).toBe((await a.store.api.upcoming(15))[0].rule.amount);
    at('2027-06-01');
    expect((await a.store.postDue()).map((t) => t.date)).toEqual(['2027-01-22', '2027-02-22']);
    expect((await a.store.api.emis())[0]).toMatchObject({ paidCount: 3, next: null, outstanding: 0, remaining: 0 });
    expect(await a.store.api.suggestions()).toEqual([]);
  });

  it('a running EMI adds nothing old unless asked, and knows where it stands', async () => {
    const a = await newDevice();
    expect((await a.store.api.saveEmi(null, emi({ firstDate: '2026-09-05' }))).posted).toHaveLength(0);
    expect((await a.store.api.emis())[0]).toMatchObject({ paidCount: 4, next: { n: 5, date: '2027-01-05' } });
    expect((await a.store.api.saveEmi(null, emi({ name: 'TV', firstDate: '2026-09-05' }), true)).posted).toHaveLength(5);
  });

  it('edits change only later EMIs; closing early stops them, with undo', async () => {
    const a = await newDevice();
    const { plan } = await a.store.api.saveEmi(null, emi({ firstDate: '2026-11-05', fee: 0 }), true);
    const before = (await a.store.api.transactions({})).map((t) => t.amount);
    await a.store.api.saveEmi(plan.id, emi({ firstDate: '2026-11-05', fee: 0, annualRate: 18 }));
    expect((await a.store.api.transactions({})).map((t) => t.amount)).toEqual(before);
    await expect(a.store.api.closeEmi(plan.id, '2026-12-01', null)).rejects.toThrow(/already been added/);
    const undo = await a.store.api.closeEmi(plan.id, '2026-12-22', 8500000);
    expect((await a.store.api.transactions({}))[0]).toMatchObject({ name: 'Phone EMI closed early', amount: 8500000 });
    at('2027-02-10');
    expect(await a.store.postDue()).toHaveLength(0);
    await undo();
    expect((await a.store.postDue()).map((t) => t.date)).toEqual(['2027-01-05', '2027-02-05']);
    expect((await a.store.api.transactions({})).some((t) => /closed/.test(t.name))).toBe(false);
    await a.store.api.deleteEmi(plan.id);
    at('2027-05-10');
    expect(await a.store.postDue()).toHaveLength(0);
  });

  it('two devices adding the same EMI end up with one, and an edited or deleted one stays that way', async () => {
    const a = await newDevice();
    await a.sync.connect('me/ledger-data', 'tok');
    expect(gh.files()['emis.json']).toBeUndefined();
    await a.store.api.saveEmi(null, emi({ firstDate: '2027-01-05', fee: 0 }));
    await a.sync.syncNow();
    const b = await newDevice();
    await b.sync.connect('me/ledger-data', 'tok');
    expect(await b.store.api.emis()).toEqual(await a.store.api.emis());
    at('2027-01-06');
    const [mine] = await a.store.postDue();
    await a.store.api.updateTransaction(mine.id, { ...mine, amount: 950000 });
    at('2027-01-07');
    await b.store.postDue();
    for (const d of [a, b, a]) await d.sync.syncNow();
    for (const d of [a, b]) expect((await d.store.api.transactions({})).map((t) => t.amount)).toEqual([950000]);
    await b.store.api.deleteTransaction(mine.id);
    for (const d of [b, a]) await d.sync.syncNow();
    at('2027-12-01'); // long past the usual clean-up of deletion markers
    for (const d of [a, b]) {
      await d.store.postDue();
      await d.sync.syncNow();
      expect((await d.store.api.transactions({ month: '2027-01' }))).toHaveLength(0);
    }
  });

  it('rejects bad details without saving, and deleting a category moves its EMIs', async () => {
    const a = await newDevice();
    const { saveEmi, emis, deleteCategory } = a.store.api;
    for (const bad of [{ months: 0 }, { months: 1.5 }, { annualRate: NaN }, { principal: 0 }, { principal: 1199 }, { firstDate: '2026-02-30' }, { categoryId: 'inc-salary' }, { name: ' ' }])
      await expect(saveEmi(null, emi(bad))).rejects.toThrow();
    expect(await emis()).toEqual([]);
    await saveEmi(null, emi({ firstDate: '2027-01-05' }));
    await expect(deleteCategory('exp-shopping')).rejects.toThrow(/in use/);
    await deleteCategory('exp-shopping', 'exp-other');
    expect((await emis())[0].categoryId).toBe('exp-other');
  });
});

describe('credit card bills', () => {
  beforeEach(() => at('2026-12-22'));
  const item = (name: string, amount: number, categoryId: string, over = {}) => ({ id: null, name, amount, categoryId, necessity: null, ...over });
  const bill = (over: Partial<BillInput> = {}): BillInput => ({
    name: 'HDFC card', date: '2026-12-20', total: 600000, linked: [],
    items: [item('Swiggy', 120000, 'exp-food'), item('Myntra', 400000, 'exp-shopping'), item('Cashback', 20000, 'inc-refunds')],
    ...over,
  });

  it('each item counts in its own category; the bill adds them up and shows what is missing', async () => {
    const a = await newDevice();
    await a.store.api.saveBill(null, bill());
    const s = await a.store.api.summary('2026-12');
    expect(s).toMatchObject({ totalDebit: 520000, totalCredit: 20000 });
    expect(s.byCategory.map((c) => [c.categoryId, c.amount])).toEqual([['exp-shopping', 400000], ['exp-food', 120000]]);
    const [b] = await a.store.api.bills();
    expect(b).toMatchObject({ total: 600000, sum: 500000 });
    expect(b.items.map((t) => [t.name, t.type, t.date, t.paymentMethod])).toEqual([
      ['Swiggy', 'debit', '2026-12-20', 'credit_card'],
      ['Myntra', 'debit', '2026-12-20', 'credit_card'],
      ['Cashback', 'credit', '2026-12-20', 'credit_card'],
    ]);
    expect(await a.store.api.transactions({ q: 'hdfc' })).toHaveLength(3);
    expect(a.store.api.exportCsv()).toContain('HDFC card');
  });

  it('a bill does not look like a daily habit to budget warnings', async () => {
    const a = await newDevice();
    await a.store.api.saveBill(null, bill({ items: [1, 2, 3, 4].map((n) => item(`Food ${n}`, 10000, 'exp-food')) }));
    expect((await a.store.api.summary('2026-12')).byCategory[0]).toMatchObject({ amount: 40000, fixed: 40000, variableCount: 0 });
  });

  it('something already logged can be on the bill without counting twice', async () => {
    const a = await newDevice();
    const api = a.store.api;
    const zara = await api.createTransaction(txn({ name: 'Zara', amount: 300000, date: '2026-11-28', paymentMethod: 'credit_card' }));
    await api.createTransaction(txn({ name: 'Cash lunch', paymentMethod: 'cash' }));
    await api.createTransaction(txn({ name: 'Old', date: '2026-09-01', paymentMethod: 'credit_card' }));
    expect((await api.billCandidates('2026-12-20', null)).map((t) => t.name)).toEqual(['Zara']);
    const b = await api.saveBill(null, bill({ linked: [zara.id] }));
    expect((await api.bills())[0]).toMatchObject({ sum: 800000, linked: [{ name: 'Zara', date: '2026-11-28' }] });
    expect((await api.summary('2026-11')).totalDebit).toBe(300000);
    // Taken by this bill, so no other bill can claim it.
    expect(await api.billCandidates('2026-12-20', null)).toEqual([]);
    expect(await api.billCandidates('2026-12-20', b.id)).toHaveLength(1);
    await expect(api.saveBill(null, bill({ linked: [zara.id] }))).rejects.toThrow(/changed/);
    const undo = await api.deleteBill(b.id);
    expect((await api.transactions({ q: 'zara' }))[0].bill).toBeUndefined();
    expect(await api.bills()).toEqual([]);
    expect(await api.transactions({ month: '2026-12' })).toHaveLength(1);
    await undo();
    expect((await api.bills())[0]).toMatchObject({ sum: 800000 });
  });

  it('editing changes only what changed, keeps splits and notes, and moves items with the bill date', async () => {
    const a = await newDevice();
    const api = a.store.api;
    const b = await api.saveBill(null, bill());
    let [swiggy, myntra] = (await api.bills())[0].items;
    at('2026-12-23');
    swiggy = await api.updateTransaction(swiggy.id, { ...swiggy, notes: 'team', date: '2026-12-01', split: { mode: 'equal', people: [{ name: 'Asha', amount: 0 }] } });
    expect(swiggy).toMatchObject({ date: '2026-12-20', bill: { id: b.id } }); // its date follows the bill
    at('2026-12-24');
    const keep = (t: typeof swiggy, over = {}) => ({ id: t.id, name: t.name, amount: t.amount, categoryId: t.categoryId, necessity: t.necessity, ...over });
    await api.saveBill(b.id, bill({ items: [keep(swiggy, { amount: 200000 }), keep(myntra), item('Uber', 5000, 'exp-transport')] }));
    const [view] = await api.bills();
    expect(view.items.map((t) => t.name)).toEqual(['Swiggy', 'Myntra', 'Uber']);
    expect(view.items[0]).toMatchObject({ amount: 200000, notes: 'team', split: { people: [{ name: 'Asha', amount: 100000 }] } });
    expect(view.items[1].updatedAt).toBe(myntra.updatedAt);
    await api.saveBill(b.id, bill({ date: '2026-11-30', items: view.items.map((t) => keep(t)) }));
    expect(await api.transactions({ month: '2026-12' })).toHaveLength(0);
    expect(await api.transactions({ month: '2026-11' })).toHaveLength(3);
  });

  it('rejects a bad bill without saving any of it', async () => {
    const a = await newDevice();
    for (const bad of [{ name: ' ' }, { date: '2027-01-01' }, { total: 0 }, { items: [] }, { items: [item('Ok', 100, 'exp-food'), item('Bad', 0, 'exp-food')] }, { items: [item('No category', 100, '')] }])
      await expect(a.store.api.saveBill(null, bill(bad))).rejects.toThrow();
    expect(await a.store.api.bills()).toEqual([]);
    expect(await a.store.api.transactions({})).toEqual([]);
  });

  it('syncs with its items, and survives a device on the previous version', async () => {
    const a = await newDevice();
    const zara = await a.store.api.createTransaction(txn({ name: 'Zara', paymentMethod: 'credit_card' }));
    await a.sync.connect('me/ledger-data', 'tok');
    expect(gh.files()['bills.json']).toBeUndefined();
    await a.store.api.saveBill(null, bill({ linked: [zara.id] }));
    await a.sync.syncNow();
    const b = await newDevice();
    await b.sync.connect('me/ledger-data', 'tok');
    expect(await b.store.api.bills()).toEqual(await a.store.api.bills());
    const path = 'transactions/2026-12.json';
    gh.editFile(path, gh.files()[path].replace(/,"bill":\{[^}]*\}/g, ''));
    expect(gh.files()[path]).not.toContain('"bill"');
    for (const d of [b, a]) await d.sync.syncNow();
    for (const d of [a, b]) expect((await d.store.api.bills())[0]).toMatchObject({ sum: 515000, items: { length: 3 }, linked: { length: 1 } });
    expect(gh.files()[path]).toContain('"linked":true');
  });
});

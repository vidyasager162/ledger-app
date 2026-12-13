// End-to-end sync tests: two simulated devices against an in-memory fake of the GitHub API.
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TransactionInput } from '../types';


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

async function newDevice(): Promise<Device> {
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

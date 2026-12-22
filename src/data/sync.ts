// Background sync between the on-device store and a private GitHub repo.
//
// One sync round:
//   1. Read the branch head. If nothing changed remotely and nothing is pending locally, stop.
//   2. Read the repo tree; download only files whose blob sha changed since last time.
//   3. Merge every remote file into local data (per record, newest edit wins).
//   4. Re-serialise local data; collect files whose content differs from the remote.
//   5. Write them all as ONE commit, and move the branch only if nobody else moved it
//      in the meantime (force: false). If they did, start the round again.

import { idbDelete, idbGet, idbSet } from './idb';
import { commit, getData, onLocalChange } from './store';
import { DATA_REPO_README, buildFiles, isLedgerPath, mergeInto, parseFile, pruneTombstones } from './files';
import { GitHubError, fromBase64, gh, toBase64, type RepoRef } from './github';

export interface SyncConfig extends RepoRef {
  branch: string;
}

/** Raise this when the app starts syncing a new file, so devices look for it even if the repo hasn't changed. */
const CACHE_VERSION = 3;

interface SyncCache {
  version?: number;
  headSha: string | null;
  files: Record<string, { sha: string; content: string }>;
}

export type SyncState = 'off' | 'idle' | 'syncing' | 'offline' | 'error';

export interface SyncStatus {
  state: SyncState;
  repo: string | null;
  lastSyncAt: string | null;
  pending: boolean;
  error: string | null;
  /** Remote files that couldn't be parsed and were left untouched. */
  skippedFiles: string[];
}

const CONFIG_KEY = 'sync-config';
const CACHE_KEY = 'sync-cache';
const STATE_KEY = 'sync-state';

let config: SyncConfig | null = null;
let cache: SyncCache = { headSha: null, files: {} };
let status: SyncStatus = { state: 'off', repo: null, lastSyncAt: null, pending: false, error: null, skippedFiles: [] };
let localVersion = 0; // bumps on every local edit
const listeners = new Set<(s: SyncStatus) => void>();

let running: Promise<void> | null = null;
let rerun = false;
let timer: ReturnType<typeof setTimeout> | null = null;

const deviceName = () => (/iPhone|iPad|Android|Mobile/i.test(navigator.userAgent) ? 'phone' : 'computer');

function setStatus(patch: Partial<SyncStatus>) {
  status = { ...status, ...patch };
  listeners.forEach((l) => l(status));
  idbSet(STATE_KEY, { lastSyncAt: status.lastSyncAt, pending: status.pending }).catch(() => {});
}

let settledHook: () => Promise<boolean> = async () => false;
/** Runs after every sync attempt, whatever its outcome. Return true if it changed local data. */
export function onSyncSettled(fn: () => Promise<boolean>) {
  settledHook = fn;
}

export const getSyncStatus = () => status;
export function subscribeSync(fn: (s: SyncStatus) => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export const getSyncConfig = () => (config ? { owner: config.owner, repo: config.repo } : null);

export async function initSync() {
  config = (await idbGet<SyncConfig>(CONFIG_KEY)) ?? null;
  cache = (await idbGet<SyncCache>(CACHE_KEY)) ?? { headSha: null, files: {} };
  if (cache.version !== CACHE_VERSION) cache.headSha = null;
  const saved = await idbGet<{ lastSyncAt: string | null; pending: boolean }>(STATE_KEY);
  status = {
    ...status,
    state: config ? 'idle' : 'off',
    repo: config ? `${config.owner}/${config.repo}` : null,
    lastSyncAt: saved?.lastSyncAt ?? null,
    pending: saved?.pending ?? false,
  };
  if (status.pending) localVersion++;

  onLocalChange(() => {
    localVersion++;
    setStatus({ pending: true });
    schedule(1500);
  });

  window.addEventListener('online', () => schedule(0));
  document.addEventListener('visibilitychange', () => {
    // Push pending edits as the app goes to the background; pull fresh data when it comes back.
    if (document.visibilityState === 'hidden' && status.pending && config) syncNow().catch(() => {});
    if (document.visibilityState === 'visible') schedule(0);
  });
  setInterval(() => document.visibilityState === 'visible' && schedule(0), 2 * 60_000);

  if (config) schedule(0);
}

function schedule(delay: number) {
  if (!config) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    syncNow().catch(() => {});
  }, delay);
}

/** Run a sync now (or join the one in flight and run once more after it). */
export function syncNow(): Promise<void> {
  if (running) {
    rerun = true;
    return running;
  }
  running = (async () => {
    try {
      do {
        rerun = false;
        await runSync();
        if (await settledHook()) rerun = true;
      } while (rerun);
    } finally {
      running = null;
    }
  })();
  return running;
}

async function runSync() {
  if (!config) return;
  if (!navigator.onLine) {
    setStatus({ state: 'offline' });
    return;
  }
  setStatus({ state: 'syncing', error: null });
  try {
    for (let attempt = 0; ; attempt++) {
      if (await syncRound(config)) break;
      if (attempt >= 4) throw new Error('The repository kept changing during sync. Will retry.');
    }
    setStatus({ state: 'idle', lastSyncAt: new Date().toISOString() });
  } catch (e) {
    const msg = (e as Error).message;
    setStatus({ state: navigator.onLine ? 'error' : 'offline', error: msg });
    if (!(e instanceof GitHubError && (e.status === 401 || e.status === 403 || e.status === 404))) schedule(60_000);
  }
}

/** One round. Returns false if the branch moved under us and the round must be retried. */
async function syncRound(cfg: SyncConfig): Promise<boolean> {
  const versionAtStart = localVersion;

  // 1. Branch head (an empty repo has none yet).
  let headSha: string;
  try {
    headSha = (await gh(cfg, 'GET', `/git/ref/heads/${encodeURIComponent(cfg.branch)}`)).object.sha;
  } catch (e) {
    if (e instanceof GitHubError && (e.status === 409 || e.status === 404)) {
      await initialiseRepo(cfg);
      return false;
    }
    throw e;
  }
  if (headSha === cache.headSha && !status.pending) return true;

  // 2. Tree + changed blobs.
  const headCommit = await gh(cfg, 'GET', `/git/commits/${headSha}`);
  const tree = await gh(cfg, 'GET', `/git/trees/${headCommit.tree.sha}?recursive=1`);
  if (tree.truncated) throw new Error('Repository is too large to sync. Use a dedicated repo for Ledger data.');
  const remote: SyncCache['files'] = {};
  await Promise.all(
    (tree.tree as { path: string; type: string; sha: string }[])
      .filter((e) => e.type === 'blob' && isLedgerPath(e.path))
      .map(async (e) => {
        const cached = cache.files[e.path];
        if (cached?.sha === e.sha) remote[e.path] = cached;
        else {
          const blob = await gh(cfg, 'GET', `/git/blobs/${e.sha}`);
          remote[e.path] = { sha: e.sha, content: fromBase64(blob.content) };
        }
      }),
  );

  // 3. Merge remote into local.
  const data = getData();
  const skipped: string[] = [];
  let localChanged = false;
  for (const [path, file] of Object.entries(remote)) {
    const parsed = parseFile(path, file.content);
    if (!parsed) skipped.push(path);
    else if (mergeInto(data, parsed)) localChanged = true;
  }
  if (pruneTombstones(data)) localChanged = true;
  if (localChanged) await commit(false);

  // 4. What needs writing?
  const writes = [...buildFiles(data, Object.keys(remote))].filter(([path, content]) => !skipped.includes(path) && remote[path]?.content !== content);

  // 5. One commit for all of them.
  let newHead = headSha;
  if (writes.length) {
    const newTree = await gh(cfg, 'POST', '/git/trees', {
      base_tree: headCommit.tree.sha,
      tree: writes.map(([path, content]) => ({ path, mode: '100644', type: 'blob', content })),
    });
    const label = writes.map(([p]) => p.replace(/^transactions\//, '').replace(/\.json$/, '')).join(', ');
    const newCommit = await gh(cfg, 'POST', '/git/commits', {
      message: `Sync from ${deviceName()}: ${label}`,
      tree: newTree.sha,
      parents: [headSha],
    });
    try {
      await gh(cfg, 'PATCH', `/git/refs/heads/${encodeURIComponent(cfg.branch)}`, { sha: newCommit.sha, force: false });
    } catch (e) {
      if (e instanceof GitHubError && (e.status === 422 || e.status === 409)) return false; // someone else pushed first
      throw e;
    }
    newHead = newCommit.sha;
    // Learn the new blob shas so next round doesn't re-download what we just wrote.
    const after = await gh(cfg, 'GET', `/git/trees/${newTree.sha}?recursive=1`);
    const shaOf = new Map((after.tree as { path: string; sha: string }[]).map((e) => [e.path, e.sha]));
    for (const [path, content] of writes) {
      const sha = shaOf.get(path);
      if (sha) remote[path] = { sha, content };
    }
  }

  cache = { version: CACHE_VERSION, headSha: newHead, files: remote };
  await idbSet(CACHE_KEY, cache);
  const editedDuringSync = localVersion !== versionAtStart;
  setStatus({ pending: editedDuringSync, skippedFiles: skipped });
  if (editedDuringSync) rerun = true;
  return true;
}

async function initialiseRepo(cfg: RepoRef) {
  // An empty repo has no branch yet; the Contents API creates the default one.
  await gh(cfg, 'PUT', '/contents/README.md', {
    message: 'Initialise Ledger data repository',
    content: toBase64(DATA_REPO_README),
  });
}

/** Validate access and start syncing. Existing local data is merged with whatever the repo holds. */
export async function connect(repoFull: string, token: string) {
  const m = repoFull
    .trim()
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/, '')
    .match(/^([\w.-]+)\/([\w.-]+)\/?$/);
  if (!m) throw new Error('Enter the repository as owner/name, e.g. yourname/ledger-data');
  const ref: RepoRef = { owner: m[1], repo: m[2], token: token.trim() };
  if (!ref.token) throw new Error('Paste your GitHub token');

  const info = await gh(ref, 'GET', '');
  if (!info.private) throw new Error('This repository is public, so your expenses would be visible to anyone. Use a private repository.');

  config = { ...ref, branch: info.default_branch || 'main' };
  cache = { headSha: null, files: {} };
  await idbSet(CONFIG_KEY, config);
  await idbSet(CACHE_KEY, cache);
  localVersion++;
  setStatus({ state: 'idle', repo: `${ref.owner}/${ref.repo}`, pending: true, error: null, skippedFiles: [] });
  await syncNow();
  if (status.state === 'error') throw new Error(status.error ?? 'Sync failed');
}

/** Stop syncing on this device. Local data stays; the repo is untouched. */
export async function disconnect() {
  config = null;
  cache = { headSha: null, files: {} };
  await idbDelete(CONFIG_KEY);
  await idbDelete(CACHE_KEY);
  setStatus({ state: 'off', repo: null, error: null, skippedFiles: [] });
}

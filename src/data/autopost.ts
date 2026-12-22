// Decides WHEN due recurring entries get added (store.postDue decides which).
//
// There is no server, so entries are added when the app is open, dated on the day they were due.
// With sync on, this runs only after a sync attempt settles, so changes to a rule made on
// another device are seen first. If the attempt fails or we're offline, it still runs.

import { postDue } from './store';
import { getSyncStatus, onSyncSettled } from './sync';
import type { Transaction } from '../types';

let unseen: Transaction[] = [];
let listener: ((posted: Transaction[]) => void) | null = null;

async function run(): Promise<boolean> {
  const posted = await postDue();
  if (!posted.length) return false;
  unseen.push(...posted);
  flush();
  return true;
}

function flush() {
  if (!listener || !unseen.length) return;
  const batch = unseen;
  unseen = [];
  listener(batch);
}

/** Be told about automatically added entries, including any added before this was called. */
export function onAutoPosted(fn: (posted: Transaction[]) => void) {
  listener = fn;
  flush();
  return () => {
    if (listener === fn) listener = null;
  };
}

/** Call once, after initSync(). */
export function startAutopost() {
  onSyncSettled(run);
  const tick = () => {
    if (getSyncStatus().state === 'off' && document.visibilityState === 'visible') run().catch(() => {});
  };
  document.addEventListener('visibilitychange', tick);
  setInterval(tick, 60_000); // catches midnight while the app stays open
  tick();
}

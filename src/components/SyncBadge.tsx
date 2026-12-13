import { useEffect, useState } from 'react';
import { getSyncStatus, subscribeSync, type SyncStatus } from '../data/sync';

export function useSyncStatus(): SyncStatus {
  const [s, setS] = useState(getSyncStatus);
  useEffect(() => subscribeSync(setS), []);
  return s;
}

export function relativeTime(iso: string | null) {
  if (!iso) return 'never';
  const secs = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (secs < 45) return 'just now';
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** Small header pill. Text + icon, never color alone. */
export function SyncBadge({ onOpen }: { onOpen: () => void }) {
  const s = useSyncStatus();
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);

  let icon = '☁';
  let label: string;
  let cls = 'sync-badge';
  switch (s.state) {
    case 'off':
      label = 'This device only';
      cls += ' muted-badge';
      icon = '⌂';
      break;
    case 'syncing':
      label = 'Syncing…';
      cls += ' busy';
      icon = '⟳';
      break;
    case 'offline':
      label = s.pending ? 'Offline · will sync' : 'Offline';
      cls += ' warn';
      break;
    case 'error':
      label = 'Sync problem';
      cls += ' bad';
      icon = '!';
      break;
    default:
      label = s.pending ? 'Waiting to sync' : 'Synced';
      icon = s.pending ? '☁' : '✓';
  }

  return (
    <button
      className={cls}
      onClick={onOpen}
      title={s.state === 'error' ? (s.error ?? '') : s.lastSyncAt ? `Last synced ${relativeTime(s.lastSyncAt)}` : label}
    >
      <span aria-hidden className="sync-icon">
        {icon}
      </span>
      <span className="sync-label">{label}</span>
    </button>
  );
}

import { api } from './api';

/** Save all transactions as a CSV file. Uses the share sheet on phones that support sharing files. */
export async function exportCsv() {
  const name = `ledger-${new Date().toISOString().slice(0, 10)}.csv`;
  const file = new File([api.exportCsv()], name, { type: 'text/csv' });
  if (navigator.canShare?.({ files: [file] }) && /iPhone|iPad|Android/i.test(navigator.userAgent)) {
    try {
      await navigator.share({ files: [file], title: 'Ledger export' });
      return;
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(file);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

import { useState } from 'react';
import { connect, disconnect, getSyncConfig, syncNow } from '../data/sync';
import { relativeTime, useSyncStatus } from './SyncBadge';

const NEW_REPO_URL = 'https://github.com/new';
const NEW_TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new';

export function SyncCard({ notify }: { notify: (t: string) => void }) {
  const s = useSyncStatus();
  const cfg = getSyncConfig();
  const [repo, setRepo] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmOff, setConfirmOff] = useState(false);

  const onConnect = async () => {
    setBusy(true);
    setError(null);
    try {
      await connect(repo, token);
      setToken('');
      notify('Connected. Your data is now syncing to GitHub.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (cfg) {
    return (
      <div className="card sync-card">
        <div className="card-head">
          <h3>GitHub sync</h3>
          <span className={`sync-state ${s.state}`}>
            {s.state === 'syncing' ? 'Syncing…' : s.state === 'error' ? 'Problem' : s.state === 'offline' ? 'Offline' : 'On'}
          </span>
        </div>
        <p className="sync-repo">
          <a href={`https://github.com/${cfg.owner}/${cfg.repo}`} target="_blank" rel="noreferrer">
            {cfg.owner}/{cfg.repo}
          </a>
        </p>
        <p className="muted small">
          Last synced {relativeTime(s.lastSyncAt)}
          {s.pending && ' · changes waiting to upload'}
        </p>
        {s.state === 'error' && s.error && (
          <p className="form-error" role="alert">
            {s.error}
          </p>
        )}
        {s.skippedFiles.length > 0 && (
          <p className="form-error small">
            Couldn’t read {s.skippedFiles.join(', ')} in the repo (invalid JSON?). Those files were left untouched.
          </p>
        )}
        <div className="sync-actions">
          <button className="btn" disabled={s.state === 'syncing'} onClick={() => syncNow()}>
            Sync now
          </button>
          {confirmOff ? (
            <>
              <button
                className="btn danger"
                onClick={async () => {
                  await disconnect();
                  setConfirmOff(false);
                  notify('Sync turned off on this device. Your data stays here and in the repo.');
                }}
              >
                Turn off
              </button>
              <button className="btn ghost" onClick={() => setConfirmOff(false)}>
                Cancel
              </button>
            </>
          ) : (
            <button className="btn ghost" onClick={() => setConfirmOff(true)}>
              Turn off sync…
            </button>
          )}
        </div>
        {confirmOff && (
          <p className="muted small">
            This device stops syncing and forgets the token. Nothing is deleted here or on GitHub.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="card sync-card">
      <div className="card-head">
        <h3>Sync & back up to GitHub</h3>
        <span className="sync-state off">Off</span>
      </div>
      <p className="muted small">
        Right now your data lives only in this browser. Connect a <strong>private</strong> GitHub repository to back it up
        and use Ledger on more than one device. It’s free.
      </p>
      <details className="sync-steps">
        <summary>How to set it up (2 minutes)</summary>
        <ol>
          <li>
            <a href={NEW_REPO_URL} target="_blank" rel="noreferrer">
              Create a new repository
            </a>{' '}
            named e.g. <code>ledger-data</code>. Choose <strong>Private</strong>. It can be empty.
          </li>
          <li>
            <a href={NEW_TOKEN_URL} target="_blank" rel="noreferrer">
              Create a fine-grained token
            </a>
            :
            <ul>
              <li>
                Repository access: <strong>Only select repositories</strong> → <code>ledger-data</code>
              </li>
              <li>
                Permissions → Repository → <strong>Contents: Read and write</strong>
              </li>
              <li>Pick an expiration (e.g. 1 year). You’ll paste a new token here when it expires.</li>
            </ul>
          </li>
          <li>Paste the repository name and token below. Repeat this step on each device you use.</li>
        </ol>
      </details>
      <form
        className="sync-form"
        onSubmit={(e) => {
          e.preventDefault();
          onConnect();
        }}
      >
        <label className="field">
          <span>Repository</span>
          <input
            placeholder="yourname/ledger-data"
            value={repo}
            onChange={(e) => setRepo(e.target.value)}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
          />
        </label>
        <label className="field">
          <span>Token</span>
          <input
            type="password"
            placeholder="github_pat_…"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
          />
        </label>
        <p className="muted small">
          The token is stored only on this device and sent only to GitHub. Anyone who can unlock this device’s browser
          could read it; you can revoke it on GitHub anytime.
        </p>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button className="btn primary" type="submit" disabled={busy || !repo.trim() || !token.trim()}>
          {busy ? 'Connecting…' : 'Connect & sync'}
        </button>
      </form>
    </div>
  );
}

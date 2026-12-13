// Thin GitHub REST client, called straight from the browser (api.github.com allows CORS).

export interface RepoRef {
  owner: string;
  repo: string;
  token: string;
}

export class GitHubError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function gh<T = any>(ref: RepoRef, method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`https://api.github.com/repos/${ref.owner}/${ref.repo}${path}`, {
      method,
      cache: 'no-store', // never serve a stale branch head from the HTTP cache
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${ref.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new GitHubError(0, 'Could not reach GitHub. Check your connection.');
  }
  if (!res.ok) {
    let msg = res.statusText;
    try {
      msg = (await res.json()).message ?? msg;
    } catch {
      /* not JSON */
    }
    throw new GitHubError(res.status, friendly(res.status, msg));
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

function friendly(status: number, msg: string) {
  if (status === 401) return 'GitHub rejected the token. It may be mistyped, expired, or revoked.';
  if (status === 403 && /personal access token|not accessible/i.test(msg))
    return 'The token can’t write to this repository. Give it “Contents: Read and write” access to this repo.';
  if (status === 403 && /rate limit/i.test(msg)) return 'GitHub rate limit reached. Sync will retry shortly.';
  if (status === 404) return 'Repository not found, or the token has no access to it.';
  return `GitHub error ${status}: ${msg}`;
}

// UTF-8 safe base64 helpers (btoa/atob only handle Latin-1 on their own).
export function toBase64(text: string) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function fromBase64(b64: string) {
  const bin = atob(b64.replace(/\s/g, ''));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

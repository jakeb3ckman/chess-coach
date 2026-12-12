// "Check for new games" (2.7.0). The nightly pipeline on GitHub imports games,
// runs Stockfish and rebuilds the cards. This asks GitHub to start a quick run of
// that same pipeline now, so a game just played becomes cards in a few minutes.
// Nothing is analyzed on the phone.
//
// It needs its own token, limited to starting workflow runs in the code
// repository ("Actions: read and write" on that one repository). It cannot
// change code or data, and it is separate from the sync token, which still
// cannot touch the code repository. The token stays on the device and is only
// ever sent to GitHub in the Authorization header.
export const DEFAULT_API = 'https://api.github.com';
export const WORKFLOW = 'pipeline.yml';
export const MIN_GAP_MS = 10 * 60_000; // automatic checks: at most one every 10 minutes
export const EXPECT_MS = 12 * 60_000; // after this long with no new cards, a check found nothing new

export interface CheckConfig { repo: string; token: string; api?: string }
export type CheckResult = { ok: true } | { ok: false; kind: 'offline' | 'auth' | 'access' | 'error'; message: string };

/** The code repository of a GitHub Pages address: https://owner.github.io/name/ -> owner/name. */
export function codeRepo(loc: { hostname: string; pathname: string }, fallback = 'jakeb3ckman/chess-coach'): string {
  const m = /^([\w-]+)\.github\.io$/.exec(loc.hostname);
  const name = loc.pathname.split('/').filter(Boolean)[0];
  return m && name ? `${m[1]}/${name}` : fallback;
}

/** Ask GitHub to start a quick pipeline run. GitHub answers 204 with no body. */
export async function requestCheck(cfg: CheckConfig, fetcher: typeof fetch = fetch): Promise<CheckResult> {
  let r: Response;
  try {
    r = await fetcher(`${cfg.api ?? DEFAULT_API}/repos/${cfg.repo}/actions/workflows/${WORKFLOW}/dispatches`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref: 'main', inputs: { quick: 'true' } }),
    });
  } catch {
    return { ok: false, kind: 'offline', message: 'Offline: couldn’t reach GitHub. Try again when you’re connected.' };
  }
  if (r.status === 204 || r.status === 200) return { ok: true };
  if (r.status === 401) return { ok: false, kind: 'auth', message: 'GitHub refused the token (expired, revoked or mistyped). Make a new one and paste it in Settings.' };
  if (r.status === 403 || r.status === 404) {
    return { ok: false, kind: 'access', message: `The token can’t start runs in ${cfg.repo}. It needs “Actions: read and write” on that repository.` };
  }
  return { ok: false, kind: 'error', message: `GitHub answered ${r.status}. Nothing was started.` };
}

/** Whether an automatic check may go out now. */
export function mayAutoCheck(lastMs: number | undefined, nowMs: number): boolean {
  return !lastMs || nowMs - lastMs >= MIN_GAP_MS;
}

/** "today 11:59 am", "yesterday 9:12 pm", "Dec 3, 4:05 pm" in the device's time zone. */
export function whenText(t: number, now: Date): string {
  const d = new Date(t * 1000);
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).toLowerCase();
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86_400_000);
  if (diff === 0) return `today ${time}`;
  if (diff === 1) return `yesterday ${time}`;
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${time}`;
}

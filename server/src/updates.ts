// Administration → Updates: once a day the server reads the newest server version from the project's change log on
// GitHub (a plain download of one public file; no account, no API, nothing about this server is sent but the
// request itself). It can be turned off (updatePolicy). Updating stays the administrator's step
// (docker compose pull && docker compose up -d): the server never updates itself.
import { config } from './config.ts';
import { q, one } from './db.ts';
import { updatePolicy } from './policy.ts';

export const CHANGELOG_URL = 'https://raw.githubusercontent.com/Fahed-Alhammadi/Cloudy/main/CHANGELOG.md';
const DAY = 24 * 3600_000;

export interface Release { version: string; date: string; notes: string }
export interface UpdateState { checkedAt: string | null; latest: string | null; releases: Release[]; error: string | null }

let state: UpdateState | undefined;

export async function updateState(): Promise<UpdateState> {
  if (state) return state;
  const row = await one<{ value: string }>(`SELECT value FROM settings WHERE key = 'update-state'`);
  state = row ? JSON.parse(row.value) : { checkedAt: null, latest: null, releases: [], error: null };
  return state!;
}

/** -1, 0 or 1 for "1.2.10" against "1.2.9" (numbers, not text). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1;
  return 0;
}

/** The newest sections of CHANGELOG.md ("## 2.5.0 (2026-12-06)" and what follows). */
export function parseChangelog(text: string, keep = 6): Release[] {
  const out: Release[] = [];
  const re = /^## (\d+\.\d+\.\d+) \(([^)\n]+)\)[^\n]*\n([\s\S]*?)(?=^## \d+\.\d+\.\d+ |(?![\s\S]))/gm;
  for (const m of text.matchAll(re)) {
    out.push({ version: m[1], date: m[2].trim(), notes: m[3].trim().slice(0, 3000) });
    if (out.length >= keep) break;
  }
  return out.sort((a, b) => compareVersions(b.version, a.version));
}

/** The hourly job: checks when it is on and the last check is a day old; `force` = "Check now". */
export async function checkForUpdate(force = false): Promise<UpdateState> {
  const s = await updateState();
  if (!force && (!updatePolicy().check || (s.checkedAt && Date.now() - Date.parse(s.checkedAt) < DAY - 10 * 60_000))) return s;
  let next: UpdateState;
  try {
    const res = await fetch(CHANGELOG_URL, { signal: AbortSignal.timeout(15_000), headers: { 'User-Agent': `Cloudy/${config.version}` } });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    const text = (await res.text()).slice(0, 2_000_000);
    const releases = parseChangelog(text);
    if (!releases.length) throw new Error('No versions found in the change log');
    next = { checkedAt: new Date().toISOString(), latest: releases[0].version, releases, error: null };
  } catch (e: any) {
    // The last good answer stays; only the error and the time are new.
    next = { ...s, checkedAt: new Date().toISOString(), error: e?.name === 'TimeoutError' ? 'GitHub did not answer in time' : String(e?.message ?? e).slice(0, 200) };
    console.warn(`update check failed: ${next.error}`);
  }
  state = next;
  await q(`INSERT INTO settings (key, value) VALUES ('update-state', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [JSON.stringify(next)]);
  return next;
}

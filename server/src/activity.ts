// What happened on the server, for Administration: security events (sign-ins, password and two-step changes,
// administrators' changes) kept in the database for 90 days, and the server's own log lines kept in memory.
// Neither ever holds a password, token, recovery code or link password: events store names and short facts only,
// and log lines are scrubbed of anything that looks like a secret before they are kept.
import { format } from 'node:util';
import type { IncomingMessage } from 'node:http';
import { q } from './db.ts';
import { clientIp } from './http.ts';

// ---------------------------------------------------------------- security events

export type Level = 'info' | 'warning';
export interface EventInput {
  kind: string;
  level?: Level;
  /** Who did it (an account name), when someone signed in did. */
  actor?: string | null;
  /** The account it concerns, when that is not the actor. */
  subject?: string | null;
  /** A short fact for people ("Web", "Pixel 7", "by an administrator"). */
  detail?: string;
  req?: IncomingMessage | null;
}

/** Records an event in the background: a failure is logged and never fails the request that caused it. */
export function logEvent(e: EventInput): void {
  const ip = e.req ? clientIp(e.req) : null;
  q(`INSERT INTO audit_events (kind, level, actor, subject, detail, ip) VALUES ($1, $2, $3, $4, $5, $6)`,
    [e.kind, e.level ?? 'info', e.actor ?? null, e.subject ?? null, (e.detail ?? '').slice(0, 300), ip])
    .catch((err) => console.error(`could not record the event "${e.kind}": ${err.message}`));
}

/** Hourly: events are kept for 90 days, and never more than 200,000 (a flood of failed sign-ins). */
export async function pruneEvents(): Promise<void> {
  await q(`DELETE FROM audit_events WHERE at < now() - interval '90 days'`);
  await q(`DELETE FROM audit_events WHERE id < (SELECT id FROM audit_events ORDER BY id DESC OFFSET 200000 LIMIT 1)`);
}

// ---------------------------------------------------------------- the server's log, in memory

export interface LogLine { id: number; at: string; level: 'info' | 'warning' | 'error'; source: string; message: string }

const KEEP = 2000;
const lines: LogLine[] = [];
let nextId = 1;

/** Anything after a word that names a secret, and bearer tokens, become "••••". */
// A JSON value ("password":"two words") is masked up to its closing quote, anything else up to a separator.
const SECRET = /\b(password|passwd|pass|secret|token|authorization|cookie|code)(\s*[=:]\s*)(?:"((?:[^"\\]|\\.)*)"|([^\s",;&]+))|"(password|passwd|secret|token|code)"\s*:\s*"((?:[^"\\]|\\.)*)"/gi;
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const URL_SECRET = /\/(reset|invite|s|public)(#|\/)[A-Za-z0-9_-]{12,}/g; // public = /api/public/<link token>/…
export function scrub(s: string): string {
  return s.replace(BEARER, '$1 ••••')
    .replace(SECRET, (_m, k, sep, quoted, _plain, jk) => (jk ? `"${jk}":"••••"` : quoted != null ? `${k}${sep}"••••"` : `${k}${sep}••••`))
    .replace(URL_SECRET, '/$1$2••••');
}

function sourceOf(message: string): string {
  if (/background job|purged|leftover|signed out \d+ device/i.test(message)) return 'jobs';
  if (/office|libreoffice|preview/i.test(message)) return 'office';
  if (/\bmail\b|smtp|email/i.test(message)) return 'email';
  if (/thumbnail|vips/i.test(message)) return 'thumbnails';
  if (/sign|login|password|two-step|passkey|TRUST_PROXY/i.test(message)) return 'security';
  if (/postgres|database|busy/i.test(message)) return 'database';
  return 'server';
}

function keep(level: LogLine['level'], args: unknown[]): void {
  const message = scrub(format(...args)).slice(0, 4000);
  lines.push({ id: nextId++, at: new Date().toISOString(), level, source: sourceOf(message), message });
  if (lines.length > KEEP) lines.splice(0, lines.length - KEEP);
}

/** From here on, everything the server writes to its console is also kept (the last 2,000 lines). */
export function captureConsole(): void {
  const wrap = (name: 'log' | 'info' | 'warn' | 'error', level: LogLine['level']) => {
    const original = console[name].bind(console);
    console[name] = (...args: unknown[]) => {
      original(...args);
      try { keep(level, args); } catch { /* the log must never break the caller */ }
    };
  };
  wrap('log', 'info');
  wrap('info', 'info');
  wrap('warn', 'warning');
  wrap('error', 'error');
}

export function logLines(f: { after?: number; level?: string; source?: string; text?: string } = {}): LogLine[] {
  const text = f.text?.toLowerCase();
  return lines.filter((l) => (!f.after || l.id > f.after)
    && (!f.level || l.level === f.level)
    && (!f.source || l.source === f.source)
    && (!text || l.message.toLowerCase().includes(text)));
}

export function logCounts(): Record<LogLine['level'], number> {
  const n = { info: 0, warning: 0, error: 0 };
  for (const l of lines) n[l.level]++;
  return n;
}

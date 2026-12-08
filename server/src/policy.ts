// Rules an administrator sets under Administration → Sharing and → Security, and the update check switch. Stored in
// `settings` (keys 'sharing', 'security', 'updates') and kept in memory, applied at once without a restart.
// Missing settings mean the behaviour of every server before them: links on, no password or expiry rule, two-step
// verification optional, the update check on.
import { q, one } from './db.ts';
import { HttpError } from './http.ts';

export interface SharingPolicy {
  /** Off: no new links, and existing links stop working until it is on again (nothing is deleted). */
  publicLinks: boolean;
  /** Off: links can no longer be made to take uploads, and existing upload links take none. */
  uploadLinks: boolean;
  /** New links and link changes need a password. */
  requirePassword: boolean;
  /** Longest expiry of a new link in days (0 = no limit). */
  maxExpiryDays: number;
}
export type TwoStepRule = 'off' | 'admins' | 'everyone';
export interface SecurityPolicy { requireTwoStep: TwoStepRule }
export interface UpdatePolicy { check: boolean }

const DEFAULTS = {
  sharing: { publicLinks: true, uploadLinks: true, requirePassword: false, maxExpiryDays: 0 } as SharingPolicy,
  security: { requireTwoStep: 'off' } as SecurityPolicy,
  updates: { check: true } as UpdatePolicy,
};
type Key = keyof typeof DEFAULTS;
const current: { [K in Key]: (typeof DEFAULTS)[K] } = structuredClone(DEFAULTS);

export const sharingPolicy = (): SharingPolicy => current.sharing;
export const securityPolicy = (): SecurityPolicy => current.security;
export const updatePolicy = (): UpdatePolicy => current.updates;

export async function loadPolicies(): Promise<void> {
  for (const key of Object.keys(DEFAULTS) as Key[]) {
    const row = await one<{ value: string }>(`SELECT value FROM settings WHERE key = $1`, [key]);
    if (row) current[key] = clean(key, { ...DEFAULTS[key], ...JSON.parse(row.value) }) as any;
  }
}

/** Checks and stores a change (fields left out keep their value); returns the new settings. */
export async function savePolicy<K extends Key>(key: K, change: Record<string, unknown>): Promise<(typeof DEFAULTS)[K]> {
  const next = clean(key, { ...current[key], ...change }) as (typeof DEFAULTS)[K];
  await q(`INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2`, [key, JSON.stringify(next)]);
  current[key] = next as any;
  return next;
}

function clean(key: Key, v: any) {
  const bool = (name: string) => {
    if (typeof v[name] !== 'boolean') throw new HttpError(400, `${name} must be true or false`);
    return v[name];
  };
  if (key === 'sharing') {
    const days = Number(v.maxExpiryDays);
    if (!Number.isInteger(days) || days < 0 || days > 3650) throw new HttpError(400, 'Longest expiry must be a whole number of days from 0 to 3650');
    return { publicLinks: bool('publicLinks'), uploadLinks: bool('uploadLinks'), requirePassword: bool('requirePassword'), maxExpiryDays: days };
  }
  if (key === 'security') {
    if (!['off', 'admins', 'everyone'].includes(v.requireTwoStep)) throw new HttpError(400, 'requireTwoStep must be off, admins or everyone');
    return { requireTwoStep: v.requireTwoStep };
  }
  return { check: bool('check') };
}

/** Whether this account must turn on two-step verification before using Cloudy (Administration → Security). */
/** Administration → Security asks this account for two-step sign-in (whether or not it has it). */
export function twoStepRuleCovers(u: { is_admin: boolean }): boolean {
  const rule = current.security.requireTwoStep;
  return rule === 'everyone' || (rule === 'admins' && u.is_admin);
}

/**
 * The account must still set up two-step sign-in. An authenticator app or a passkey both count: a passkey is
 * multi-factor by itself (the device plus Face ID, a fingerprint or a PIN, checked by the server: user verification
 * is required), as NIST SP 800-63B and the big services treat it. A password alone never passes: an account with
 * only a passkey signs in with the passkey (`login()` refuses its password while the rule covers it).
 */
export function needsTwoStep(u: { is_admin: boolean; totp_enabled: boolean; has_passkey?: boolean }): boolean {
  return !u.totp_enabled && !u.has_passkey && twoStepRuleCovers(u);
}

/** The sharing rules for a new or changed link; throws a 400 the owner can act on. */
export function checkLinkRules(l: { hasPassword: boolean; expiresAt: Date | null; canEdit: boolean; isNew: boolean }): void {
  const p = current.sharing;
  if (!p.publicLinks) throw new HttpError(403, 'Public links are turned off on this server');
  if (l.canEdit && !p.uploadLinks) throw new HttpError(403, 'Links that take uploads are turned off on this server');
  if (p.requirePassword && !l.hasPassword) throw new HttpError(400, 'Links on this server need a password');
  if (p.maxExpiryDays) {
    const latest = Date.now() + p.maxExpiryDays * 86400_000 + 86400_000; // a day's slack: "end of the last day" in any zone
    if (!l.expiresAt) throw new HttpError(400, `Links on this server need an expiry date, at most ${p.maxExpiryDays} days ahead`);
    if (l.expiresAt.getTime() > latest) throw new HttpError(400, `Links on this server expire within ${p.maxExpiryDays} days`);
  }
}

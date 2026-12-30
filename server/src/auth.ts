import { randomBytes, scrypt as scryptCb, timingSafeEqual, createHash, createHmac } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { config } from './config.ts';
import { limits } from './limits.ts';
import { q, one } from './db.ts';
import type { Db } from './db.ts';
import { HttpError, parseCookies, setCookie, clientNet } from './http.ts';
import { verifyTotp, normalizeRecoveryCode } from './totp.ts';
import { assertionCredentialId, verifyAssertion } from './webauthn.ts';
import { logEvent } from './activity.ts';
import { twoStepRuleCovers } from './policy.ts';

export interface User {
  id: string;
  display_name: string;
  email: string;
  is_admin: boolean;
  disabled: boolean;
  quota_bytes: number | null;
  totp_enabled: boolean;
  /** At least one passkey (counts as two-step sign-in under Administration → Security). */
  has_passkey?: boolean;
  notify_shares: boolean;
  /** IANA time zone (link expiry dates from clients that send none). */
  timezone: string | null;
}

const USER_COLS = 'id, display_name, email, is_admin, disabled, quota_bytes, totp_enabled, notify_shares, timezone';
/** The columns of `User` from `users` under the name `t` (written in front of each, qualified: passkeys has an id too). */
const userCols = (t = 'users') => USER_COLS.split(', ').map((c) => `${t}.${c}`).join(', ') +
  `, EXISTS (SELECT 1 FROM passkeys pk WHERE pk.user_id = ${t}.id) AS has_passkey`;
const SESSION_COOKIE = 'cloudy_session';

function scrypt(pw: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scryptCb(pw.normalize('NFKC'), salt, 32, { N: 16384, r: 8, p: 1 }, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  );
}

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64')}$${(await scrypt(pw, salt)).toString('base64')}`;
}

/**
 * For unknown or disabled accounts: the same scrypt work as a real check, so the answer time doesn't tell whether
 * an account exists. (The value is a hash of a random password nobody knows.)
 */
let dummyHash: Promise<string> | undefined;
export async function burnPasswordCheck(pw: string): Promise<false> {
  await verifyPassword(pw, await (dummyHash ??= hashPassword(newToken())));
  return false;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [algo, salt, hash] = stored.split('$');
  if (algo !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = await scrypt(pw, Buffer.from(salt, 'base64'));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const newToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

export function checkPasswordStrength(pw: unknown): string {
  if (typeof pw !== 'string' || pw.length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
  return pw;
}

// ---- brute-force protection (in memory): per client IP, and per account when one is named ----
// The account counter stops guessing from many addresses (passwords, 2FA codes, recovery codes); it is
// looser than the IP one. Anyone can feed it wrong passwords for any username, so it must not be able to shut the
// owner out: a browser that signed in to the account before is counted on its own (`known:`, see knownDevice), and
// so is a signed-in user re-typing the password (`reauth:`, requirePassword). Passkeys never use it either.
type Counter = { n: number; first: number };
const failures = new Map<string, Counter>();
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;
const MAX_ACCOUNT_FAILURES = 30;
/** Names that can be accounts (users.ts USER_ID_RE). Anything else never gets a counter: a "username" of a megabyte
 * would otherwise be kept as a map key for 15 minutes per failed attempt. */
export const ACCOUNT_RE = /^[a-zA-Z0-9._@-]{1,64}$/;

/** `req` null: the account only (a signed-in user re-typing their password, not a stranger). */
function keysFor(req: IncomingMessage | null, account?: string): string[] {
  const keys = req ? [`ip:${clientNet(req)}`] : [];
  if (account && (ACCOUNT_RE.test(account) || /^link:\d{1,18}$/.test(account))) keys.push(`acct:${account.toLowerCase()}`);
  return keys;
}

/** Account counters allow more than the others (`ip:…`, `known:…`, `reauth:…`, `2fa-setup:…`, and `invite:…` for invitation links). */
function limited(key: string): boolean {
  const f = failures.get(key);
  return !!f && Date.now() - f.first < WINDOW_MS && f.n >= (key.startsWith('acct:') ? MAX_ACCOUNT_FAILURES : MAX_FAILURES);
}

function bump(key: string): Counter {
  const now = Date.now();
  if (failures.size > 5000) for (const [k, f] of failures) if (now - f.first >= WINDOW_MS) failures.delete(k);
  const f = failures.get(key);
  if (f && now - f.first < WINDOW_MS) {
    f.n++;
    return f;
  }
  const fresh = { n: 1, first: now };
  failures.set(key, fresh);
  return fresh;
}

/** Whether one of these counters reached its limit with the failure just counted (once per window: an event). */
function justLimited(keys: string[]): string | undefined {
  return keys.find((k) => failures.get(k)?.n === (k.startsWith('acct:') ? MAX_ACCOUNT_FAILURES : MAX_FAILURES));
}

/** A failed sign-in, for Administration → Security (and one more event when it pauses sign-ins from there). */
function failedSignIn(req: IncomingMessage, account: string | undefined, detail: string, keys: string[]): void {
  logEvent({ kind: 'signin.failed', level: 'warning', subject: account ?? null, detail, req });
  const hit = justLimited(keys);
  if (hit) logEvent({ kind: 'signin.paused', level: 'warning', subject: account ?? null, req,
    detail: hit.startsWith('acct:') ? 'Sign-ins to this account paused for 15 minutes' : 'Sign-ins from this address paused for 15 minutes' });
}

export function checkRate(req: IncomingMessage | null, account?: string): void {
  if (keysFor(req, account).some(limited)) throw new HttpError(429, 'Too many failed attempts, try again later');
}

/**
 * One guess (password, two-factor code, link password): checked against the limits and counted as a failure BEFORE
 * the slow check runs, so guesses sent at the same moment cannot all pass the check before the first failure is
 * recorded (they used to: 300 parallel wrong passwords were all tried). `succeeded()` takes the count back.
 */
export function attempt(req: IncomingMessage | null, account?: string): { succeeded(): void } {
  return attemptKeys(keysFor(req, account));
}

/**
 * One guess of an invitation link's token: limited per client address like a sign-in (ten wrong ones in 15 minutes),
 * but on a counter of its own. Sharing the sign-in counter, a household's mistyped passwords would block an invitee on
 * the same network from creating the account, and every wrong link would cost a sign-in attempt (and the reverse).
 */
export function attemptInvitation(req: IncomingMessage): { succeeded(): void } {
  return attemptKeys([`invite:${clientNet(req)}`]);
}

/**
 * One guess of the code that confirms a two-factor setup: ten wrong ones in 15 minutes per account, on a counter of
 * its own. The step had no limit at all; whoever got hold of a signed-in browser in the middle of a setup could try
 * codes until one fitted and end up with a confirmed authenticator and its recovery codes.
 */
export function attemptTotpSetup(userId: string): { succeeded(): void } {
  return attemptKeys([`2fa-setup:${userId.toLowerCase()}`]);
}

function attemptKeys(keys: string[]): { succeeded(): void } {
  if (keys.some(limited)) throw new HttpError(429, 'Too many failed attempts, try again later');
  const counted = keys.map(bump);
  let done = false;
  return {
    succeeded() {
      if (done) return;
      done = true;
      for (const c of counted) if (c.n > 0) c.n--;
    },
  };
}

// ---- server secret for signing link-share cookies ----
let secret: string | undefined;
export async function getSecret(): Promise<string> {
  if (secret) return secret;
  await q(`INSERT INTO settings (key, value) VALUES ('secret', $1) ON CONFLICT DO NOTHING`, [newToken()]);
  secret = (await one<{ value: string }>(`SELECT value FROM settings WHERE key = 'secret'`))!.value;
  return secret;
}

export async function sign(value: string): Promise<string> {
  return createHmac('sha256', await getSecret()).update(value).digest('base64url');
}

// ---- browsers that signed in before ----
/**
 * A cookie every browser sign-in leaves behind (a year, HttpOnly): the account's name, signed with the server secret.
 * It grants nothing by itself. A sign-in that carries it is counted on that account's `known:` counter (ten wrong
 * passwords in 15 minutes) instead of the shared account and address counters, which strangers can fill: with 30
 * wrong passwords per quarter of an hour from a few addresses, anyone could keep an account's owner from signing in
 * at all. A new device can still be held up that way; the owner's own browsers, passkeys and signed-in apps cannot.
 */
const DEVICE_COOKIE = 'cloudy_device';
async function deviceValue(account: string): Promise<string> {
  const id = account.toLowerCase();
  return `${Buffer.from(id).toString('base64url')}.${await sign(`device:${id}`)}`;
}

/**
 * The account a typed name means, out of those with that name in any case. Names are unique whatever their case, so
 * "Sarah" is "sarah" (phone keyboards capitalise the first letter). Accounts made before that rule may differ only in
 * case: then the exact spelling is needed.
 */
export function namedAccount<T extends { id: string }>(rows: T[], id: string): T | undefined {
  return rows.find((r) => r.id === id) ?? (rows.length === 1 ? rows[0] : undefined);
}

async function knownDevice(req: IncomingMessage, account: string): Promise<boolean> {
  const got = Buffer.from(parseCookies(req)[DEVICE_COOKIE] ?? '');
  if (!got.length) return false;
  const want = Buffer.from(await deviceValue(account));
  return got.length === want.length && timingSafeEqual(got, want);
}

// ---- sessions (browser) ----
/**
 * Password login (browser session or device token). Users with two-factor enabled must also
 * send `code`: a 6-digit authenticator code or one of their recovery codes. A missing code is
 * answered with 401 + { twoFactor: true } so clients know to ask for it.
 */
export async function login(req: IncomingMessage, id: string, password: string, code?: string): Promise<User> {
  // A name that cannot be an account is answered like an unknown user (same scrypt time), without a database lookup.
  const known = ACCOUNT_RE.test(id);
  const keys = known && (await knownDevice(req, id)) ? [`known:${id.toLowerCase()}`] : keysFor(req, known ? id : undefined);
  const guess = attemptKeys(keys); // 429 while paused (the pause was recorded as an event when it began)
  const rows = known ? await q<User & { password_hash: string; totp_secret: string | null; totp_last_step: number }>(
    `SELECT ${userCols()}, password_hash, totp_secret, totp_last_step FROM users WHERE lower(id) = lower($1)`,
    [id],
  ) : [];
  const row = namedAccount(rows, id);
  const ok = row && !row.disabled ? await verifyPassword(password, row.password_hash) : await burnPasswordCheck(password);
  if (!row || !ok) {
    // An unknown name is not kept: people sometimes type their password into the username field.
    failedSignIn(req, row?.id, row ? 'Wrong password' : 'No such account', keys);
    throw new HttpError(401, 'Invalid username or password'); // the guess stays counted
  }
  if (row.totp_enabled) {
    try {
      await checkSecondFactor(row, code, guess);
    } catch (e: any) {
      if (e?.data?.twoFactor && (code ?? '').trim()) failedSignIn(req, row.id, 'Wrong two-step code', keys);
      throw e;
    }
  }
  else {
    guess.succeeded();
    // Administration → Security asks for two-step sign-in and the passkey is this account's second step: the
    // password alone is not enough (the web and the apps then offer "Sign in with a passkey").
    if (row.has_passkey && twoStepRuleCovers(row)) {
      logEvent({ kind: 'signin.refused', level: 'warning', actor: row.id, detail: 'password without the passkey (two-step sign-in required)', req });
      throw new HttpError(403, 'Sign in with your passkey: this server asks for two-step sign-in', { passkeyRequired: true });
    }
  }
  const { password_hash: _, totp_secret: _s, totp_last_step: _l, ...user } = row;
  return user;
}

async function checkSecondFactor(
  row: { id: string; totp_secret: string | null; totp_last_step: number },
  code: string | undefined,
  guess: { succeeded(): void },
): Promise<void> {
  const c = (code ?? '').trim();
  if (!c) {
    guess.succeeded(); // right password, the code is asked for next: not a failure
    throw new HttpError(401, 'Enter the code from your authenticator app', { twoFactor: true });
  }
  const digits = c.replace(/\s/g, '');
  if (/^\d{6}$/.test(digits) && row.totp_secret) {
    const step = verifyTotp(row.totp_secret, digits, row.totp_last_step);
    // Conditional update: two parallel logins can't both use the same code.
    if (step !== null && (await one(`UPDATE users SET totp_last_step = $2 WHERE id = $1 AND totp_last_step < $2 RETURNING id`, [row.id, step]))) return guess.succeeded();
  } else if (c.length <= 64) {
    const used = await one(`DELETE FROM recovery_codes WHERE user_id = $1 AND code_hash = $2 RETURNING user_id`,
      [row.id, sha256(normalizeRecoveryCode(c))]);
    if (used) return guess.succeeded();
  }
  throw new HttpError(401, 'Invalid two-factor code', { twoFactor: true }); // the guess stays counted
}

/** WebAuthn user.id for an account: stable per user, but not the username itself. */
export const passkeyUserHandle = (userId: string) => sign(`passkey:${userId}`);

/**
 * Passwordless login with a passkey. The passkey must verify the user (PIN/biometrics), so it
 * counts as two factors and replaces both the password and the authenticator code.
 */
export async function loginWithPasskey(req: IncomingMessage, body: Record<string, unknown>): Promise<User> {
  // No per-account counter here: that one is fed by wrong passwords, which anyone can send for any username, and
  // must not lock the owner out of their passkey too. Passkey guesses count per client address.
  const credentialId = assertionCredentialId(body); // a malformed request is a 400, not a guess
  const guess = attempt(req);
  const key = await one<{ id: string; user_id: string; public_key: Buffer; alg: number; sign_count: string }>(
    `SELECT p.id, p.user_id, p.public_key, p.alg, p.sign_count FROM passkeys p JOIN users u ON u.id = p.user_id
      WHERE p.credential_id = $1 AND NOT u.disabled`,
    [credentialId],
  );
  if (!key) throw new HttpError(401, 'This passkey is not registered with Cloudy');
  const count = verifyAssertion(req, {
    publicKey: key.public_key, alg: key.alg, signCount: Number(key.sign_count), userHandle: await passkeyUserHandle(key.user_id),
  }, body);
  guess.succeeded(); // a valid signature is never a guess
  // Conditional update: a replayed or parallel assertion with the same counter loses.
  const used = await one(
    `UPDATE passkeys SET sign_count = $2, last_used_at = now() WHERE id = $1 AND ($2 = 0 OR sign_count < $2) RETURNING id`,
    [key.id, count],
  );
  if (!used) throw new HttpError(401, 'Passkey signature was already used');
  return (await one<User>(`SELECT ${userCols()} FROM users WHERE id = $1`, [key.user_id]))!;
}

/** An account by its name (also a disabled one). */
export async function getUser(id: string): Promise<User | undefined> {
  return one<User>(`SELECT ${userCols()} FROM users WHERE id = $1`, [id]);
}

export async function createSession(req: IncomingMessage, res: ServerResponse, userId: string): Promise<void> {
  const token = newToken();
  await q(
    `INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))`,
    [sha256(token), userId, limits().sessionDays],
  );
  setCookie(req, res, SESSION_COOKIE, token, limits().sessionDays * 86400);
  setCookie(req, res, DEVICE_COOKIE, await deviceValue(userId), 365 * 86400);
}

/** Signs the user out everywhere except the browser making this request (after a password change). */
export async function dropOtherSessions(req: IncomingMessage, userId: string): Promise<void> {
  const token = parseCookies(req)[SESSION_COOKIE];
  await q(`DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2`, [userId, token ? sha256(token) : '']);
}

/**
 * The signed-in user's password, before a sensitive change. Counted on a counter of its own (ten wrong ones in 15
 * minutes): the per-address counter also takes wrong guesses from other devices on the same network, and the
 * account's sign-in counter those of strangers, who could otherwise keep a signed-in owner from changing the
 * password, the email address, two-factor sign-in or passkeys. Only someone signed in as this user gets here.
 */
export async function requirePassword(_req: IncomingMessage, userId: string, password: unknown, message = 'Wrong password'): Promise<void> {
  const guess = attemptKeys([`reauth:${userId.toLowerCase()}`]);
  const row = await one<{ password_hash: string }>(`SELECT password_hash FROM users WHERE id = $1`, [userId]);
  if (!row || !(await verifyPassword(String(password ?? ''), row.password_hash))) throw new HttpError(403, message);
  guess.succeeded();
}

export async function destroySession(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (token) await q(`DELETE FROM sessions WHERE token_hash = $1`, [sha256(token)]);
  setCookie(req, res, SESSION_COOKIE, '', 0);
}

export async function sessionUser(req: IncomingMessage): Promise<User | null> {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return null;
  const u = await one<User & { seen_stale: boolean }>(
    `SELECT ${userCols('u')}, ${SEEN_STALE}
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND NOT u.disabled`,
    [sha256(token)],
  );
  if (!u) return null;
  const { seen_stale, ...user } = u;
  if (seen_stale) await markSeen(user.id);
  return user;
}

// ---- Bearer tokens (native mobile apps) ----
// Device tokens live in `app_passwords`: listed and revocable under Devices.

export function bearerToken(req: IncomingMessage): string | null {
  const h = req.headers.authorization ?? '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : null;
}

/** How exact "last used" of a device (and "last active" of an account) is: it is written at most this often. */
const LAST_USED_STEP = `interval '5 minutes'`;
const SEEN_STALE = `(u.last_seen_at IS NULL OR u.last_seen_at < now() - interval '5 minutes') AS seen_stale`;

/** Administration → Users "Last active". */
async function markSeen(userId: string): Promise<void> {
  await q(`UPDATE users SET last_seen_at = now() WHERE id = $1 AND (last_seen_at IS NULL OR last_seen_at < now() - ${LAST_USED_STEP})`, [userId]);
}

export async function bearerUser(req: IncomingMessage): Promise<User | null> {
  const token = bearerToken(req);
  if (!token) return null;
  // Read first; "last used" is only written when it is more than five minutes old. It used to be written by every
  // request: a database commit each time, and the requests of one device waited for each other's row lock (a sync
  // client lists hundreds of folders in parallel).
  const row = await one<User & { token_id: number; stale: boolean; seen_stale: boolean }>(
    `SELECT ${userCols('u')}, a.id AS token_id, ${SEEN_STALE},
            (a.last_used_at IS NULL OR a.last_used_at < now() - ${LAST_USED_STEP}) AS stale
       FROM app_passwords a JOIN users u ON u.id = a.user_id
      WHERE a.token_hash = $1 AND NOT u.disabled`,
    [sha256(token)],
  );
  if (!row) return null;
  const { token_id, stale, seen_stale, ...user } = row;
  if (seen_stale) await markSeen(user.id);
  if (stale) {
    await q(`UPDATE app_passwords SET last_used_at = now() WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - ${LAST_USED_STEP})`, [token_id]);
  }
  return user;
}

/**
 * Whether the request's sign-in (device token or browser session) still stands for this user, asked inside a
 * transaction (`db`): signed out or disabled since the request began is a 401.
 */
export async function assertSignedIn(req: IncomingMessage, userId: string, db: Db): Promise<void> {
  const bearer = bearerToken(req);
  const cookie = parseCookies(req)[SESSION_COOKIE];
  const ok = await one(
    `SELECT 1 FROM users u WHERE u.id = $1 AND NOT u.disabled
        AND (EXISTS (SELECT 1 FROM app_passwords a WHERE a.user_id = u.id AND a.token_hash = $2)
          OR EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = u.id AND s.token_hash = $3 AND s.expires_at > now()))`,
    [userId, bearer ? sha256(bearer) : '', cookie ? sha256(cookie) : ''],
    db,
  );
  if (!ok) throw new HttpError(401, 'Not logged in');
}

/**
 * Hourly: signs out devices that have not connected for the number of days set under Administration → Limits
 * (0 = never). A device that never connected after signing in counts from its sign-in. Device tokens used to be
 * valid for good, also on a phone lost a year ago.
 */
export async function expireDevices(): Promise<number> {
  const days = limits().deviceDays;
  if (!days) return 0;
  const gone = await q<{ user_id: string; name: string }>(
    `DELETE FROM app_passwords WHERE COALESCE(last_used_at, created_at) < now() - make_interval(days => $1) RETURNING user_id, name`, [days]);
  for (const d of gone) logEvent({ kind: 'device.expired', subject: d.user_id, detail: `${d.name.replace(/^App: /, '')} · not used for ${days} days` });
  return gone.length;
}

export async function createAppToken(userId: string, name: string): Promise<string> {
  const token = [newToken(6), newToken(6), newToken(6)].join('-');
  await q(`INSERT INTO app_passwords (user_id, name, token_hash) VALUES ($1, $2, $3)`, [userId, name, sha256(token)]);
  return token;
}

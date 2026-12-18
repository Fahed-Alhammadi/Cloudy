// Passkeys: passwordless browser login and per-user passkey management.
import type { Router, Ctx } from '../http.ts';
import { json, noContent, readJson, numId, HttpError, clientNet } from '../http.ts';
import { createHash, timingSafeEqual } from 'node:crypto';
import { q, one } from '../db.ts';
import { loginWithPasskey, createSession, passkeyUserHandle, requirePassword, newToken, getUser, createAppToken } from '../auth.ts';
import { needsTwoStep } from '../policy.ts';
import { rootOf } from '../files.ts';
import type { User } from '../auth.ts';
import { userJson } from '../users.ts';
import { ALGORITHMS, newChallenge, relyingParty, verifyRegistration } from '../webauthn.ts';
import { logEvent } from '../activity.ts';
import { browserName } from './account.ts';

type Authed = (ctx: Ctx, user: User) => Promise<void>;

const TRANSPORTS = new Set(['usb', 'nfc', 'ble', 'internal', 'hybrid', 'smart-card']);

// Sign-in challenges are kept in memory (10,000 at most, oldest dropped first): one client asking for thousands would
// push out everyone else's and break their passkey sign-in. 120 a minute per address (an IPv6 /64): the login page asks on every render for autofill, and an office
// behind one NAT address opens it often.
const optionRequests = new Map<string, number[]>();
function allowOptions(key: string): boolean {
  const now = Date.now();
  const recent = (optionRequests.get(key) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= 120) return false;
  recent.push(now);
  optionRequests.set(key, recent);
  if (optionRequests.size > 10_000) optionRequests.clear();
  return true;
}

// ---- Passkey sign-in for the phone apps (server 2.7+)
// iOS and Android let an app use passkeys only for web addresses written into the app itself, which a self-hosted server
// can't be. So the app opens /app-signin of the server in the system's sign-in sheet (ASWebAuthenticationSession,
// Custom Tabs), the person signs in there with the passkey, and the page hands the app a one-time code through the
// app's own address (io.cloudy.app://signin?code=…). The app swaps it for a device token with POST /api/auth/code. The
// code is bound to a PKCE challenge (RFC 7636, S256) the app made: only the app that started the sign-in holds the
// verifier, so a code caught by another app on the phone is useless. Codes live 2 minutes, in memory, once.
interface AppCode { userId: string; challenge: string; device: string; expires: number }
const appCodes = new Map<string, AppCode>();
const APP_CODE_MS = 120_000;
const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/; // base64url SHA-256
const VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/; // RFC 7636 §4.1

function dropOldCodes(): void {
  const now = Date.now();
  for (const [k, v] of appCodes) if (v.expires < now) appCodes.delete(k);
  while (appCodes.size > 1000) appCodes.delete(appCodes.keys().next().value!);
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function registerPasskeys(r: Router, authed: (h: Authed) => (ctx: Ctx) => Promise<void>) {
  // Sign-in: options for navigator.credentials.get(). No allowCredentials — the browser offers
  // the passkeys it has for this site (discoverable credentials), so no username is needed.
  r.post('/api/passkeys/login/options', async ({ req, res }) => {
    if (!allowOptions(clientNet(req))) throw new HttpError(429, 'Too many requests, try again later');
    json(res, { challenge: newChallenge(null), rpId: relyingParty(req).id, userVerification: 'required', timeout: 300_000 });
  });

  r.post('/api/passkeys/login', async ({ req, res }) => {
    const user = await loginWithPasskey(req, await readJson(req));
    await createSession(req, res, user.id);
    logEvent({ kind: 'signin', actor: user.id, detail: `Web · passkey · ${browserName(req.headers['user-agent'])}`, req });
    json(res, await userJson(user));
  });

  // The app sign-in page: the passkey is checked like a browser sign-in, but no browser session is made: the answer
  // is a one-time code for the app that opened the page.
  r.post('/api/passkeys/app', async ({ req, res }) => {
    const b = await readJson(req);
    const challenge = String(b.codeChallenge ?? '');
    if (!CHALLENGE_RE.test(challenge)) throw new HttpError(400, 'This sign-in link is not valid. Start again from the Cloudy app.');
    const user = await loginWithPasskey(req, b);
    dropOldCodes();
    // At most a few open sign-ins per account: one account can't push everyone else's out of the 1,000 kept.
    const open = [...appCodes].filter(([, v]) => v.userId === user.id);
    for (const [k] of open.slice(0, Math.max(0, open.length - 4))) appCodes.delete(k);
    const code = newToken(32);
    const device = String(b.device ?? '').trim().slice(0, 60) || 'Mobile device';
    appCodes.set(code, { userId: user.id, challenge, device, expires: Date.now() + APP_CODE_MS });
    json(res, { code });
  });

  // The app swaps the code (+ the PKCE verifier) for a device token: same answer as POST /api/auth/token.
  r.post('/api/auth/code', async ({ req, res }) => {
    const b = await readJson(req, 16 * 1024);
    const code = String(b.code ?? '');
    const entry = appCodes.get(code);
    appCodes.delete(code); // once, also after a wrong verifier
    const verifier = String(b.verifier ?? '');
    if (!entry || entry.expires < Date.now() || !VERIFIER_RE.test(verifier)
      || !sameText(createHash('sha256').update(verifier).digest('base64url'), entry.challenge)) {
      throw new HttpError(400, 'This sign-in has expired. Try again.');
    }
    const user = await getUser(entry.userId);
    if (!user || user.disabled) throw new HttpError(401, 'Invalid username or password');
    if (needsTwoStep(user)) throw new HttpError(403, 'Set up two-step verification on the web first', { twoStepRequired: true });
    const device = String(b.deviceName ?? '').trim().slice(0, 60) || entry.device;
    logEvent({ kind: 'signin', actor: user.id, detail: `App · ${device} · passkey`, req });
    const token = await createAppToken(user.id, `App: ${device}`);
    json(res, { token, user: { ...(await userJson(user)), rootId: (await rootOf(user.id)).id } }, 201);
  });

  // Registration: options for navigator.credentials.create(); adding a sign-in method needs the password.
  r.post('/api/me/passkeys/options', authed(async ({ req, res }, user) => {
    await requirePassword(req, user.id, (await readJson(req)).password);
    const existing = await q<{ credential_id: string; transports: string[] }>(
      `SELECT credential_id, transports FROM passkeys WHERE user_id = $1`, [user.id]);
    const rp = relyingParty(req);
    json(res, {
      challenge: newChallenge(user.id),
      rp: { id: rp.id, name: 'Cloudy' },
      user: { id: await passkeyUserHandle(user.id), name: user.id, displayName: user.display_name || user.id },
      pubKeyCredParams: ALGORITHMS.map((alg) => ({ type: 'public-key', alg })),
      excludeCredentials: existing.map((c) => ({ type: 'public-key', id: c.credential_id, transports: c.transports })),
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      attestation: 'none',
      timeout: 300_000,
    });
  }));

  r.post('/api/me/passkeys', authed(async ({ req, res }, user) => {
    const b = await readJson(req);
    const cred = verifyRegistration(req, user.id, b);
    const name = String(b.name ?? '').trim().slice(0, 60) || 'Passkey';
    const transports = Array.isArray(b.transports) ? b.transports.filter((t: unknown) => TRANSPORTS.has(String(t))).map(String) : [];
    const row = await one<{ id: string }>(
      `INSERT INTO passkeys (user_id, credential_id, public_key, alg, sign_count, transports, name)
       VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (credential_id) DO NOTHING RETURNING id`,
      [user.id, cred.credentialId, cred.publicKey, cred.alg, cred.signCount, transports, name]);
    if (!row) throw new HttpError(409, 'This passkey is already registered');
    logEvent({ kind: 'passkey.added', actor: user.id, detail: name, req });
    json(res, { id: row.id, name }, 201);
  }));

  r.get('/api/me/passkeys', authed(async ({ res }, user) => {
    json(res, await q(`SELECT id, name, created_at AS "createdAt", last_used_at AS "lastUsedAt"
                         FROM passkeys WHERE user_id = $1 ORDER BY created_at DESC`, [user.id]));
  }));

  r.patch('/api/me/passkeys/:id', authed(async ({ req, res, params }, user) => {
    const name = String((await readJson(req)).name ?? '').trim().slice(0, 60);
    if (!name) throw new HttpError(400, 'Name is required');
    await q(`UPDATE passkeys SET name = $3 WHERE id = $1 AND user_id = $2`, [numId(params.id), user.id, name]);
    noContent(res);
  }));

  // Removing a sign-in method needs the password too, as adding one does: a browser left signed in must not be enough
  // to take away the owner's passkey (body {"password": …}; only the web app removes passkeys).
  r.delete('/api/me/passkeys/:id', authed(async ({ req, res, params }, user) => {
    await requirePassword(req, user.id, (await readJson(req)).password);
    await q(`DELETE FROM passkeys WHERE id = $1 AND user_id = $2`, [numId(params.id), user.id]);
    noContent(res);
  }));
}

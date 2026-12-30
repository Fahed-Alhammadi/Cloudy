// Outgoing email: SMTP settings (Administration → Email), password reset by email, and notifications
// (something was shared with you, your password was changed). Mail is sent in the background; a
// failure is logged and never fails the request that caused it.
import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import type { IncomingMessage } from 'node:http';
import type { Router, Ctx } from './http.ts';
import { json, noContent, readJson, HttpError, publicOrigin, clientIp, clientNet } from './http.ts';
import { config } from './config.ts';
import { q, one } from './db.ts';
import type { User } from './auth.ts';
import { hashPassword, checkPasswordStrength, newToken, sha256, requirePassword, namedAccount } from './auth.ts';
import { twoStepRuleCovers } from './policy.ts';
import { mailText } from './mailtext.ts';
import { logEvent } from './activity.ts';

type Authed = (ctx: Ctx, user: User) => Promise<void>;
type Wrap = (h: Authed) => (ctx: Ctx) => Promise<void>;

export interface MailConfig {
  host: string;
  port: number;
  /** 'tls' = implicit TLS (usually 465), 'starttls' = upgrade (587), 'none' = plain (local relays only). */
  security: 'tls' | 'starttls' | 'none';
  user: string;
  password: string;
  fromName: string;
  fromEmail: string;
  /** Address of the web app as the admin opened it when saving these settings (used for links in emails). */
  origin?: string;
}

const RESET_MINUTES = 60;
// Never in an address: spaces, control characters, invisible marks (zero-width, text direction) and punctuation with a meaning of its own.
const NOT_IN_EMAIL = String.raw`\s\p{Cc}\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069@<>()[\]\\",;:`;
const EMAIL_PATTERN = new RegExp(String.raw`^(?!\.)[^${NOT_IN_EMAIL}]+@(?:[^${NOT_IN_EMAIL}.]+\.)+[^${NOT_IN_EMAIL}.]+$`, 'u');
/**
 * An email address (at most 254 characters). Linear: the old pattern backtracked for minutes on a long run of dots.
 * It accepts nothing that nodemailer refuses to send to (a test compares them). nodemailer reads look-alikes such as a
 * full-width "@" or "." as the plain character, so they are read that way here too.
 */
export const validEmail = (s: string) => s.length <= 254 && EMAIL_PATTERN.test(s.normalize('NFKC').replaceAll('\u3002', '.'));
/** Whether an account may get this address. The one it has stays usable: the profile sends it along with every save. */
export const mayUseEmail = (next: string, current: string) => !next || next === current || validEmail(next);

/**
 * Origin for links in emails. The Host header of an unauthenticated request (password reset) must not decide
 * it: an attacker could request a reset for someone else with `Host: evil.example` and the victim would get a
 * genuine Cloudy email pointing at the attacker's site. So only PUBLIC_URL counts, or the address the admin
 * used when saving the email settings. Returns null when neither is known.
 */
export async function mailOrigin(): Promise<string | null> {
  if (config.publicUrl) return new URL(config.publicUrl).origin;
  return (await mailConfig())?.origin || null;
}

// ---------------------------------------------------------------- settings

let cached: MailConfig | null | undefined;
let transport: { key: string; t: Transporter } | null = null;

export async function mailConfig(): Promise<MailConfig | null> {
  if (cached !== undefined) return cached;
  const row = await one<{ value: string }>(`SELECT value FROM settings WHERE key = 'smtp'`);
  cached = row ? (JSON.parse(row.value) as MailConfig) : null;
  return cached;
}

export const mailEnabled = async () => !!(await mailConfig())?.host;

async function saveConfig(c: MailConfig | null): Promise<void> {
  if (c) await q(`INSERT INTO settings (key, value) VALUES ('smtp', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [JSON.stringify(c)]);
  else await q(`DELETE FROM settings WHERE key = 'smtp'`);
  cached = c;
  transport = null;
}

function transporter(c: MailConfig): Transporter {
  const key = JSON.stringify(c);
  if (transport?.key !== key) {
    transport = {
      key,
      t: nodemailer.createTransport({
        host: c.host,
        port: c.port,
        secure: c.security === 'tls',
        requireTLS: c.security === 'starttls',
        ignoreTLS: c.security === 'none',
        auth: c.user ? { user: c.user, pass: c.password } : undefined,
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        socketTimeout: 30_000,
      }),
    };
  }
  return transport.t;
}

// ---------------------------------------------------------------- sending

interface Message { to: string; subject: string; text: string; action?: { label: string; url: string } }

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// The web app's look (1.20): the name on the night-sky blue of the logo, the text on white, one blue button.
function html(m: Message): string {
  const paras = m.text.split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px;line-height:1.55">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('');
  const button = m.action
    ? `<p style="margin:24px 0 8px"><a href="${escapeHtml(m.action.url)}" style="background:#0a55c4;color:#ffffff;padding:12px 20px;border-radius:10px;text-decoration:none;display:inline-block;font-weight:600">${escapeHtml(m.action.label)}</a></p>`
    : '';
  return `<!doctype html><html lang="en" dir="ltr"><body style="margin:0;background:#f5f8fd;font-family:'IBM Plex Sans',-apple-system,'Segoe UI',Roboto,Arial,sans-serif;color:#0b1b36">
<div style="max-width:520px;margin:24px auto;background:#ffffff;border:1px solid #d7e1ef;border-radius:16px;overflow:hidden">
<div style="background:#062b66;color:#ffffff;padding:18px 28px;font-weight:600;font-size:18px">Cloudy</div>
<div style="padding:26px 28px 18px;font-size:15px">${paras}${button}</div></div></body></html>`;
}

/** The last email sent or tried, for Administration → Overview (in memory: since the server started). */
let lastMail: { at: string; ok: boolean; error?: string } | null = null;
export const mailStatus = () => lastMail;

/** Sends now and throws on failure (used by "Send test email"). */
export async function sendMailNow(m: Message): Promise<void> {
  const c = await mailConfig();
  if (!c?.host) throw new HttpError(400, 'Email is not set up');
  const text = m.action ? `${m.text}\n\n${m.action.label}: ${m.action.url}` : m.text;
  try {
    await transporter(c).sendMail({
      from: { name: c.fromName || 'Cloudy', address: c.fromEmail },
      to: m.to,
      subject: m.subject,
      text,
      html: html(m),
    });
    lastMail = { at: new Date().toISOString(), ok: true };
  } catch (e: any) {
    lastMail = { at: new Date().toISOString(), ok: false, error: String(e?.message ?? e).slice(0, 300) };
    throw e;
  }
}

/** Sends in the background; failures are logged. Does nothing when email isn't set up. */
export function sendMail(m: Message): void {
  void (async () => {
    if (!(await mailEnabled())) return;
    await sendMailNow(m);
  })().catch((e) => console.error(`mail to ${m.to} failed:`, e.message));
}

// ---------------------------------------------------------------- notifications

// Share notices are limited, in memory: one per sharer, recipient and item an hour, and sixty per sharer an hour.
// Sharing an item and taking the share back in a loop used to send the other person an email each time, without end,
// from the server's own address. A group share counts once, whatever the number of members.
const NOTICE_WINDOW_MS = 3600_000;
const NOTICES_PER_SHARER = 60;
const lastNotice = new Map<string, number>();
const sharerNotices = new Map<string, number[]>();

/** Whether this share may be announced by email now; counts it when it may. `recipient`: "user:<id>" or "group:<id>". */
export function allowShareNotice(sharer: string, recipient: string, nodeId: number, now = Date.now()): boolean {
  const key = `${sharer}\n${recipient}\n${nodeId}`;
  if (now - (lastNotice.get(key) ?? -Infinity) < NOTICE_WINDOW_MS) return false;
  const recent = (sharerNotices.get(sharer) ?? []).filter((t) => now - t < NOTICE_WINDOW_MS);
  if (recent.length >= NOTICES_PER_SHARER) return false;
  recent.push(now);
  sharerNotices.set(sharer, recent);
  lastNotice.set(key, now);
  // Entries are only made for notices that were allowed (sixty an hour per sharer); expired ones go once there are many.
  if (lastNotice.size > 5000) for (const [k, t] of lastNotice) if (now - t >= NOTICE_WINDOW_MS) lastNotice.delete(k);
  if (sharerNotices.size > 5000) for (const [k, ts] of sharerNotices) if (now - ts[ts.length - 1] >= NOTICE_WINDOW_MS) sharerNotices.delete(k);
  return true;
}

/** Something was shared with a user or a group: tell each recipient who wants to know. */
export async function notifyShare(req: IncomingMessage, sharer: User, nodeId: number, type: string, shareWith: string): Promise<void> {
  if (!(await mailEnabled())) return;
  const node = await one<{ name: string; is_dir: boolean }>(`SELECT name, is_dir FROM nodes WHERE id = $1`, [nodeId]);
  if (!node) return;
  const recipients = await q<{ email: string; display_name: string }>(
    type === 'group'
      ? `SELECT u.email, u.display_name FROM group_members m JOIN users u ON u.id = m.user_id
          WHERE m.group_id = $1 AND u.id <> $2 AND NOT u.disabled AND u.notify_shares AND u.email <> ''`
      : `SELECT email, display_name FROM users WHERE id = $1 AND id <> $2 AND NOT disabled AND notify_shares AND email <> ''`,
    [shareWith, sharer.id],
  );
  // After the lookup: a share nobody is told about (no address, notices turned off) uses up nothing.
  if (!recipients.length || !allowShareNotice(sharer.id, `${type}:${shareWith}`, nodeId)) return;
  const who = sharer.display_name || sharer.id;
  for (const r of recipients) {
    const vars = { who, name: node.name, user: r.display_name || '', group: type === 'group' ? mailText('shareGroup', { group: shareWith }) : '' };
    sendMail({
      to: r.email,
      subject: mailText('shareSubject', vars),
      text: mailText(node.is_dir ? 'shareFolder' : 'shareFile', vars),
      action: { label: mailText('open'), url: `${(await mailOrigin()) ?? publicOrigin(req)}/shared-in` },
    });
  }
}

/** Security notice after a password change or reset. */
export async function notifyPasswordChanged(req: IncomingMessage, userId: string): Promise<void> {
  const u = await one<{ email: string; display_name: string }>(
    `SELECT email, display_name FROM users WHERE id = $1`, [userId]);
  if (!u?.email) return;
  sendMail({
    to: u.email,
    subject: mailText('pwSubject'),
    text: mailText('pwText', { user: u.display_name || userId, id: userId, ip: clientIp(req) }),
    action: { label: mailText('open'), url: (await mailOrigin()) ?? publicOrigin(req) },
  });
}

/** Security notice to the OLD address after the account's email changed (a stolen session can't redirect resets quietly). */
export function notifyEmailChanged(req: IncomingMessage, user: User, oldEmail: string, newEmail: string): void {
  if (!oldEmail) return;
  void (async () => sendMail({
    to: oldEmail,
    subject: mailText('emailSubject'),
    text: mailText('emailText', { user: user.display_name || user.id, id: user.id, email: newEmail || '—', ip: clientIp(req) }),
    action: { label: mailText('open'), url: (await mailOrigin()) ?? publicOrigin(req) },
  }))().catch((e) => console.error('email change notice failed:', e.message));
}

// ---------------------------------------------------------------- password reset

// Keeps the reset endpoint from being used to flood inboxes: per IP and per account.
const resetRequests = new Map<string, number[]>();
function allowReset(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const recent = (resetRequests.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) return false;
  recent.push(now);
  resetRequests.set(key, recent);
  if (resetRequests.size > 10_000) {
    // Only what has run out goes: clearing the whole map (as before) also reset every account's three-an-hour cap,
    // so many addresses could flood one inbox. Still too many: addresses' counters go, never accounts' (those are
    // bounded by the number of accounts).
    for (const [k, times] of resetRequests) if (!times.some((t) => now - t < windowMs)) resetRequests.delete(k);
    for (const k of resetRequests.keys()) {
      if (resetRequests.size <= 10_000) break;
      if (k.startsWith('ip:')) resetRequests.delete(k);
    }
  }
  return true;
}

export async function expirePasswordResets(): Promise<void> {
  await q(`DELETE FROM password_resets WHERE expires_at < now()`);
}

export function registerMail(r: Router, authed: Wrap, admin: Wrap) {
  // What the login page offers (no account information).
  r.get('/api/auth/options', async ({ res }) => {
    // appPasskeys: the phone apps may offer "Sign in with a passkey" (/app-signin + POST /api/auth/code, server 2.7+).
    json(res, { passwordReset: await mailEnabled(), appPasskeys: true });
  });

  // Step 1: always answers 204, whether or not the account exists, so it can't be used to find accounts.
  r.post('/api/auth/forgot', async ({ req, res }) => {
    const login = String((await readJson(req, 64 * 1024)).login ?? '').trim().slice(0, 254);
    if (!login || !(await mailEnabled())) return noContent(res);
    if (!allowReset(`ip:${clientNet(req)}`, 5, 3600_000)) throw new HttpError(429, 'Too many requests, try again later');
    const origin = await mailOrigin();
    if (!origin) {
      console.warn('Password reset requested but neither PUBLIC_URL nor the email settings know the address of this server: set PUBLIC_URL or save the email settings again.');
      return noContent(res);
    }
    // The username first; otherwise every account using that address (a family may share one) gets its own link.
    // The name as at sign-in, in any case ("Sarah" is "sarah"): it used to be asked for exactly, and nothing told the person.
    const named = namedAccount(await q<{ id: string; email: string; display_name: string; disabled: boolean }>(
      `SELECT id, email, display_name, disabled FROM users WHERE lower(id) = lower($1)`, [login]), login);
    const byId = named && !named.disabled && named.email ? [named] : [];
    const matches = byId.length ? byId : await q<{ id: string; email: string; display_name: string }>(
      `SELECT id, email, display_name FROM users WHERE lower(email) = lower($1) AND NOT disabled ORDER BY id LIMIT 5`, [login]);
    for (const u of matches) {
      if (!allowReset(`user:${u.id}`, 3, 3600_000)) continue;
      const token = newToken(32);
      await q(`DELETE FROM password_resets WHERE user_id = $1`, [u.id]);
      await q(`INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(mins => $3))`,
        [sha256(token), u.id, RESET_MINUTES]);
      sendMail({
        to: u.email,
        subject: mailText('resetSubject'),
        text: mailText('resetText', { user: u.display_name || u.id, id: u.id, minutes: RESET_MINUTES }),
        // The token rides in the fragment: browsers never send it, so it stays out of reverse proxies' access logs.
        // The page reads it and shows a plain /reset address.
        action: { label: mailText('resetAction'), url: `${origin}/reset#${token}` },
      });
    }
    noContent(res);
  });

  // Step 2: the link's token + a new password. Signs the account out everywhere.
  r.post('/api/auth/reset', async ({ req, res }) => {
    const b = await readJson(req, 64 * 1024);
    const password = checkPasswordStrength(b.password);
    const row = await one<{ user_id: string }>(
      `DELETE FROM password_resets r USING users u
        WHERE r.token_hash = $1 AND r.expires_at > now() AND u.id = r.user_id AND NOT u.disabled RETURNING r.user_id`, [sha256(String(b.token ?? ''))]);
    if (!row) throw new HttpError(400, 'This reset link is invalid or has expired. Ask for a new one.');
    await q(`UPDATE users SET password_hash = $2 WHERE id = $1`, [row.user_id, await hashPassword(password)]);
    await q(`DELETE FROM sessions WHERE user_id = $1`, [row.user_id]);
    // Device tokens: whoever had the account (the reason for a reset) loses those too.
    await q(`DELETE FROM app_passwords WHERE user_id = $1`, [row.user_id]);
    // And passkeys: whoever had the password could have added one, and a passkey signs in without the password.
    // Except when a passkey is this account's two-step sign-in (Administration → Security requires it and there is no
    // authenticator app): then the new password still needs the passkey, as an authenticator app stays after a reset.
    // Deleting them would let the mailbox alone take the account. A lost passkey is removed by an administrator.
    const who = await one<{ is_admin: boolean; totp_enabled: boolean }>(`SELECT is_admin, totp_enabled FROM users WHERE id = $1`, [row.user_id]);
    if (!who || who.totp_enabled || !twoStepRuleCovers(who)) await q(`DELETE FROM passkeys WHERE user_id = $1`, [row.user_id]);
    await notifyPasswordChanged(req, row.user_id);
    noContent(res);
  });

  // ---- administration
  r.get('/api/admin/mail', admin(async ({ res }) => {
    const c = await mailConfig();
    json(res, c ? { ...c, password: undefined, hasPassword: !!c.password } : null);
  }));

  // Empty host turns email off. An empty password keeps the stored one (it is never sent back).
  // Confirmed with the administrator's own password (`adminPassword`): password reset links go out through this
  // server and carry the address saved here, so whoever may change it can read everyone's reset link.
  r.put('/api/admin/mail', admin(async ({ req, res }, me) => {
    const b = await readJson(req);
    const host = String(b.host ?? '').trim();
    if (!host) {
      await requirePassword(req, me.id, b.adminPassword);
      await saveConfig(null);
      logEvent({ kind: 'admin.mail', actor: me.id, detail: 'turned email off', req });
      return noContent(res);
    }
    const security = ['tls', 'starttls', 'none'].includes(b.security) ? b.security : 'starttls';
    const port = Number(b.port) || (security === 'tls' ? 465 : 587);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new HttpError(400, 'Invalid port');
    const fromEmail = String(b.fromEmail ?? '').trim();
    if (!validEmail(fromEmail)) throw new HttpError(400, 'Enter the sender address (From email)');
    await requirePassword(req, me.id, b.adminPassword); // after the checks above: a form with a mistake is not a wrong password
    const prev = await mailConfig();
    await saveConfig({
      host, port, security,
      user: String(b.user ?? '').trim(),
      password: typeof b.password === 'string' && b.password ? b.password : (b.clearPassword ? '' : prev?.password ?? ''),
      fromName: String(b.fromName ?? '').trim().slice(0, 80) || 'Cloudy',
      fromEmail,
      origin: publicOrigin(req), // the admin's own request: a trustworthy address for links in emails
    });
    logEvent({ kind: 'admin.mail', actor: me.id, detail: host, req });
    noContent(res);
  }));

  r.post('/api/admin/mail/test', admin(async ({ req, res }, me) => {
    const to = String((await readJson(req)).to ?? '').trim() || me.email;
    if (!validEmail(to)) throw new HttpError(400, 'Enter an address to send the test to (or add an email to your profile)');
    try {
      await sendMailNow({
        to,
        subject: mailText('testSubject'),
        text: mailText('testText'),
        action: { label: mailText('open'), url: publicOrigin(req) },
      });
    } catch (e: any) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(502, `Sending failed: ${e.message}`);
    }
    json(res, { to });
  }));
}

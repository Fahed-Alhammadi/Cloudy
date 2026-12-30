// Administration pages that only read or set server-wide things: Overview, Storage, Sharing, Devices, Security,
// Jobs, Logs and Updates (users, groups, email and limits have their own modules). Every route is for administrators
// only (the `admin` wrapper answers anyone else with 403).
import { statfs, readdir, lstat } from 'node:fs/promises';
import path from 'node:path';
import type { Router, Ctx } from './http.ts';
import { json, noContent, readJson, numId, HttpError } from './http.ts';
import { config } from './config.ts';
import { q, one } from './db.ts';
import type { User } from './auth.ts';
import { requirePassword } from './auth.ts';
import { limits } from './limits.ts';
import { mailConfig, mailStatus } from './mail.ts';
import { logEvent, logLines, logCounts } from './activity.ts';
import { sharingPolicy, securityPolicy, updatePolicy, savePolicy } from './policy.ts';
import { jobList, runJob, failedJobs } from './jobs.ts';
import { metrics } from './metrics.ts';
import { deleteShare } from './api/files.ts';
import { updateState, checkForUpdate, compareVersions, CHANGELOG_URL } from './updates.ts';

type Authed = (ctx: Ctx, user: User) => Promise<void>;
type Wrap = (h: Authed) => (ctx: Ctx) => Promise<void>;

const startedAt = new Date().toISOString();

// ---------------------------------------------------------------- disk and folder sizes

async function disk() {
  try {
    const s = await statfs(config.dataDir);
    if (!s.blocks) return null; // some network storage says nothing
    return { total: s.blocks * s.bsize, free: s.bavail * s.bsize };
  } catch {
    return null;
  }
}

/** Bytes in a folder (all levels); at most 200,000 entries are counted. */
async function folderSize(dir: string): Promise<number> {
  let total = 0, seen = 0;
  const walk = async (d: string): Promise<void> => {
    const entries = await readdir(d, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (++seen > 200_000) return;
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) total += (await lstat(p).catch(() => null))?.size ?? 0;
    }
  };
  await walk(dir);
  return total;
}

let storageCache: { at: number; value: unknown } | null = null;

async function storageReport() {
  if (storageCache && Date.now() - storageCache.at < 60_000) return storageCache.value;
  const [d, byUser, versions, db, thumbs, previews, leftovers, uploads] = await Promise.all([
    disk(),
    q<{ id: string; name: string; quota: number | null; files: number; trash: number; versions: number }>(
      `SELECT u.id, u.display_name AS name, u.quota_bytes AS quota,
              COALESCE((SELECT sum(size) FROM nodes WHERE owner = u.id AND NOT is_dir AND deleted_at IS NULL), 0)::bigint AS files,
              COALESCE((SELECT sum(size) FROM nodes WHERE owner = u.id AND NOT is_dir AND deleted_at IS NOT NULL), 0)::bigint AS trash,
              COALESCE((SELECT sum(v.size) FROM versions v JOIN nodes n ON n.id = v.node_id WHERE n.owner = u.id), 0)::bigint AS versions
         FROM users u ORDER BY u.id`),
    one<{ n: number }>(`SELECT count(*)::int AS n FROM versions`),
    one<{ size: number }>(`SELECT pg_database_size(current_database())::bigint AS size`),
    folderSize(path.join(config.dataDir, 'cache', 'thumbs')),
    folderSize(path.join(config.dataDir, 'cache', 'previews')),
    folderSize(path.join(config.dataDir, 'leftover')),
    folderSize(path.join(config.dataDir, 'uploads')),
  ]);
  const users = byUser.map((u) => ({ ...u, files: Number(u.files), trash: Number(u.trash), versions: Number(u.versions),
    quota: u.quota == null ? null : Number(u.quota), used: Number(u.files) + Number(u.trash) + Number(u.versions) }))
    .sort((a, b) => b.used - a.used);
  const sum = (k: 'files' | 'trash' | 'versions') => users.reduce((n, u) => n + u[k], 0);
  const value = {
    dataDir: config.dataDir,
    disk: d, reserve: limits().diskReserveMb * 1024 * 1024,
    files: sum('files'), trash: sum('trash'), versions: sum('versions'), versionCount: versions?.n ?? 0,
    caches: thumbs + previews, thumbnails: thumbs, previews, leftovers, uploads,
    database: Number(db?.size ?? 0),
    trashDays: limits().trashDays, maxVersions: limits().maxVersions,
    users,
  };
  storageCache = { at: Date.now(), value };
  return value;
}

// ---------------------------------------------------------------- events

const EVENT_COLS = `e.id, e.at, e.kind, e.level, e.actor, ua.display_name AS "actorName", e.subject, us.display_name AS "subjectName", e.detail, e.ip`;
const EVENT_FROM = `FROM audit_events e LEFT JOIN users ua ON ua.id = e.actor LEFT JOIN users us ON us.id = e.subject`;

function eventFilter(url: URL): { where: string; args: unknown[] } {
  const where: string[] = [];
  const args: unknown[] = [];
  const level = url.searchParams.get('level');
  if (level === 'warning' || level === 'info') { args.push(level); where.push(`e.level = $${args.length}`); }
  const kind = url.searchParams.get('kind');
  if (kind === 'signin') where.push(`e.kind LIKE 'signin%'`);
  else if (kind === 'admin') where.push(`e.kind LIKE 'admin.%'`);
  else if (kind === 'account') where.push(`e.kind ~ '^(password|2fa|passkey|device)'`);
  const user = url.searchParams.get('user')?.trim();
  if (user) { args.push(user); where.push(`(e.actor = $${args.length} OR e.subject = $${args.length})`); }
  const days = Number(url.searchParams.get('days'));
  if (Number.isInteger(days) && days > 0 && days <= 90) { args.push(days); where.push(`e.at > now() - make_interval(days => $${args.length})`); }
  const before = Number(url.searchParams.get('before'));
  if (Number.isSafeInteger(before) && before > 0) { args.push(before); where.push(`e.id < $${args.length}`); }
  return { where: where.length ? `WHERE ${where.join(' AND ')}` : '', args };
}

async function recentEvents(limit: number) {
  return q(`SELECT ${EVENT_COLS} ${EVENT_FROM} ORDER BY e.id DESC LIMIT $1`, [limit]);
}

const csvCell = (v: unknown) => {
  const s = v instanceof Date ? v.toISOString() : String(v ?? '');
  // A leading = + - @ would be read as a formula by spreadsheets.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

// ---------------------------------------------------------------- routes

export function registerAdmin(r: Router, admin: Wrap) {
  r.get('/api/admin/overview', admin(async ({ res }) => {
    const [counts, files, db, d, mail, upd, activity] = await Promise.all([
      one<{ total: number; admins: number; disabled: number; active: number; invited: number }>(
        `SELECT count(*)::int AS total, count(*) FILTER (WHERE is_admin)::int AS admins, count(*) FILTER (WHERE disabled)::int AS disabled,
                count(*) FILTER (WHERE last_seen_at > now() - interval '7 days')::int AS active,
                (SELECT count(*)::int FROM invitations WHERE expires_at > now()) AS invited
           FROM users`),
      one<{ files: number; folders: number; bytes: number }>(
        `SELECT count(*) FILTER (WHERE NOT is_dir)::int AS files, count(*) FILTER (WHERE is_dir AND parent_id IS NOT NULL)::int AS folders,
                COALESCE(sum(size) FILTER (WHERE NOT is_dir), 0)::bigint AS bytes
           FROM nodes WHERE deleted_at IS NULL`),
      one<{ version: string; size: number }>(`SELECT current_setting('server_version') AS version, pg_database_size(current_database())::bigint AS size`),
      disk(),
      mailConfig(),
      updateState(),
      recentEvents(5),
    ]);
    const versions = await one<{ bytes: number; trash: number }>(
      `SELECT COALESCE((SELECT sum(size) FROM versions), 0)::bigint AS bytes,
              COALESCE((SELECT sum(size) FROM nodes WHERE NOT is_dir AND deleted_at IS NOT NULL), 0)::bigint AS trash`);
    const reserve = limits().diskReserveMb * 1024 * 1024;
    const sent = mailStatus();
    const failed = failedJobs();
    const problems: string[] = [];
    const lowSpace = !!d && d.free <= reserve;
    if (lowSpace) problems.push('Storage is below the free space to keep: uploads are refused');
    if (failed.length) problems.push(`${failed.length} background job(s) failed in the last 24 hours`);
    if (mail?.host && sent && !sent.ok) problems.push('The last email could not be sent');
    json(res, {
      version: config.version, startedAt, health: problems.length ? 'warning' : 'healthy', problems,
      storage: { used: Number(files?.bytes ?? 0) + Number(versions?.bytes ?? 0) + Number(versions?.trash ?? 0), disk: d, reserve, dataDir: config.dataDir },
      users: counts, files: { files: files?.files ?? 0, folders: files?.folders ?? 0 },
      services: {
        database: { version: db?.version, size: Number(db?.size ?? 0) },
        data: { ok: !lowSpace, free: d?.free ?? null, reserve },
        email: { configured: !!mail?.host, last: sent },
        jobs: { failed },
        backup: { configured: false },
      },
      update: { check: updatePolicy().check, checkedAt: upd.checkedAt, latest: upd.latest, error: upd.error,
        upToDate: upd.latest ? compareVersions(config.version, upd.latest) >= 0 : null },
      metrics: metrics(),
      activity,
    });
  }));

  r.get('/api/admin/storage', admin(async ({ res }) => json(res, await storageReport())));

  // ---- sharing
  r.get('/api/admin/sharing', admin(async ({ res }) => {
    const n = await one<{ links: number; uploads: number; expired: number }>(
      `SELECT count(*) FILTER (WHERE expires_at IS NULL OR expires_at > now())::int AS links,
              count(*) FILTER (WHERE can_edit AND (expires_at IS NULL OR expires_at > now()))::int AS uploads,
              count(*) FILTER (WHERE expires_at <= now())::int AS expired
         FROM shares WHERE type = 'link'`);
    json(res, { policy: sharingPolicy(), counts: n });
  }));

  r.put('/api/admin/sharing', admin(async ({ req, res }, me) => {
    const before = sharingPolicy();
    const next = await savePolicy('sharing', await readJson(req));
    const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => next[k] !== before[k]).map((k) => `${k} → ${next[k]}`);
    if (changed.length) logEvent({ kind: 'admin.sharing', level: next.publicLinks ? 'info' : 'warning', actor: me.id, detail: changed.join(', '), req });
    json(res, next);
  }));

  // Every public link on the server, newest first (at most 2,000). Without the token: administrators can see and
  // remove links, but not open other people's files through them.
  r.get('/api/admin/links', admin(async ({ res }) => {
    json(res, await q(
      `SELECT s.id, s.can_edit AS "canEdit", s.password_hash IS NOT NULL AS "hasPassword",
              s.expires_at AS "expiresAt", s.created_at AS "createdAt", s.label, s.owner, u.display_name AS "ownerName",
              n.name, n.is_dir AS "isDir", n.mime, p.name AS location, p.parent_id IS NULL AS "atTop",
              (s.expires_at IS NOT NULL AND s.expires_at <= now()) AS expired, n.deleted_at IS NOT NULL AS trashed
         FROM shares s JOIN nodes n ON n.id = s.node_id JOIN users u ON u.id = s.owner LEFT JOIN nodes p ON p.id = n.parent_id
        WHERE s.type = 'link' ORDER BY s.created_at DESC LIMIT 2000`));
  }));

  r.delete('/api/admin/links/:id', admin(async ({ req, res, params }, me) => {
    const gone = await one<{ id: number; owner: string; name: string }>(
      `SELECT s.id, s.owner, n.name FROM shares s JOIN nodes n ON n.id = s.node_id WHERE s.id = $1 AND s.type = 'link'`, [numId(params.id)]);
    if (!gone || !(await deleteShare(gone.id))) throw new HttpError(404, 'Link not found');
    logEvent({ kind: 'admin.link.removed', actor: me.id, subject: gone.owner, detail: gone.name, req });
    noContent(res);
  }));

  // ---- devices: every signed-in app on the server, and browser sign-ins per account
  r.get('/api/admin/devices', admin(async ({ res }) => {
    const [devices, browsers] = await Promise.all([
      q(`SELECT a.id, a.name, a.created_at AS "createdAt", a.last_used_at AS "lastUsedAt", a.user_id AS "user", u.display_name AS "userName"
           FROM app_passwords a JOIN users u ON u.id = a.user_id ORDER BY COALESCE(a.last_used_at, a.created_at) DESC LIMIT 5000`),
      q(`SELECT s.user_id AS "user", u.display_name AS "userName", count(*)::int AS count, max(s.created_at) AS "lastSignIn"
           FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.expires_at > now() GROUP BY s.user_id, u.display_name ORDER BY 4 DESC`),
    ]);
    json(res, { devices, browsers, deviceDays: limits().deviceDays, sessionDays: limits().sessionDays });
  }));

  r.delete('/api/admin/devices/:id', admin(async ({ req, res, params }, me) => {
    const gone = await one<{ user_id: string; name: string }>(`DELETE FROM app_passwords WHERE id = $1 RETURNING user_id, name`, [numId(params.id)]);
    if (!gone) throw new HttpError(404, 'Device not found');
    logEvent({ kind: 'admin.device.signedout', level: 'warning', actor: me.id, subject: gone.user_id, detail: gone.name.replace(/^App: /, ''), req });
    noContent(res);
  }));

  // Signs one account out of every browser (the apps stay; they are listed one by one).
  r.post('/api/admin/users/:id/browsers/signout', admin(async ({ req, res, params }, me) => {
    const n = (await q(`DELETE FROM sessions WHERE user_id = $1 RETURNING user_id`, [params.id])).length;
    if (n) logEvent({ kind: 'admin.browsers.signedout', level: 'warning', actor: me.id, subject: params.id, detail: `${n} browser sign-in(s)`, req });
    json(res, { signedOut: n });
  }));

  // ---- security
  r.get('/api/admin/security', admin(async ({ res }) => {
    const n = await one<{ users: number; withTwoStep: number; admins: number; adminsWithTwoStep: number }>(
      `SELECT count(*)::int AS users, count(*) FILTER (WHERE two)::int AS "withTwoStep",
              count(*) FILTER (WHERE is_admin)::int AS admins, count(*) FILTER (WHERE is_admin AND two)::int AS "adminsWithTwoStep"
         FROM (SELECT is_admin, totp_enabled OR EXISTS (SELECT 1 FROM passkeys p WHERE p.user_id = users.id) AS two
                 FROM users WHERE NOT disabled) a`);
    json(res, {
      policy: securityPolicy(), counts: n,
      // Built in (auth.ts), shown read-only.
      signInLimits: { perAddress: 10, perAccount: 30, minutes: 15 },
      sessionDays: limits().sessionDays, deviceDays: limits().deviceDays,
    });
  }));

  r.put('/api/admin/security', admin(async ({ req, res }, me) => {
    const b = await readJson(req);
    // The administrator turning the rule on would be locked to the setup page at once: they set it up first.
    if (b.requireTwoStep && b.requireTwoStep !== 'off' && !me.totp_enabled && !me.has_passkey) {
      throw new HttpError(409, 'Turn on two-step verification or add a passkey for your own account first (Settings → Security)');
    }
    await requirePassword(req, me.id, b.adminPassword);
    const before = securityPolicy().requireTwoStep;
    const next = await savePolicy('security', { requireTwoStep: b.requireTwoStep });
    if (next.requireTwoStep !== before) logEvent({ kind: 'admin.security', level: 'warning', actor: me.id, detail: `two-step verification required: ${next.requireTwoStep}`, req });
    json(res, next);
  }));

  // Security events, newest first, 100 at a time (`before` = the last id seen). ?format=csv: all that match (≤ 50,000).
  r.get('/api/admin/events', admin(async ({ res, url }) => {
    const { where, args } = eventFilter(url);
    if (url.searchParams.get('format') === 'csv') {
      const rows = await q<Record<string, unknown>>(`SELECT ${EVENT_COLS} ${EVENT_FROM} ${where} ORDER BY e.id DESC LIMIT 50000`, args);
      const cols = ['at', 'level', 'kind', 'actor', 'subject', 'detail', 'ip'];
      const body = [cols.join(','), ...rows.map((row) => cols.map((c) => csvCell(row[c])).join(','))].join('\r\n') + '\r\n';
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="cloudy-security-events.csv"', 'Cache-Control': 'no-store' });
      return void res.end(body);
    }
    const rows = await q(`SELECT ${EVENT_COLS} ${EVENT_FROM} ${where} ORDER BY e.id DESC LIMIT 101`, args);
    json(res, { events: rows.slice(0, 100), more: rows.length > 100 });
  }));

  // ---- jobs
  r.get('/api/admin/jobs', admin(async ({ res }) => json(res, { jobs: jobList(), failed: failedJobs() })));
  r.post('/api/admin/jobs/:key/run', admin(async ({ res, params }) => {
    try {
      const run = await runJob(params.key);
      if (!run) throw new HttpError(404, 'No such job');
      json(res, run);
    } catch (e: any) {
      if (e?.running) throw new HttpError(409, e.message);
      throw e;
    }
  }));

  // ---- logs (the server's last 2,000 lines, scrubbed of secrets). ?format=text: as a file.
  r.get('/api/admin/logs', admin(async ({ res, url }) => {
    const f = { after: Number(url.searchParams.get('after')) || 0, level: url.searchParams.get('level') ?? '',
      source: url.searchParams.get('source') ?? '', text: url.searchParams.get('q') ?? '' };
    const lines = logLines(f);
    if (url.searchParams.get('format') === 'text') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': 'attachment; filename="cloudy-log.txt"', 'Cache-Control': 'no-store' });
      return void res.end(lines.map((l) => `${l.at} ${l.level.toUpperCase().padEnd(7)} [${l.source}] ${l.message}`).join('\n') + '\n');
    }
    json(res, { lines: lines.slice(-500), counts: logCounts() });
  }));

  // ---- updates
  const updatesJson = async () => {
    const s = await updateState();
    return { installed: config.version, startedAt, check: updatePolicy().check, source: CHANGELOG_URL, ...s,
      upToDate: s.latest ? compareVersions(config.version, s.latest) >= 0 : null };
  };
  r.get('/api/admin/updates', admin(async ({ res }) => json(res, await updatesJson())));
  r.post('/api/admin/updates/check', admin(async ({ res }) => {
    await checkForUpdate(true);
    json(res, await updatesJson());
  }));
  r.put('/api/admin/updates', admin(async ({ req, res }, me) => {
    const next = await savePolicy('updates', { check: (await readJson(req)).check });
    logEvent({ kind: 'admin.settings', actor: me.id, detail: `update check ${next.check ? 'on' : 'off'}`, req });
    if (next.check) void checkForUpdate().catch(() => {});
    json(res, await updatesJson());
  }));

  // ---- groups: one group's members and what is shared with it
  r.get('/api/admin/groups/:id', admin(async ({ res, params }) => {
    if (!(await one(`SELECT 1 FROM groups WHERE id = $1`, [params.id]))) throw new HttpError(404, 'No such group');
    const [members, shares] = await Promise.all([
      q(`SELECT u.id, u.display_name AS "displayName", a.etag AS avatar FROM group_members m JOIN users u ON u.id = m.user_id
           LEFT JOIN avatars a ON a.user_id = u.id WHERE m.group_id = $1 ORDER BY lower(u.display_name)`, [params.id]),
      q(`SELECT s.id, s.can_edit AS "canEdit", s.created_at AS "createdAt", n.name, n.is_dir AS "isDir", n.mime,
                s.owner, u.display_name AS "ownerName"
           FROM shares s JOIN nodes n ON n.id = s.node_id JOIN users u ON u.id = s.owner
          WHERE s.type = 'group' AND s.share_with = $1 AND n.deleted_at IS NULL ORDER BY lower(n.name)`, [params.id]),
    ]);
    json(res, { id: params.id, members, shares });
  }));

  r.post('/api/admin/groups/:id/members', admin(async ({ req, res, params }, me) => {
    const user = String((await readJson(req)).user ?? '');
    if (!(await one(`SELECT 1 FROM groups WHERE id = $1`, [params.id]))) throw new HttpError(404, 'No such group');
    if (!(await one(`SELECT 1 FROM users WHERE id = $1`, [user]))) throw new HttpError(404, 'No such user');
    await q(`INSERT INTO group_members (group_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [params.id, user]);
    logEvent({ kind: 'admin.group.member', actor: me.id, subject: user, detail: `added to ${params.id}`, req });
    noContent(res);
  }));

  r.delete('/api/admin/groups/:id/members/:user', admin(async ({ req, res, params }, me) => {
    const gone = await one(`DELETE FROM group_members WHERE group_id = $1 AND user_id = $2 RETURNING user_id`, [params.id, params.user]);
    if (gone) logEvent({ kind: 'admin.group.member', actor: me.id, subject: params.user, detail: `removed from ${params.id}`, req });
    noContent(res);
  }));
}

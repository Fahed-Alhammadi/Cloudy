import { createWriteStream } from 'node:fs';
import { writeFile as fsWriteFile, truncate, rm, stat } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import type { Hash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Router, Ctx } from '../http.ts';
import { json, noContent, readJson, readBuffer, checkName, numId, decodePath, HttpError, watchIdle } from '../http.ts';
import { config } from '../config.ts';
import { q, one, tx, isBusy } from '../db.ts';
import type { Db } from '../db.ts';
import type { User } from '../auth.ts';
import { newToken, sha256, bearerUser, sessionUser, getUser, assertSignedIn } from '../auth.ts';
import * as F from '../files.ts';
import { readMissing, MEDIA_WHERE } from '../media.ts';
import { canonicalTimeZone } from '../timezones.ts';
import { sendNodeFile, sendBlob, sendZip, sendItemsZip } from '../download.ts';
import { sendThumbnail } from '../thumbs.ts';
import { sharingPolicy } from '../policy.ts';
import { recentChanged } from '../events.ts';

type Authed = (ctx: Ctx, user: User) => Promise<void>;
type Wrap = (h: Authed) => (ctx: Ctx) => Promise<void>;

/** Posted ZIP selections (POST /api/zip), fetched once the browser follows the download address. In memory: one process. */
const zipRequests = new Map<string, { user: string; ids: number[]; name: string; expires: number }>();
const ZIP_TTL_MS = 10 * 60_000;
const ZIP_MAX_ITEMS = 10_000;

/** POST /api/uploads/batch: files per request, and their bytes together (the chunk size, so a reverse proxy that lets
 * today's chunks through lets these through too). Sent to the apps in /api/me as `uploadBatch`. */
export const BATCH_FILES = 500;
const BATCH_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;

/** The answer to a batch already stored (see upload_batches), as it was given the first time; null if unknown. */
async function answeredBatch(userId: string, batchId: string): Promise<{ results: unknown[] } | null> {
  const row = await one<{ results: ({ id: number; node: unknown } | { status: number; error: string })[] }>(
    `SELECT results FROM upload_batches WHERE user_id = $1 AND id = $2`, [userId, batchId]);
  if (!row) return null;
  return { results: row.results.map((r) => ('node' in r ? { node: r.node } : r)) };
}
const BATCH_MANIFEST = 512 * 1024;
/** Manifest and bytes together stay within one chunk's size. */
export const BATCH_BYTES = config.chunkSize - BATCH_MANIFEST - 1;
/** Batch requests held in memory at once (each up to a chunk's size); more get 503 "busy", which the apps try again. */
const BATCHES_AT_ONCE = 8;
let batchesRunning = 0;

/** PUT /api/nodes/:id/files/:name (see registerFiles). */
const FILE_PATH = '/api/nodes/:id/files/:name';
/** The same address as server.ts tests it for OPTIONS, which is answered before any route. */
export const FILE_PATH_RE = /^\/api\/nodes\/[^/]+\/files\/[^/]+$/;

/** `?alt=<name>`, percent-decoded as the path is: a "+" is a plus sign, not a space (phones leave it as it is in a query). */
function altName(url: URL): string | undefined {
  for (const part of url.search.slice(1).split('&')) {
    if (part === 'alt' || part.startsWith('alt=')) return checkName(decodePath(part.slice(4)));
  }
  return undefined;
}

/** Still signed in, and `check` still passes, inside the transaction that makes the change (F.Guard). */
const still = (req: IncomingMessage, user: User, check: (db: Db) => Promise<unknown>): F.Guard => async (db) => {
  await assertSignedIn(req, user.id, db);
  await check(db);
};

export function registerFiles(r: Router, authed: Wrap) {
  r.get('/api/nodes/:id', authed(async ({ res, params }, user) => {
    const { node, acc } = await F.requireAccess(user.id, params.id, 'read');
    const [self] = await F.toJson([node], user.id);
    json(res, {
      node: self,
      perm: acc.perm,
      breadcrumb: await F.breadcrumb(node, acc),
      children: node.is_dir ? await F.toJson(await F.children(node.id), user.id) : undefined,
    });
  }));

  r.post('/api/nodes/:id/folders', authed(async ({ req, res, params }, user) => {
    const b = await readJson(req); // before the access check: a body can take its time, and the check would be old by then
    const { node } = await F.requireAccess(user.id, params.id, 'edit');
    const dir = await F.createDir(node, checkName(b.name), still(req, user, (db) => F.requireAccess(user.id, node.id, 'edit', db)));
    json(res, (await F.toJson([dir], user.id))[0], 201);
  }));

  // New (text) file with optional initial content.
  r.post('/api/nodes/:id/files', authed(async ({ req, res, params }, user) => {
    const b = await readJson(req);
    const { node } = await F.requireAccess(user.id, params.id, 'edit');
    const name = checkName(b.name);
    if (await F.childByName(node.id, name)) throw new HttpError(409, 'An item with that name already exists');
    const file = F.tmpPath(randomUUID());
    const content = Buffer.from(String(b.content ?? ''), 'utf8');
    if (content.length > (await F.freeSpace())) throw new HttpError(507, F.NO_SPACE);
    await fsWriteFile(file, content, { flush: true });
    const sha256 = createHash('sha256').update(content).digest('hex');
    const { node: created } = await F.writeFile(node, name, file, content.length, {
      sha256, guard: still(req, user, (db) => F.requireAccess(user.id, node.id, 'edit', db)),
    });
    json(res, (await F.toJson([created], user.id))[0], 201);
  }));

  // One file as the body of one request, for senders that cannot do the chunked upload below: the system uploader
  // of a phone (iOS hands a photo or video to the system, which sends it when it likes, and may send it twice).
  // Safe to repeat: a file of that name with the same content is the answer (200, nothing stored), any other file or
  // folder of that name stays and this one is stored as `?alt=<name>` (same rule), else under a free numbered name
  // (F.addFile). Never replaces a file. The sender gets only the answer's headers back, so the result is there too:
  // X-Cloudy-Node (the id) and X-Cloudy-Stored ("new" with 201, "same" with 200). Announced as `uploadFile` in
  // /api/me; servers before it answer 404.
  r.put(FILE_PATH, authed(async ({ req, res, params, url }, user) => {
    const name = checkName(params.name);
    const alt = altName(url);
    const node = await F.getNode(params.id);
    const acc = node && (await F.access(user.id, node));
    if (!node || !acc) {
      // The user's own folder, in the trash: said as that. (404 is what a server without this route answers.)
      throw node?.owner === user.id ? new HttpError(409, 'Target folder no longer exists') : new HttpError(404, 'Not found');
    }
    if (acc.perm === 'read') throw new HttpError(403, 'Read-only');
    if (!node.is_dir) throw new HttpError(409, 'Not a folder');
    // A request without a length and without chunks has no body: it used to store an empty file under this name
    // (and the real one, sent next, went to `alt`).
    const length = req.headers['content-length'];
    if (length === undefined && req.headers['transfer-encoding'] === undefined) throw new HttpError(411, 'Length required');
    // A file sent again is let through a quota that is used up (it may be what filled it): nothing will be stored.
    // Which file it would be is known only once its bytes are here, so any file of this length in the folder (it may
    // sit under a numbered name), or the one called `name` or `alt`, opens the door; a new file is still held to the
    // quota when it is stored (F.addFile).
    const there = await Promise.all([name, ...(alt === undefined ? [] : [alt])].map((n) => F.childByName(node.id, n)));
    let known = Math.max(0, ...there.map((n) => (n && !n.is_dir ? Number(n.size) : 0)));
    const declared = Number(length);
    if (Number.isSafeInteger(declared) && declared > known && (await one(
      `SELECT 1 FROM nodes WHERE parent_id = $1 AND size = $2 AND NOT is_dir AND deleted_at IS NULL LIMIT 1`, [node.id, declared],
    ))) known = declared;
    const room = await F.storageRoom(node.owner, known);
    // Said before the bytes are read when the sender gives the length (a phone's video can be gigabytes).
    if (declared > room.max) throw new HttpError(507, room.message);
    const { file, size, sha256 } = await F.streamToTemp(req, room).catch((e) => {
      // A sender that went away mid-file (a phone leaving the Wi-Fi) is not a server error.
      throw e instanceof HttpError || F.isDiskFull(e) || isBusy(e) ? e : new HttpError(400, 'Upload interrupted');
    });
    // A long video takes its time: whoever sent it must still be signed in and still allowed to write here when it
    // has arrived (signed out meanwhile, account disabled, share withdrawn), as for the last chunk of an upload.
    const now = (await bearerUser(req)) ?? (await sessionUser(req));
    const refused = now?.id !== user.id ? new HttpError(401, 'Not logged in')
      : (await stillAllowed({ parent_id: node.id, user_id: user.id, share_id: null }, node)) ? undefined
        : new HttpError(403, NOT_ALLOWED);
    if (refused) {
      await rm(file, { force: true }).catch(() => {});
      throw refused;
    }
    const { node: stored, created } = await F.addFile(node, name, alt, file, size, sha256)
      .finally(() => rm(file, { force: true }).catch(() => {})); // (already moved into storage, or removed, unless that failed)
    res.setHeader('X-Cloudy-Node', String(stored.id));
    res.setHeader('X-Cloudy-Stored', created ? 'new' : 'same');
    json(res, (await F.toJson([stored], user.id))[0], created ? 201 : 200);
  }));

  // Replace a file's content (text editor save).
  r.put('/api/nodes/:id/content', authed(async ({ req, res, params }, user) => {
    const { node } = await F.requireAccess(user.id, params.id, 'edit');
    if (node.is_dir) throw new HttpError(400, 'Not a file');
    // If-Match: the version the editor opened. Someone else saved meanwhile: 412, and the editor asks what to do
    // (the newer text used to be overwritten silently). Clients that do not send it (the apps) save as before.
    const ifMatch = req.headers['if-match'];
    if (ifMatch && ifMatch !== '*' && String(ifMatch).replace(/^W\//, '') !== `"${node.etag}"`) {
      throw new HttpError(412, F.CHANGED);
    }
    const { file, size, sha256 } = await F.streamToTemp(req, await F.storageRoom(node.owner));
    // Into this very file, by its id: renamed or moved while the text was on its way, it is still the one to change.
    // With If-Match that is a change too (412), and so is a deletion.
    const saved = await F.saveContent(node.id, file, size, {
      sha256, expectEtag: ifMatch && ifMatch !== '*' ? node.etag : undefined,
      guard: still(req, user, (db) => F.requireAccess(user.id, node.id, 'edit', db)),
    });
    json(res, (await F.toJson([saved], user.id))[0]);
  }));

  // Rename and/or move.
  r.patch('/api/nodes/:id', authed(async ({ req, res, params }, user) => {
    const b = await readJson(req);
    const { node } = await F.requireAccess(user.id, params.id, 'read');
    await F.requireParentEdit(user.id, node);
    const dest = b.parentId != null ? (await F.requireAccess(user.id, b.parentId, 'edit')).node : null;
    const name = b.name != null ? checkName(b.name) : null;
    const moved = await F.moveNode(node, dest, name, still(req, user, async (db) => {
      const now = await F.requireAccess(user.id, node.id, 'read', db);
      await F.requireParentEdit(user.id, now.node, db);
      if (dest) await F.requireAccess(user.id, dest.id, 'edit', db);
    }));
    json(res, (await F.toJson([moved], user.id))[0]);
  }));

  r.post('/api/nodes/:id/copy', authed(async ({ req, res, params }, user) => {
    const b = await readJson(req);
    const { node } = await F.requireAccess(user.id, params.id, 'read');
    const { node: dest } = await F.requireAccess(user.id, b.parentId, 'edit');
    const name = b.name != null ? checkName(b.name) : await F.uniqueName(dest.id, node.name, undefined, node.is_dir);
    const copy = await F.copyNode(node, dest, name, still(req, user, async (db) => {
      await F.requireAccess(user.id, node.id, 'read', db);
      await F.requireAccess(user.id, dest.id, 'edit', db);
    }));
    json(res, (await F.toJson([copy], user.id))[0], 201);
  }));

  r.delete('/api/nodes/:id', authed(async ({ res, params }, user) => {
    const { node } = await F.requireAccess(user.id, params.id, 'read');
    await F.requireParentEdit(user.id, node);
    await F.trashNode(node);
    noContent(res);
  }));

  r.get('/api/nodes/:id/download', authed(async ({ req, res, params, url }, user) => {
    const { node } = await F.requireAccess(user.id, params.id, 'read');
    if (node.is_dir) await sendZip(res, node);
    else sendNodeFile(req, res, node, url.searchParams.has('inline'));
  }));

  // A small WebP preview of a photo, picture or PDF (grid view); 404 when the file has none.
  r.get('/api/nodes/:id/thumb', authed(async ({ req, res, params }, user) => {
    const { node } = await F.requireAccess(user.id, params.id, 'read');
    await sendThumbnail(req, res, node);
  }));

  // Several items as one ZIP. A browser saves only what it navigates to (a GET), and the ids of a large selection
  // don't fit in a URL: the list is posted first and answered with a short-lived download address.
  r.post('/api/zip', authed(async ({ req, res }, user) => {
    const { ids } = await readJson(req);
    if (!Array.isArray(ids) || !ids.length) throw new HttpError(400, 'Nothing to download');
    if (ids.length > ZIP_MAX_ITEMS) throw new HttpError(400, 'Too many items for one download. Download their folder instead.');
    const nodes: F.Node[] = [];
    for (const id of new Set(ids.map(String))) nodes.push((await F.requireAccess(user.id, id, 'read')).node);
    // Named after the folder they come from, if they all share one the user can see (never a hidden folder's name).
    let name = 'files';
    const parentIds = new Set(nodes.map((n) => n.parent_id));
    if (parentIds.size === 1) {
      const parent = await F.getNode(nodes[0].parent_id ?? '');
      if (parent?.name && (await F.access(user.id, parent))) name = parent.name;
    }
    const now = Date.now();
    for (const [k, z] of zipRequests) if (z.expires < now) zipRequests.delete(k);
    // At most 20 waiting per user (one user could otherwise push everyone else's out), 1000 in all; oldest first.
    const mine = [...zipRequests].filter(([, z]) => z.user === user.id);
    if (mine.length >= 20) zipRequests.delete(mine[0][0]);
    if (zipRequests.size >= 1000) zipRequests.delete(zipRequests.keys().next().value!);
    const key = newToken(18);
    zipRequests.set(key, { user: user.id, ids: nodes.map((n) => n.id), name, expires: now + ZIP_TTL_MS });
    json(res, { url: `/api/zip/${key}` }, 201);
  }));

  r.get('/api/zip/:key', authed(async ({ res, params }, user) => {
    const z = zipRequests.get(params.key);
    if (!z || z.user !== user.id || z.expires < Date.now()) throw new HttpError(404, 'Not found');
    // Checked again: an item may have been deleted or unshared since the list was posted.
    await sendItemsZip(res, z.name, async () => {
      const nodes: F.Node[] = [];
      for (const id of z.ids) {
        const node = await F.getNode(id);
        if (node && (await F.access(user.id, node))) nodes.push(node);
      }
      return nodes;
    });
  }));

  r.post('/api/nodes/:id/favorite', authed(async ({ res, params }, user) => {
    const { node } = await F.requireAccess(user.id, params.id, 'read');
    await q(`INSERT INTO favorites (user_id, node_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [user.id, node.id]);
    noContent(res);
  }));

  r.delete('/api/nodes/:id/favorite', authed(async ({ res, params }, user) => {
    await q(`DELETE FROM favorites WHERE user_id = $1 AND node_id = $2`, [user.id, numId(params.id)]);
    noContent(res);
  }));

  // ---------------------------------------------------------------- versions
  // Older versions need edit rights: a read-only share shows the file as it is now, not what the owner replaced
  // before sharing it.
  r.get('/api/nodes/:id/versions', authed(async ({ res, params }, user) => {
    const { node } = await F.requireAccess(user.id, params.id, 'edit');
    json(res, (await F.listVersions(node.id)).map((v) => ({ id: v.id, size: v.size, mtime: v.mtime })));
  }));

  r.post('/api/nodes/:id/versions/:vid/restore', authed(async ({ res, params }, user) => {
    const { node } = await F.requireAccess(user.id, params.id, 'edit');
    json(res, (await F.toJson([await F.restoreVersion(node, numId(params.vid))], user.id))[0]);
  }));

  r.get('/api/nodes/:id/versions/:vid/download', authed(async ({ req, res, params }, user) => {
    const { node } = await F.requireAccess(user.id, params.id, 'edit');
    const v = (await F.listVersions(node.id)).find((x) => String(x.id) === params.vid);
    if (!v) throw new HttpError(404, 'Version not found');
    sendBlob(req, res, v.blob, { size: v.size, mime: node.mime, etag: sha256(v.blob).slice(0, 32), mtime: v.mtime, name: node.name });
  }));

  // ---------------------------------------------------------------- views
  r.get('/api/search', authed(async ({ res, url }, user) => {
    const text = (url.searchParams.get('q') ?? '').replace(/\0/g, '').trim().slice(0, 255);
    if (!text) return json(res, []);
    // Only what the user may open: the search reads the shares itself, and whatever access() would refuse (it is the
    // one place that decides) is left out. Such results used to be listed, without a location: the names of files
    // shared by an account that had been disabled since.
    const found: { node: F.Node; acc: F.Access }[] = [];
    for (const node of await F.searchNodes(user.id, text)) {
      const acc = node.owner === user.id ? { perm: 'owner' as const, shareRoot: null } : await F.access(user.id, node);
      if (acc) found.push({ node, acc });
    }
    const out = await F.toJson(found.map((f) => f.node), user.id);
    // Whose an item shared with the user is (web: Location says "Shared by …").
    const others = [...new Set(found.filter((f) => f.node.owner !== user.id).map((f) => f.node.owner))];
    const names = new Map(others.length ? (await q<{ id: string; name: string }>(`SELECT id, display_name AS name FROM users WHERE id = ANY($1)`, [others])).map((u) => [u.id, u.name || u.id]) : []);
    // The location as the user sees it: from their own top folder, or from the shared folder, never the owner's
    // folders above it. An item shared on its own is at "/" of what was shared, and its folder is not theirs to open.
    for (const [i, item] of out.entries()) {
      const { node, acc } = found[i];
      const own = node.owner === user.id;
      const chain = await F.breadcrumb(node, acc);
      (item as any).path = '/' + chain.slice(own ? 1 : 0, -1).map((c) => c.name).join('/');
      (item as any).parentVisible = own || acc.shareRoot !== node.id;
      if (!own) (item as any).ownerName = names.get(node.owner) ?? node.owner;
    }
    res.setHeader('X-Cloudy-Limit', String(F.SEARCH_LIMIT));
    json(res, out);
  }));

  r.get('/api/recent', authed(async ({ res }, user) => {
    const nodes = await F.recentFiles(user.id);
    const out = await F.toJson(nodes, user.id);
    for (const [i, item] of out.entries()) (item as any).recentAt = nodes[i].recentAt;
    json(res, out);
  }));

  // A viewer (web, iPhone, Android) opened this file: it goes to the top of the person's Recent. Sync, offline copies
  // and backups download files without calling this, so they never fill Recent. Folders are not remembered.
  r.post('/api/nodes/:id/opened', authed(async ({ res, params }, user) => {
    const { node } = await F.requireAccess(user.id, params.id, 'read');
    if (!node.is_dir) {
      await F.noteOpened(user.id, node.id);
      // The person's other devices (and other tabs) show the file at the top of Recent too, not only after a reload.
      recentChanged(user.id);
    }
    noContent(res);
  }));
  // "Remove from Recent" and "Clear Recent" (server 2.13): only the person's Recent changes, never the files. Their other
  // devices and tabs reload Recent at once (the same "recent" event as an opening).
  r.delete('/api/recent/:id', authed(async ({ res, params }, user) => {
    await F.hideRecent(user.id, [numId(params.id)]);
    recentChanged(user.id);
    noContent(res);
  }));
  r.delete('/api/recent', authed(async ({ res }, user) => {
    await F.clearRecent(user.id);
    recentChanged(user.id);
    noContent(res);
  }));
  r.get('/api/favorites', authed(async ({ res }, user) => json(res, await F.toJson(await F.favoriteNodes(user.id), user.id))));

  // Photos (web): every picture and video of the user's own, newest first by the date it was taken (else the file's
  // date), 200 at a time. `after` = the last item's "at|id" for the next page, `at` in whole microseconds (a JS Date keeps
  // only milliseconds: files stored in one batch share a microsecond time, and a page ending inside them lost the rest). The first page also brings the months
  // (in the browser's time zone, `tz`) with how many items each has, and how many dates are still being read.
  r.get('/api/photos', authed(async ({ res, url }, user) => {
    const kind = url.searchParams.get('kind');
    const only = kind === 'image' ? `AND n.mime LIKE 'image/%'` : kind === 'video' ? `AND n.mime LIKE 'video/%'` : '';
    const limit = Math.min(500, Math.max(1, Math.floor(Number(url.searchParams.get('limit'))) || 200));
    const after = /^(-?\d{1,19})\|(\d{1,18})$/.exec(url.searchParams.get('after') ?? '');
    if (url.searchParams.has('after') && !after) throw new HttpError(400, 'Bad cursor');
    const pending = after ? 0 : await readMissing(user.id);
    const params: unknown[] = [user.id, limit + 1];
    if (after) params.push(after[1], after[2]);
    const atUs = `(extract(epoch FROM coalesce(m.taken, n.mtime)) * 1000000)::bigint`;
    const cols = F.COLS.split(', ').map((c) => 'n.' + c).join(', ');
    const rows = await q<F.Node & { taken: Date | null; duration: number | null; at: Date; at_us: string }>(
      `SELECT ${cols}, m.taken, m.duration, coalesce(m.taken, n.mtime) AS at, ${atUs} AS at_us
         FROM nodes n LEFT JOIN media_info m ON m.blob = n.blob
        WHERE n.owner = $1 AND n.deleted_at IS NULL AND NOT n.is_dir AND ${MEDIA_WHERE} ${only}
          ${after ? `AND (${atUs}, n.id) < ($3::bigint, $4::bigint)` : ''}
        ORDER BY at_us DESC, n.id DESC LIMIT $2`,
      params,
    );
    const more = rows.length > limit;
    const page = rows.slice(0, limit);
    const items = await F.toJson(page, user.id);
    for (const [i, item] of items.entries()) {
      (item as any).taken = page[i].taken;
      (item as any).duration = page[i].duration;
      (item as any).at = page[i].at;
    }
    const last = page.at(-1);
    const out: Record<string, unknown> = { items, next: more && last ? `${last.at_us}|${last.id}` : null };
    if (!after) {
      const tz = canonicalTimeZone(url.searchParams.get('tz')) ?? 'UTC';
      out.months = await q(
        `SELECT to_char(coalesce(m.taken, n.mtime) AT TIME ZONE $2, 'YYYY-MM') AS month, count(*)::int AS count
           FROM nodes n LEFT JOIN media_info m ON m.blob = n.blob
          WHERE n.owner = $1 AND n.deleted_at IS NULL AND NOT n.is_dir AND ${MEDIA_WHERE} ${only}
          GROUP BY 1 ORDER BY 1 DESC`,
        [user.id, tz],
      );
      out.pending = pending;
    }
    json(res, out);
  }));

  // Home (web): the top folders to go back to (with how many items each holds), the files changed lately and the
  // favorites, each with where it is ("location": the folders above it as the user sees them; "" = their own top).
  r.get('/api/home', authed(async ({ res }, user) => {
    const folders = await F.topFolders(user.id);
    const recent = (await F.recentFiles(user.id)).slice(0, 8);
    const favorites = (await F.favoriteNodes(user.id)).slice(0, 6);
    const counts = await F.childCounts([...folders, ...favorites].filter((n) => n.is_dir).map((n) => n.id));
    const located = async (nodes: F.Node[]) => {
      const out = await F.toJson(nodes, user.id);
      for (const [i, item] of out.entries()) {
        const node = nodes[i];
        const own = node.owner === user.id;
        const acc = own ? { perm: 'owner' as const, shareRoot: null } : await F.access(user.id, node);
        const chain = acc ? await F.breadcrumb(node, acc) : [];
        (item as any).location = chain.slice(own ? 1 : 0, -1).map((c) => c.name).join('/');
        // `shared` here has meant "not the user's own" since 2.6, and the Android app draws others' folders on Home
        // with it, so it stays true for those. The user's own items keep toJson's "has shares" (the share mark, as in
        // every other listing). `fromOthers` says "not mine" plainly.
        (item as any).shared = !own || (item as any).shared === true;
        (item as any).fromOthers = !own;
        if ('recentAt' in node) (item as any).recentAt = node.recentAt;
        if (node.is_dir) (item as any).items = counts.get(node.id) ?? 0;
      }
      return out;
    };
    json(res, { folders: await located(folders), recent: await located(recent), favorites: await located(favorites) });
  }));

  // ---------------------------------------------------------------- trash
  r.get('/api/trash', authed(async ({ res }, user) => {
    json(res, (await F.listTrash(user.id)).map((n) => ({
      id: n.id, name: n.name, isDir: n.is_dir, size: n.size, mime: n.mime,
      deletedAt: n.deleted_at, originalPath: n.trash_path,
    })));
  }));

  const ownTrashed = async (user: User, id: string) => {
    const n = await F.getNode(id);
    if (!n || n.owner !== user.id || !n.trashed_root) throw new HttpError(404, 'Not in trash');
    return n;
  };

  r.post('/api/trash/:id/restore', authed(async ({ res, params }, user) => {
    const restored = await F.restoreNode(await ownTrashed(user, params.id));
    json(res, (await F.toJson([restored], user.id))[0]);
  }));

  r.delete('/api/trash/:id', authed(async ({ res, params }, user) => {
    await F.purgeNode((await ownTrashed(user, params.id)).id);
    noContent(res);
  }));

  r.delete('/api/trash', authed(async ({ res }, user) => {
    for (const n of await F.listTrash(user.id)) await F.purgeNode(n.id);
    noContent(res);
  }));

  // ---------------------------------------------------------------- many small files in one request
  // Body: a JSON manifest {"files": [{"parentId", "name", "size", "keepBoth"?}, …], "batch"?: id}, one "\n", then the files' bytes
  // back to back in the manifest's order. Answer: {"results": [{"node": …} | {"error", "status"}, …]} in that order.
  // A file that cannot be stored is refused on its own (as its single upload would be); a refusal of the whole
  // request (400/413/507) or a failure (5xx) stores none of it. Limits in /api/me (`uploadBatch`); servers before
  // 2.3 have no such route (404), and the apps then send every file on its own.
  r.post('/api/uploads/batch', authed(async ({ req, res }, user) => {
    if (batchesRunning >= BATCHES_AT_ONCE) {
      req.resume(); // the body is not wanted
      throw new HttpError(503, 'The server is busy, try again in a moment');
    }
    batchesRunning++;
    try {
      await storeBatch(req, res, user);
    } finally {
      batchesRunning--;
    }
  }));

  // ---------------------------------------------------------------- chunked uploads
  r.post('/api/uploads', authed(async ({ req, res }, user) => {
    const b = await readJson(req);
    const { node: parent } = await F.requireAccess(user.id, b.parentId, 'edit');
    // onConflict "rename": a file with that name stays, the upload is stored as "name (2)" ("Keep both").
    json(res, await startUpload(parent, b.name, b.size, { userId: user.id }, b.onConflict === 'rename'), 201);
  }));
}

/**
 * Who started an upload: a signed-in user, or a public link (its share id, and the password hash the visitor was let in
 * with). Checked again when the file lands.
 */
export type UploadBy = { userId: string } | { shareId: number; passwordHash: string | null };

export async function startUpload(parent: F.Node, rawName: unknown, rawSize: unknown, by: UploadBy, keepBoth = false) {
  if (!parent.is_dir) throw new HttpError(400, 'Parent is not a folder');
  let name = checkName(rawName);
  const size = Number(rawSize);
  if (!Number.isSafeInteger(size) || size < 0) throw new HttpError(400, 'Invalid size');
  const room = await F.storageRoom(parent.owner);
  if (size > room.max) throw new HttpError(507, room.message);
  const existing = await F.childByName(parent.id, name);
  // Visitors of an "allow upload" link add files; they never replace (and version away) the owner's files.
  const noOverwrite = keepBoth || 'shareId' in by;
  // A folder of that name: with "Keep both" (and on links) the file gets a free name instead of being refused.
  if (existing?.is_dir && !noOverwrite) throw new HttpError(409, 'A folder with that name exists');
  if (existing && noOverwrite) name = await F.uniqueName(parent.id, name);
  const id = newToken(24);
  await fsWriteFile(F.uploadPath(id), '');
  try {
    await tx(async (db) => {
      if ('shareId' in by) {
        // A link has no account to hold to a limit: without one, a visitor could open sessions without end (each a
        // row and a file, each reserving its size against the owner's quota). The link's row is locked so that
        // sessions started at the same moment are counted one after the other.
        const link = await one<{ can_edit: boolean; password_hash: string | null }>(
          `SELECT can_edit, password_hash FROM shares WHERE id = $1 FOR UPDATE`, [by.shareId], db);
        if (!link) throw new HttpError(404, 'This link does not exist or has expired');
        // Changed since the visitor was let in: the sessions open then were ended (endLinkUploads), so no new one either.
        if (!link.can_edit) throw new HttpError(403, 'Read-only link');
        if (link.password_hash !== by.passwordHash) throw new HttpError(401, 'Password required');
        // Only sessions still in use: abandoned ones stay for a day, and twenty of them must not close the link
        // to everyone until then.
        const open = await one<{ n: number }>(
          `SELECT count(*)::int AS n FROM uploads WHERE share_id = $1 AND updated_at > now() - interval '15 minutes'`, [by.shareId], db);
        if (open!.n >= LINK_UPLOADS) throw new HttpError(429, 'Too many uploads in progress on this link');
      }
      await q(`INSERT INTO uploads (id, owner, parent_id, name, size, user_id, share_id, no_overwrite) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [id, parent.owner, parent.id, name, size, 'userId' in by ? by.userId : null, 'shareId' in by ? by.shareId : null, noOverwrite], db);
    });
  } catch (e) {
    await rm(F.uploadPath(id), { force: true }).catch(() => {});
    throw e;
  }
  return { id, chunkSize: config.chunkSize, received: 0, size, name };
}

/** Unfinished uploads one public link may have at a time (a session ends when its file is stored, on cancel, or a day after its last chunk). */
const LINK_UPLOADS = 20;

// newToken(24) → 32 base64url characters. Anything else never names an upload (and never reaches the file system).
const UPLOAD_ID_RE = /^[A-Za-z0-9_-]{32}$/;
const uploadId = (s: string) => {
  if (!UPLOAD_ID_RE.test(s)) throw new HttpError(404, 'Upload not found');
  return s;
};

/** The access that started the upload must still exist when the file lands (revoked share, expired link…). */
async function stillAllowed(u: { parent_id: number; user_id: string | null; share_id: number | null }, parent: F.Node): Promise<boolean> {
  if (u.user_id) {
    // A disabled account stores nothing more, also not into folders shared with it or its own.
    const who = await getUser(u.user_id);
    if (!who || who.disabled) return false;
    const a = await F.access(u.user_id, parent);
    return !!a && a.perm !== 'read';
  }
  if (u.share_id) {
    if (!sharingPolicy().publicLinks || !sharingPolicy().uploadLinks) return false; // Administration → Sharing
    const s = await one<{ node_id: number }>(
      `SELECT node_id FROM shares WHERE id = $1 AND type = 'link' AND can_edit AND (expires_at IS NULL OR expires_at > now())
          AND NOT EXISTS (SELECT 1 FROM users o WHERE o.id = shares.owner AND o.disabled)`, [u.share_id]);
    return !!s && (await F.ancestors(parent.id)).some((n) => n.id === s.node_id);
  }
  return true; // rows from before this column existed
}

/**
 * Running SHA-256 of each chunked upload, as of `at` bytes (= its saved `received`). Kept in memory only: after a
 * restart (or with several processes) the hash is unknown, and the finished file is hashed in the background instead.
 */
const uploadHashes = new Map<string, { at: number; hash: Hash }>();

/**
 * A signed-in user's upload belongs to that user: every request for it (status, chunks, cancel) must be signed in as
 * them. The id alone used to be enough, so an upload started on a device kept working after that device was signed
 * out: after a password change, "Sign out" under Devices, or the account being disabled, whoever held the device
 * could still finish it and replace a file. Uploads through a public link have no account; their 192-bit random id,
 * issued after the link's own checks, is their only key.
 */
async function ownUpload(req: IncomingMessage, u: { user_id: string | null }): Promise<void> {
  if (!u.user_id) return;
  const user = (await bearerUser(req)) ?? (await sessionUser(req));
  if (!user) throw new HttpError(401, 'Not logged in');
  if (user.id !== u.user_id) throw new HttpError(404, 'Upload not found');
}

type Upload = { id: string; owner: string; parent_id: number; name: string; size: number; received: number; user_id: string | null; share_id: number | null; no_overwrite: boolean };
const UPLOAD_COLS = 'id, owner, parent_id, name, size, received, user_id, share_id, no_overwrite';

/** Uploads with a chunk being written or the finished file being stored: one at a time each (in memory: one process). */
const busy = new Set<string>();

/**
 * A refusal as it is kept for the upload's id: one every client takes as final. Never 404 (after the last chunk the
 * apps read "upload not found" as "stored"), and never a status they try again (429, 408, 5xx but 507, the two
 * "go on" 409s): those keep the session instead. Null: not final.
 */
function finalRefusal(e: HttpError): HttpError | null {
  if (e.status === 404) return new HttpError(409, 'Target folder no longer exists');
  if (e.status === 507) return e;
  if (e.status < 400 || e.status >= 500 || e.status === 408 || e.status === 429) return null;
  if (e.status === 409 && /Offset mismatch|Chunk already in progress/.test(e.message)) return null;
  return e;
}

/** Ends the session `id` with refusal `e` (kept a day in upload_refusals). False when the session was already gone. */
async function endWithRefusal(id: string, e: HttpError): Promise<boolean> {
  const row = await one(
    `WITH gone AS (DELETE FROM uploads WHERE id = $1 RETURNING id, user_id)
     INSERT INTO upload_refusals (id, user_id, status, error) SELECT id, user_id, $2::int, $3::text FROM gone
       ON CONFLICT (id) DO NOTHING RETURNING id`, [id, e.status, e.message]);
  return !!row;
}

/** Ends the session `id` with refusal `e` and removes its bytes. Returns what its sender must hear. */
async function endUpload(id: string, e: HttpError): Promise<HttpError> {
  if (!(await endWithRefusal(id, e))) return goneUpload(id);
  await rm(F.uploadPath(id), { force: true }).catch(() => {});
  uploadHashes.delete(id);
  return e;
}

/**
 * The session `id` went away while a request was working on it: the refusal it was ended with (a link taken back), else
 * 404, which after the last chunk means "stored".
 */
async function goneUpload(id: string): Promise<HttpError> {
  const r = await one<{ status: number; error: string }>(`SELECT status, error FROM upload_refusals WHERE id = $1`, [id]);
  return r ? new HttpError(r.status, r.error) : new HttpError(404, 'Upload not found');
}

const NOT_ALLOWED = 'No longer allowed to upload here';
const MISSING = 'The uploaded data is missing on the server. Send the file again.';

/**
 * Ends every open upload of a public link, in the transaction that takes the link back or changes its password. (The
 * rows would go with the link, and "upload not found" reads as "stored".) Returns their ids for dropUploadFiles.
 */
export async function endLinkUploads(shareId: number, db: Db): Promise<string[]> {
  return (await q<{ id: string }>(
    `WITH gone AS (DELETE FROM uploads WHERE share_id = $1 RETURNING id, user_id),
          kept AS (INSERT INTO upload_refusals (id, user_id, status, error) SELECT id, user_id, 403, $2::text FROM gone ON CONFLICT (id) DO NOTHING)
     SELECT id FROM gone`, [shareId, NOT_ALLOWED], db)).map((u) => u.id);
}

/** After that transaction: the bytes of the uploads it ended. */
export async function dropUploadFiles(ids: string[]): Promise<void> {
  for (const id of ids) {
    uploadHashes.delete(id);
    await rm(F.uploadPath(id), { force: true }).catch(() => {});
  }
}

/** Takes a share back; a link's open uploads end with it. */
export async function deleteShare(id: number): Promise<boolean> {
  const { ended, gone } = await tx(async (db) => {
    // The link's row first, as startUpload does: no upload can start in between.
    if (!(await one(`SELECT id FROM shares WHERE id = $1 FOR UPDATE`, [id], db))) return { ended: [], gone: false };
    const ended = await endLinkUploads(id, db);
    await q(`DELETE FROM shares WHERE id = $1`, [id], db);
    return { ended, gone: true };
  });
  await dropUploadFiles(ended);
  return gone;
}

/** No session under this id: the refusal kept for it is answered as it was given (to its own sender only), else 404. */
async function noSession(req: IncomingMessage, id: string): Promise<never> {
  const r = await one<{ user_id: string | null; status: number; error: string }>(
    `SELECT user_id, status, error FROM upload_refusals WHERE id = $1`, [id]);
  if (!r) throw new HttpError(404, 'Upload not found');
  await ownUpload(req, r);
  throw new HttpError(r.status, r.error);
}

/**
 * Stores a completely received upload as its file. The session row goes in the same transaction as the file, so
 * "the session is gone" always means "the file is stored" (the apps rely on that when the last answer is lost).
 * The row used to be deleted first: a stop or crash before the file was saved lost it, and the apps counted it as
 * uploaded. Now such an upload is still there afterwards and is stored by finishStrandedUploads() or the next request.
 * A refusal (folder gone, access revoked, quota, a folder of that name) ends the session and is kept for its id a day,
 * so a sender whose answer was lost hears it instead of "not found" (= stored); any other failure keeps the session.
 */
async function finishUpload(u: Upload): Promise<F.Node> {
  if (busy.has(u.id)) throw new HttpError(409, 'Chunk already in progress');
  busy.add(u.id);
  const file = F.uploadPath(u.id);
  const refuse = async (e: HttpError): Promise<never> => {
    const kept = finalRefusal(e);
    if (!kept) throw e; // the server was busy or the like: the session stays and its sender asks again
    await endWithRefusal(u.id, kept);
    await rm(file, { force: true }).catch(() => {});
    uploadHashes.delete(u.id);
    throw kept;
  };
  try {
    const parent = await F.getNode(u.parent_id);
    if (!parent || parent.deleted_at) return await refuse(new HttpError(409, 'Target folder no longer exists'));
    if (!(await stillAllowed(u, parent))) return await refuse(new HttpError(403, NOT_ALLOWED));
    const done = uploadHashes.get(u.id);
    const sha256 = done?.at === u.size ? done.hash.copy().digest('hex') : undefined;
    let taken = false; // someone else finished or cancelled it first: nothing of it is ours to remove
    try {
      const { node } = await F.writeFile(parent, u.name, file, u.size, {
        noOverwrite: !!u.share_id || u.no_overwrite,
        sha256,
        keepSource: true,
        // Claim it: of two requests finishing the same upload, or one finishing and one cancelling, only one wins.
        claim: async (db) => {
          if (await one(`DELETE FROM uploads WHERE id = $1 RETURNING id`, [u.id], db)) return;
          taken = true;
          throw new HttpError(404, 'Upload not found');
        },
      });
      uploadHashes.delete(u.id);
      await rm(file, { force: true }).catch(() => {});
      return node;
    } catch (e: any) {
      if (taken) throw await goneUpload(u.id);
      // Its file is gone (only that: a database that cannot be reached also reports ENOENT, for its socket).
      if (e?.code === 'ENOENT' && e.path === file) return await refuse(new HttpError(409, MISSING));
      if (e instanceof HttpError) return await refuse(e); // refused for good: quota, a folder of that name, folder gone…
      throw e;
    }
  } finally {
    busy.delete(u.id);
  }
}

/** Whether every byte of `u` is on disk and nothing is working on it: it only needs to be stored. */
async function stranded(u: Upload): Promise<boolean> {
  return u.received >= u.size && !busy.has(u.id) && (await stat(F.uploadPath(u.id)).catch(() => null))?.size === u.size;
}

/**
 * At start and hourly: uploads that were received completely but never stored (the server stopped, or the database
 * failed, between the last chunk and saving the file). A sender that asks again finishes it itself with an empty
 * chunk; this is for the ones that took the lost answer as "done" or gave up. Empty files only after a minute: they
 * are "complete" from the moment their upload starts, and their sender is about to finish them.
 */
export async function finishStrandedUploads(): Promise<void> {
  const rows = await q<Upload>(
    `SELECT ${UPLOAD_COLS} FROM uploads WHERE received >= size AND (size > 0 OR updated_at < now() - interval '1 minute')`);
  for (const u of rows) {
    if (!(await stranded(u))) continue;
    // Its sender has moved on: a file of that name was saved after the last chunk (the app gave up on this upload
    // and sent the file again, perhaps edited since). Storing these older bytes now would replace the newer file.
    // "Keep both" and link uploads never replace anything, so they are stored under a free name as usual.
    if (!u.no_overwrite && !u.share_id && await one(
      `SELECT 1 FROM uploads u JOIN nodes n ON n.parent_id = u.parent_id AND n.name = u.name AND n.deleted_at IS NULL
        WHERE u.id = $1 AND n.mtime > u.updated_at`, [u.id])) {
      // Said as a refusal, not "not found": that would read as "stored" to a sender that asks after all.
      if (await endWithRefusal(u.id, new HttpError(409, 'A newer file of that name was saved meanwhile. This upload was not stored.'))) {
        await rm(F.uploadPath(u.id), { force: true }).catch(() => {});
      }
      uploadHashes.delete(u.id);
      console.log(`dropped an unfinished upload: a newer "${u.name}" was saved after it`);
      continue;
    }
    try {
      const node = await finishUpload(u);
      console.log(`stored an upload that was left unfinished: node ${node.id}`);
    } catch (e: any) {
      console.error(`unfinished upload ${u.id.slice(0, 6)}… could not be stored: ${e?.message}`);
    }
  }
}

export function registerUploadChunks(r: Router) {
  r.get('/api/uploads/:id', async ({ req, res, params }) => {
    const id = uploadId(params.id);
    const u = await one<{ received: number; size: number; user_id: string | null }>(
      `SELECT received, size, user_id FROM uploads WHERE id = $1`, [id]);
    if (!u) return noSession(req, id);
    await ownUpload(req, u);
    json(res, { received: u.received, size: u.size });
  });

  r.put('/api/uploads/:id', async ({ req, res, params }) => {
    // The free space is asked again for every chunk: sessions started while there was room (twenty on a link, each
    // with its own size) would otherwise fill the disk together, past the reserve. (Asked before the session is
    // read, so that what is known of it below is as fresh as it was.)
    const free = await F.freeSpace();
    const id = uploadId(params.id);
    const u = await one<Upload>(`SELECT ${UPLOAD_COLS} FROM uploads WHERE id = $1`, [id]);
    if (!u) return noSession(req, id);
    await ownUpload(req, u);
    if (free < Math.min(u.size - u.received, config.chunkSize)) throw new HttpError(507, F.NO_SPACE);
    const file = F.uploadPath(u.id);
    // After a power cut the part file can be shorter than what was confirmed (writes not yet on disk). Continuing at
    // `received` would fill the gap with zeros; instead the client is told the real offset and sends the rest again.
    // (Before the busy check: between that check and busy.add there must be no await, or two parallel chunks both pass.)
    const onDisk = (await stat(file).catch(() => null))?.size;
    if (onDisk !== undefined && onDisk < u.received && !busy.has(u.id)) {
      await q(`UPDATE uploads SET received = $2 WHERE id = $1`, [u.id, onDisk]);
      uploadHashes.delete(u.id);
      return json(res, { error: 'Offset mismatch', received: onDisk }, 409);
    }
    if (busy.has(u.id)) throw new HttpError(409, 'Chunk already in progress');
    const offset = Number(req.headers['upload-offset'] ?? u.received);
    if (offset !== u.received) return json(res, { error: 'Offset mismatch', received: u.received }, 409);

    busy.add(u.id);
    // A chunk whose sender vanished (a phone that left the Wi-Fi sends no goodbye) is cut off after a minute without
    // data; it used to keep the session "in progress" until a restart, so every retry got 409.
    const stopWatch = watchIdle(req);
    let received = u.received;
    // Continue from the hash of the bytes saved so far; a copy, so a failed chunk leaves the saved state untouched.
    const prev = uploadHashes.get(u.id);
    const hash = prev?.at === u.received ? prev.hash.copy() : u.received === 0 ? createHash('sha256') : null;
    try {
      // Access taken back since the upload began ends it now, not after its last byte. (A folder in the trash is left to
      // finishUpload: it may be restored before then.)
      const chain = await F.ancestors(u.parent_id);
      if (chain.length && !chain.some((n) => n.deleted_at) && !(await stillAllowed(u, chain[0]))) {
        throw await endUpload(u.id, new HttpError(403, NOT_ALLOWED));
      }
      // A link's uploads reserve nothing (F.remainingQuota), so the owner's quota is asked for each chunk, and a request
      // is one chunk at most: many visitors at once cannot store far past it. The first that no longer fits ends here, so
      // that what it had sent makes room for the others instead of counting as used for a day.
      if (u.share_id && (await F.remainingQuota(u.owner)) < Math.min(u.size - u.received, config.chunkSize)) {
        throw await endUpload(u.id, new HttpError(507, F.OVER_QUOTA));
      }
      const space = F.spaceWatch(() => Math.min(u.size - received, config.chunkSize), async () => {
        if (!(await one(`SELECT 1 FROM uploads WHERE id = $1`, [u.id]))) throw await goneUpload(u.id); // cancelled, or the link taken back
      });
      const limit = new Transform({
        transform(chunk, _e, cb) {
          received += chunk.length;
          if (received > u.size) return cb(new HttpError(400, 'More data than declared'));
          if (u.share_id && received - u.received > config.chunkSize) return cb(new HttpError(413, 'Request body too large'));
          hash?.update(chunk);
          const asked = space(chunk.length);
          if (asked) asked.then(() => cb(null, chunk), cb);
          else cb(null, chunk);
        },
      });
      // Bytes past `received` (a chunk cut off by a crash or restart) go first. 'r+', not 'a': the file must already
      // exist, so a cancelled upload is not recreated holding only this chunk.
      await truncate(file, u.received);
      await pipeline(req, limit, createWriteStream(file, { flags: 'r+', start: u.received, flush: true }));
      // Still ours? DELETE /api/uploads/:id (cancel) may have run while the chunk streamed in.
      const row = await one(`UPDATE uploads SET received = $2, updated_at = now() WHERE id = $1 RETURNING id`, [u.id, received]);
      if (!row) throw await goneUpload(u.id);
      if (hash) uploadHashes.set(u.id, { at: received, hash });
      else uploadHashes.delete(u.id);
    } catch (e: any) {
      // Its file is gone: cancelled (404), the link taken back, or lost while the session is there, which must never
      // read as "not found" (= stored).
      if (e?.code === 'ENOENT' && e.path === file) throw await endUpload(u.id, new HttpError(409, MISSING));
      await truncate(file, u.received).catch(() => {});
      // A full disk and a busy database are said as what they are (507, 503: server.ts), not as "Upload interrupted",
      // which reads as the sender's connection and made a full disk impossible to find.
      throw e instanceof HttpError || F.isDiskFull(e) || isBusy(e) ? e : new HttpError(400, 'Upload interrupted');
    } finally {
      stopWatch();
      // Only after `received` is saved: a retried chunk arriving in between would read the old offset and be appended twice.
      busy.delete(u.id);
    }

    if (received < u.size) return json(res, { received, done: false });
    const node = await finishUpload({ ...u, received });
    // A signed-in uploader gets the node exactly as GET /api/nodes/:id lists it (etag, mtime, sha256…), so it needs no
    // extra request; a public-link visitor only what it had before (no owner name, favorites…).
    const full = u.user_id ? (await F.toJson([node], u.user_id))[0] : { id: node.id, name: node.name, size: node.size };
    json(res, { received, done: true, node: full });
  });

  r.delete('/api/uploads/:id', async ({ req, res, params }) => {
    const id = uploadId(params.id);
    const u = await one<{ user_id: string | null }>(`SELECT user_id FROM uploads WHERE id = $1`, [id]);
    if (u) await ownUpload(req, u);
    const row = await one(`DELETE FROM uploads WHERE id = $1 RETURNING id`, [id]);
    if (row) await rm(F.uploadPath(id), { force: true });
    uploadHashes.delete(id);
    // A refused upload stays refused (the apps ignore what this answers; a later status request still hears it).
    if (!row && !u) await noSession(req, id).catch((e) => { if (e.status !== 404) throw e; });
    noContent(res);
  });
}

export async function expireUploads(): Promise<void> {
  // Keyed on the last chunk, not the start: a big upload resumed over days keeps its session while it makes progress.
  // One that arrived completely but could not be stored in a day (finishStrandedUploads tried every hour) is kept as
  // a refusal: dropped silently, it read as "stored" to a sender that asks after its last chunk.
  const old = await q<{ id: string }>(
    `WITH old AS (DELETE FROM uploads WHERE updated_at < now() - interval '1 day' RETURNING id, user_id, received >= size AS complete),
          kept AS (INSERT INTO upload_refusals (id, user_id, status, error)
                     SELECT id, user_id, 409, $1::text FROM old WHERE complete ON CONFLICT (id) DO NOTHING)
     SELECT id FROM old`, ['The server could not store this upload. Send the file again.']);
  await q(`DELETE FROM upload_refusals WHERE created_at < now() - interval '1 day'`);
  await q(`DELETE FROM upload_batches WHERE created_at < now() - interval '1 day'`);
  await Promise.all(old.map((u) => rm(F.uploadPath(u.id), { force: true })));
  // Running hashes of uploads that are gone (expired, cancelled elsewhere, deleted with their user).
  const ids = [...uploadHashes.keys()];
  if (!ids.length) return;
  const live = new Set((await q<{ id: string }>(`SELECT id FROM uploads WHERE id = ANY($1)`, [ids])).map((r) => r.id));
  for (const id of ids) if (!live.has(id)) uploadHashes.delete(id);
}

/** POST /api/uploads/batch (see registerFiles): the request after the concurrency check. */
async function storeBatch(req: IncomingMessage, res: Ctx['res'], user: User): Promise<void> {
  const body = await readBuffer(req, config.chunkSize);
  const nl = body.subarray(0, BATCH_MANIFEST + 1).indexOf(10);
  if (nl < 0) throw new HttpError(400, 'Batch manifest missing');
  let manifest: any;
  try { manifest = JSON.parse(body.subarray(0, nl).toString('utf8')); } catch { throw new HttpError(400, 'Invalid JSON'); }
  const list: unknown[] = manifest?.files;
  if (!Array.isArray(list) || !list.length) throw new HttpError(400, 'No files');
  // The sender's id for this batch: the same batch sent again (its answer was lost) gets the first answer back.
  const batchId = manifest?.batch;
  if (batchId !== undefined && (typeof batchId !== 'string' || !BATCH_ID_RE.test(batchId))) throw new HttpError(400, 'Invalid batch id');
  if (batchId) {
    const done = await answeredBatch(user.id, batchId);
    if (done) return json(res, done);
  }
  if (list.length > BATCH_FILES) throw new HttpError(413, `At most ${BATCH_FILES} files per batch`);
  const sizes = list.map((f: any) => Number(f?.size));
  if (sizes.some((s) => !Number.isSafeInteger(s) || s < 0)) throw new HttpError(400, 'Invalid size');
  const total = sizes.reduce((a, b) => a + b, 0);
  if (total > BATCH_BYTES) throw new HttpError(413, 'Request body too large');
  if (body.length !== nl + 1 + total) throw new HttpError(400, 'The data does not match the sizes in the manifest');
  if (total > (await F.freeSpace())) throw new HttpError(507, F.NO_SPACE);

  const results: ({ status: number; error: string } | null)[] = list.map(() => null);
  const fail = (i: number, e: unknown) => {
    if (!(e instanceof HttpError)) throw e;
    results[i] = { status: e.status, error: e.message };
  };
  // Each folder is checked once (edit rights, still a live folder), however many files go into it.
  const parents = new Map<string, Promise<F.Node>>();
  const parentOf = (id: unknown) => {
    const key = String(id);
    if (!parents.has(key)) {
      parents.set(key, (async () => {
        if (!Number.isSafeInteger(Number(id)) || Number(id) <= 0) throw new HttpError(404, 'Not found');
        const { node } = await F.requireAccess(user.id, Number(id), 'edit');
        if (!node.is_dir) throw new HttpError(400, 'Parent is not a folder');
        return node;
      })());
    }
    return parents.get(key)!;
  };
  const files: (F.BatchFile & { at: number; start: number })[] = [];
  let offset = nl + 1;
  for (let i = 0; i < list.length; i++) {
    const f: any = list[i];
    const bytes = body.subarray(offset, offset + sizes[i]);
    offset += sizes[i];
    try {
      const name = checkName(f?.name);
      const parent = await parentOf(f?.parentId);
      files.push({ at: i, start: offset - sizes[i], parent, name, file: F.tmpPath(randomUUID()), size: sizes[i],
        sha256: createHash('sha256').update(bytes).digest('hex'), noOverwrite: f?.keepBoth === true });
    } catch (e) {
      fail(i, e);
    }
  }
  // flush: on disk before the database says the files exist (as streamToTemp); 16 at a time.
  try {
    for (let k = 0; k < files.length; k += 16) {
      await Promise.all(files.slice(k, k + 16).map((f) => fsWriteFile(f.file, body.subarray(f.start, f.start + f.size), { flush: true })));
    }
  } catch (e) {
    await Promise.all(files.map((f) => rm(f.file, { force: true })));
    throw e;
  }
  let stored: F.BatchResult[];
  try {
    stored = await F.writeFiles(files, batchId ? async (db, out) => {
      const byAt = new Map(files.map((f, k) => [f.at, out[k]]));
      const fileAt = new Map(files.map((f) => [f.at, f]));
      const saved = list.map((_, i) => {
        const r = results[i] ?? byAt.get(i)!;
        if (!('node' in r)) return r;
        // What was stored, as the first answer gave it: a repeat answers with this, not with the file as it is now
        // (a newer version saved in between would otherwise look like the sender's own).
        const n = r.node;
        return { id: n.id, node: { id: n.id, name: n.name, isDir: false, size: Number(n.size), mime: n.mime, etag: n.etag, mtime: n.mtime,
          owner: n.owner, parentId: n.parent_id, favorite: false, shared: false, sha256: fileAt.get(i)!.sha256 } };
      });
      await q(`INSERT INTO upload_batches (user_id, id, results) VALUES ($1, $2, $3)`, [user.id, batchId, JSON.stringify(saved)], db);
    } : undefined);
  } catch (e: any) {
    await Promise.all(files.map((f) => rm(f.file, { force: true }))); // the ones not yet taken into storage
    // The same batch sent twice at once (a retry while the first was still being stored): the first one's answer.
    const done = batchId && e?.code === '23505' ? await answeredBatch(user.id, batchId) : null;
    if (done) return json(res, done);
    throw e;
  }
  const nodes = stored.flatMap((r) => ('node' in r ? [r.node] : []));
  const listed = new Map((await F.toJson(nodes, user.id)).map((j) => [j.id, j]));
  const storedAt = new Map(files.map((f, k) => [f.at, stored[k]]));
  json(res, {
    results: list.map((_, i) => {
      const r = results[i] ?? storedAt.get(i)!;
      return 'node' in r ? { node: listed.get(r.node.id) } : r;
    }),
  });
}

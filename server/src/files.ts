import { createWriteStream, createReadStream } from 'node:fs';
import { mkdir, rename, rm, copyFile, link, writeFile as fsWriteFile, readdir, stat, lstat, statfs, unlink } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { config } from './config.ts';
import { limits } from './limits.ts';
import { pool, q, one, tx, BUSY_MESSAGE } from './db.ts';
import type { Db } from './db.ts';
import { HttpError, watchIdle } from './http.ts';
import type { IncomingMessage } from 'node:http';

export interface Node {
  id: number;
  owner: string;
  parent_id: number | null;
  name: string;
  is_dir: boolean;
  size: number;
  mime: string;
  blob: string | null;
  etag: string;
  mtime: Date;
  deleted_at: Date | null;
  trashed_root: boolean;
  trash_path: string | null;
}

export type Perm = 'owner' | 'edit' | 'read';
export interface Access {
  perm: Perm;
  /** Topmost shared ancestor the user reached this node through (null for owners). */
  shareRoot: number | null;
}

export const COLS = 'id, owner, parent_id, name, is_dir, size, mime, blob, etag, mtime, deleted_at, trashed_root, trash_path';

// ---------------------------------------------------------------- blobs

export const blobPath = (blob: string) => path.join(config.dataDir, 'blobs', blob.slice(0, 2), blob);
export const tmpPath = (name: string) => path.join(config.dataDir, 'tmp', name);
export const uploadPath = (id: string) => path.join(config.dataDir, 'uploads', id);

/** Creates the storage layout and fails early, with a useful message, if DATA_DIR is not writable. */
export async function ensureDirs(): Promise<void> {
  const probe = path.join(config.dataDir, 'tmp', `.write-test-${process.pid}`);
  try {
    for (const d of ['blobs', 'tmp', 'uploads']) await mkdir(path.join(config.dataDir, d), { recursive: true });
    await fsWriteFile(probe, 'ok');
    await rm(probe, { force: true });
    // APKs from the old server-side Android publishing (now on GitHub releases).
    await rm(path.join(config.dataDir, 'releases'), { recursive: true, force: true });
  } catch (e: any) {
    const uid = process.getuid?.() ?? '?';
    const gid = process.getgid?.() ?? '?';
    throw new Error(
      `Storage at ${config.dataDir} is not writable by uid:gid ${uid}:${gid} (${e.code ?? e.message}). ` +
      `Give the folder on the /data line of docker-compose.yml to that user (e.g. "chown -R ${uid}:${gid} <path>" or the ` +
      `NFS export's anonuid/anongid), or set PUID and PGID in .env to the owner of the storage.`,
    );
  }
}

/**
 * Makes `file` a blob. `keep`: the file stays where it is too, so a caller whose transaction fails or whose process
 * dies still has it: a hard link, or a copy where the storage has no links (as in duplicateBlob).
 */
/**
 * Blobs this process has put into blobs/ whose transaction has not ended yet. The sweep (sweepBlobs) never takes
 * them, whatever their dates say: it also judges by the change time, and some network mounts report an old one for
 * a fresh hard link, while a big folder copy holds thousands of new blobs in one long transaction.
 */
const unsettled = new Set<string>();

async function adoptBlob(file: string, keep = false): Promise<string> {
  const id = randomUUID();
  unsettled.add(id);
  await mkdir(path.dirname(blobPath(id)), { recursive: true });
  if (!keep) {
    await rename(file, blobPath(id));
    return id;
  }
  try {
    await link(file, blobPath(id));
  } catch (e: any) {
    if (e?.code === 'ENOENT') throw e;
    await copyFile(file, blobPath(id));
  }
  return id;
}

/**
 * A second blob with the same bytes. Blobs are never changed once written, so a hard link is a full copy at no cost
 * (all of /data is one filesystem); copying the bytes is the fallback where links are not possible. A copy of a big
 * folder used to copy every byte while holding the lock on the user's whole tree, and with ten writes waiting behind it
 * every request of every user waited too.
 */
async function duplicateBlob(blob: string): Promise<string> {
  const id = randomUUID();
  unsettled.add(id);
  await mkdir(path.dirname(blobPath(id)), { recursive: true });
  try {
    await link(blobPath(blob), blobPath(id));
  } catch (e: any) {
    if (e?.code === 'ENOENT') throw e;
    await copyFile(blobPath(blob), blobPath(id));
  }
  return id;
}

/**
 * Removes blobs nothing refers to any more. Never throws: every caller runs it after its transaction ended, and a
 * file that cannot be removed (a permission or network-storage error) is a leftover on disk, not a reason to fail
 * the request, or to undo the save it follows.
 */
export async function dropBlobs(blobs: (string | null)[]): Promise<void> {
  const ids = blobs.filter((b): b is string => !!b);
  if (!ids.length) return;
  // A few at a time: emptying a trash of 200,000 files used to queue them all at once on the four threads that do
  // every file operation of the server, and each download and upload waited behind them.
  let failed = 0;
  let reason: string | undefined;
  for (let i = 0; i < ids.length; i += 16) {
    for (const r of await Promise.allSettled(ids.slice(i, i + 16).map((b) => rm(blobPath(b), { force: true })))) {
      if (r.status === 'fulfilled') continue;
      failed++;
      reason ??= r.reason?.message;
    }
  }
  if (failed) console.error(`${failed} of ${ids.length} unused blob(s) could not be removed:`, reason);
  for (let i = 0; i < ids.length; i += 10_000) {
    await q(`DELETE FROM blob_hashes WHERE blob = ANY($1)`, [ids.slice(i, i + 10_000)]).catch(() => {}); // leftovers go with gcHashes()
  }
}

/**
 * Whether a write failed because the storage is full (the disk, or the file system's own quota for the server's
 * user). The request is answered 507 "Not enough space on the server" (server.ts): it used to be a bare 500, or
 * "Upload interrupted" for a chunk, and nobody could tell why uploads had stopped working.
 */
export function isDiskFull(e: any): boolean {
  return e?.code === 'ENOSPC' || e?.code === 'EDQUOT';
}

export const NO_SPACE = 'Not enough space on the server';
export const OVER_QUOTA = 'Storage quota exceeded';

/** How often a running request body asks for the free space again (spaceWatch). */
const SPACE_STEP = 8 * 1024 * 1024;

/**
 * For the bytes of one request body: call it with each piece's length. About every 8 MiB it asks for the free space
 * again and throws a 507 when less than `need()` bytes are left. Asked once at the start only, one long request (or
 * several at the same time) could write far past the space that is to stay free. `also` runs at the same moments.
 */
export function spaceWatch(need: () => number, also?: () => Promise<void>): (bytes: number) => Promise<void> | undefined {
  let since = 0;
  return (bytes) => {
    since += bytes;
    if (since < SPACE_STEP) return undefined;
    since = 0;
    return (async () => {
      if ((await freeSpace()) < need()) throw new HttpError(507, NO_SPACE);
      await also?.();
    })();
  };
}

/** How many bytes may still be stored, and what to say (507) to an upload that is bigger. */
export interface Room { max: number; message: string }

/**
 * Spools a request body to DATA_DIR/tmp; `room` (see storageRoom: the owner's remaining quota and the free space)
 * stops it before the disk fills. Also hashes it on the way (SHA-256, hex), so the stored file needs no second read.
 */
export async function streamToTemp(stream: Readable, room: Room = { max: Infinity, message: OVER_QUOTA }): Promise<{ file: string; size: number; sha256: string }> {
  const file = tmpPath(randomUUID());
  let size = 0;
  const hash = createHash('sha256');
  const space = spaceWatch(() => 1);
  const counter = new Transform({
    transform(chunk, _enc, cb) {
      size += chunk.length;
      if (size > room.max) return cb(new HttpError(507, room.message));
      hash.update(chunk);
      const asked = space(chunk.length);
      if (asked) asked.then(() => cb(null, chunk), cb);
      else cb(null, chunk);
    },
  });
  // A request body that stalls is cut off (it used to hold the connection and the temporary file for ever).
  const stop = 'socket' in stream ? watchIdle(stream as IncomingMessage) : () => {};
  try {
    // flush: the bytes are on disk before the database says the file exists (a power cut could leave it empty).
    await pipeline(stream, counter, createWriteStream(file, { flush: true }));
  } catch (e) {
    await rm(file, { force: true });
    throw e;
  } finally {
    stop();
  }
  return { file, size, sha256: hash.digest('hex') };
}

// ---------------------------------------------------------------- content hashes (blob_hashes)
// Uploads usually bring their hash along (computed while streaming). Blobs stored without one (a chunked upload resumed
// after a restart, copies of unhashed files, blobs from before 1.16) are hashed here, one at a time, after the request
// has been answered: queued blobs first, then a backfill of every blob still missing a hash.

const hashQueue: string[] = [];
const queued = new Set<string>();
let hashing = false;
let backfill: { from: string; page: string[] } | null = null;

/** Computes the hash of `blob` in the background (no-op when it is known already). */
export function queueHash(blob: string): void {
  if (queued.has(blob)) return;
  queued.add(blob);
  hashQueue.push(blob);
  void runHashes();
}

/** Starts (or continues) hashing every stored blob that has no hash yet. Called at startup and hourly. */
export function backfillHashes(): void {
  backfill ??= { from: '', page: [] };
  void runHashes();
}

/** Removes hashes whose blob no longer exists (rows a crash or a race with a delete left behind). */
export async function gcHashes(): Promise<void> {
  await q(`DELETE FROM blob_hashes h WHERE NOT EXISTS (SELECT 1 FROM nodes n WHERE n.blob = h.blob)
             AND NOT EXISTS (SELECT 1 FROM versions v WHERE v.blob = h.blob)`);
}

async function nextBlob(): Promise<string | undefined> {
  const b = hashQueue.shift();
  if (b !== undefined) return b;
  if (!backfill) return undefined;
  if (!backfill.page.length) {
    const rows = await q<{ blob: string }>(
      `SELECT blob FROM (
         SELECT blob FROM nodes WHERE blob IS NOT NULL UNION SELECT blob FROM versions
       ) x WHERE blob > $1 AND NOT EXISTS (SELECT 1 FROM blob_hashes h WHERE h.blob = x.blob)
       ORDER BY blob LIMIT 200`,
      [backfill.from],
    );
    if (!rows.length) {
      backfill = null;
      return undefined;
    }
    backfill.page = rows.map((r) => r.blob);
    backfill.from = backfill.page.at(-1)!;
  }
  return backfill.page.shift();
}

async function runHashes(): Promise<void> {
  if (hashing) return;
  hashing = true;
  try {
    for (let blob = await nextBlob(); blob !== undefined; blob = await nextBlob()) {
      try {
        await hashBlob(blob);
      } catch (e: any) {
        if (e?.code !== 'ENOENT') console.error(`hashing blob ${blob} failed:`, e?.message ?? e);
      } finally {
        queued.delete(blob);
      }
    }
  } catch (e: any) {
    backfill = null; // database gone: the next hourly run starts over
    console.error('content hashing stopped:', e?.message ?? e);
  } finally {
    hashing = false;
  }
}

async function hashBlob(blob: string): Promise<void> {
  if (await one(`SELECT 1 FROM blob_hashes WHERE blob = $1`, [blob])) return;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(blobPath(blob), { highWaterMark: 1 << 20 })) hash.update(chunk);
  await q(`INSERT INTO blob_hashes (blob, sha256) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [blob, hash.digest('hex')]);
}

const MIME: Record<string, string> = {
  txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', log: 'text/plain', json: 'application/json',
  xml: 'application/xml', html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript',
  ts: 'video/mp2t', py: 'text/x-python', sh: 'text/x-shellscript', yml: 'text/yaml', yaml: 'text/yaml',
  ini: 'text/plain', conf: 'text/plain', ics: 'text/calendar', vcf: 'text/vcard',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', bmp: 'image/bmp', svg: 'image/svg+xml', ico: 'image/x-icon', heic: 'image/heic', heif: 'image/heif',
  tif: 'image/tiff', tiff: 'image/tiff',
  jfif: 'image/jpeg', jpe: 'image/jpeg',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', m4v: 'video/mp4',
  '3gp': 'video/3gpp', '3g2': 'video/3gpp2', mts: 'video/mp2t', m2ts: 'video/mp2t', avi: 'video/x-msvideo',
  mpg: 'video/mpeg', mpeg: 'video/mpeg', wmv: 'video/x-ms-wmv',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg',
  opus: 'audio/opus', wav: 'audio/wav', flac: 'audio/flac',
  pdf: 'application/pdf', zip: 'application/zip', gz: 'application/gzip', tar: 'application/x-tar',
  '7z': 'application/x-7z-compressed', rar: 'application/vnd.rar',
  doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation', odg: 'application/vnd.oasis.opendocument.graphics',
  rtf: 'application/rtf',
};

export function mimeOf(name: string): string {
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  return Object.hasOwn(MIME, ext) ? MIME[ext] : 'application/octet-stream';
}

/**
 * Once, from the first start of 1.19 until it has run through: names stored in another Unicode form are brought to
 * NFC (when the folder already has that name, a free one: "Café (2).txt"), and files get the type their name says (it
 * was fixed when they were created, so a file renamed to ".pdf", or uploaded under a temporary name, had no preview).
 */
export async function repairNamesAndTypes(): Promise<void> {
  // Marked done only once it has run through: every step can simply run again after a crash or a failure.
  if (await one(`SELECT 1 FROM settings WHERE key = 'repair:names-types'`)) { await retype(); return; }
  let renamed = 0;
  let complete = true;
  try {
    for (const n of await q<{ id: number; parent_id: number; name: string; deleted: boolean }>(
      `SELECT id, parent_id, name, deleted_at IS NOT NULL AS deleted FROM nodes WHERE parent_id IS NOT NULL AND name <> normalize(name, NFC)`)) {
      // The same name in the other form already in the folder: this one gets a free name, "Café (2).txt" (left as it
      // was, a lookup by name could find the other one).
      let name = n.name.normalize('NFC');
      if (!n.deleted && (await childByName(n.parent_id, name))) name = await uniqueName(n.parent_id, name);
      const done = await tx(async (db) => {
        await lockChain(db, n.parent_id);
        const row = await one(`UPDATE nodes SET name = $2, etag = md5(random()::text) WHERE id = $1 RETURNING id`, [n.id, name], db);
        // The folders above list it under its new name: new etags, so sync clients look again.
        if (row && !n.deleted) await propagate(db, n.parent_id, 0);
        return row;
      }).catch(() => null); // the name was taken meanwhile: the next start tries again
      if (done) renamed++;
      else complete = false;
    }
  } catch (e: any) {
    // A database not in UTF-8 (possible with DATABASE_URL) cannot normalize text: that stays so, the repair is done.
    // Anything else: tried again at the next start.
    console.warn(`names were not converted to one Unicode form: ${e.message}`);
    if (!/encoding/i.test(String(e?.message))) complete = false;
  }
  const typed = await retype(true);
  if (complete) await q(`INSERT INTO settings (key, value) VALUES ('repair:names-types', $1) ON CONFLICT DO NOTHING`, [new Date().toISOString()]);
  if (renamed || typed) console.log(`repaired ${renamed} name(s) to one Unicode form and the type of ${typed} file(s)`);
}

/** Bumped whenever MIME above changes: existing files then get the type their name now says, once. */
const TYPES_KEY = 'repair:types-2026-12-20';

/**
 * Gives every file the type its name says, once per change of the table above (".ts" files were typed as text but
 * are mostly camera and TV videos; ".3gp", ".mts", ".avi"… had no type and were missing from Photos).
 */
async function retype(quiet = false): Promise<number> {
  if (await one(`SELECT 1 FROM settings WHERE key = $1`, [TYPES_KEY])) return 0;
  // In batches, so a server with millions of files does not hold them all in memory.
  let typed = 0;
  for (let after = 0; ;) {
    const batch = await q<{ id: number; name: string; mime: string }>(
      `SELECT id, name, mime FROM nodes WHERE NOT is_dir AND id > $1 ORDER BY id LIMIT 5000`, [after]);
    if (!batch.length) break;
    after = batch[batch.length - 1].id;
    const byType = new Map<string, number[]>();
    for (const f of batch) {
      const m = mimeOf(f.name);
      if (m === f.mime) continue;
      const ids = byType.get(m);
      if (ids) ids.push(f.id);
      else byType.set(m, [f.id]);
    }
    for (const [mime, ids] of byType) {
      await q(`UPDATE nodes SET mime = $1 WHERE id = ANY($2::bigint[])`, [mime, ids]);
      typed += ids.length;
    }
  }
  await q(`INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [TYPES_KEY, new Date().toISOString()]);
  if (typed && !quiet) console.log(`gave ${typed} file(s) the type their name says`);
  return typed;
}

// ---------------------------------------------------------------- lookup

export async function getNode(id: number | string, db: Db = pool): Promise<Node | undefined> {
  if (!/^\d{1,18}$/.test(String(id))) return undefined;
  return one<Node>(`SELECT ${COLS} FROM nodes WHERE id = $1`, [id], db);
}

export async function mustNode(id: number | string, db: Db = pool): Promise<Node> {
  const n = await getNode(id, db);
  if (!n) throw new HttpError(404, 'Not found');
  return n;
}

export async function rootOf(owner: string, db: Db = pool): Promise<Node> {
  await q(
    `INSERT INTO nodes (owner, parent_id, name, is_dir) VALUES ($1, NULL, '', true)
     ON CONFLICT (owner) WHERE parent_id IS NULL DO NOTHING`,
    [owner],
    db,
  );
  return (await one<Node>(`SELECT ${COLS} FROM nodes WHERE owner = $1 AND parent_id IS NULL`, [owner], db))!;
}

/** The node and all its ancestors, nearest first. */
export async function ancestors(id: number, db: Db = pool): Promise<Node[]> {
  return q<Node>(
    `WITH RECURSIVE a AS (
       SELECT ${COLS}, 0 AS depth FROM nodes WHERE id = $1
       UNION ALL
       SELECT ${COLS.split(', ').map((c) => 'n.' + c).join(', ')}, a.depth + 1
         FROM nodes n JOIN a ON n.id = a.parent_id)
     SELECT ${COLS} FROM a ORDER BY depth`,
    [id],
    db,
  );
}

export async function childByName(parentId: number, name: string, db: Db = pool): Promise<Node | undefined> {
  // Names are stored in NFC (see checkName); a lookup with the same name in another form (typed on a Mac) finds it.
  return one<Node>(
    `SELECT ${COLS} FROM nodes WHERE parent_id = $1 AND name = $2 AND deleted_at IS NULL`,
    [parentId, name.normalize('NFC')],
    db,
  );
}

export async function children(parentId: number, db: Db = pool): Promise<Node[]> {
  return q<Node>(
    `SELECT ${COLS} FROM nodes WHERE parent_id = $1 AND deleted_at IS NULL ORDER BY is_dir DESC, lower(name)`,
    [parentId],
    db,
  );
}

export function pathFromChain(chain: Node[]): string {
  return '/' + chain.slice(0, -1).reverse().map((n) => n.name).join('/');
}

// ---------------------------------------------------------------- access

/**
 * Effective permission of a user on a live node (owner or via user/group share). Inside a transaction pass its `db`:
 * a second connection from the pool, asked for while holding one, can wait for ever.
 */
export async function access(userId: string, node: Node, db: Db = pool): Promise<Access | null> {
  const chain = await ancestors(node.id, db);
  if (chain.some((n) => n.deleted_at)) return null;
  if (node.owner === userId) return { perm: 'owner', shareRoot: null };
  const shares = await q<{ node_id: number; can_edit: boolean }>(
    `SELECT node_id, can_edit FROM shares
      WHERE node_id = ANY($1)
        -- A disabled account's shares stop working, like its public links (loadLink).
        AND NOT EXISTS (SELECT 1 FROM users o WHERE o.id = shares.owner AND o.disabled)
        AND ((type = 'user' AND share_with = $2)
          OR (type = 'group' AND share_with IN (SELECT group_id FROM group_members WHERE user_id = $2)))`,
    [chain.map((n) => n.id), userId],
    db,
  );
  if (!shares.length) return null;
  const ids = new Set(shares.map((s) => s.node_id));
  let shareRoot = node.id;
  for (const n of chain) if (ids.has(n.id)) shareRoot = n.id;
  return { perm: shares.some((s) => s.can_edit) ? 'edit' : 'read', shareRoot };
}

/** Loads a node and checks the user may read (or edit) it. Hidden nodes are 404. */
export async function requireAccess(
  userId: string,
  id: number | string,
  need: 'read' | 'edit',
  db: Db = pool,
): Promise<{ node: Node; acc: Access }> {
  const node = await getNode(id, db);
  const acc = node && (await access(userId, node, db));
  if (!node || !acc) throw new HttpError(404, 'Not found');
  if (need === 'edit' && acc.perm === 'read') throw new HttpError(403, 'Read-only');
  return { node, acc };
}

/** For changing or removing a node itself, the user needs edit rights on its parent. */
export async function requireParentEdit(userId: string, node: Node, db: Db = pool): Promise<Node> {
  if (node.parent_id === null) throw new HttpError(400, 'Cannot modify the root folder');
  const { node: parent } = await requireAccess(userId, node.parent_id, 'edit', db);
  return parent;
}

export async function breadcrumb(node: Node, acc: Access): Promise<{ id: number; name: string }[]> {
  const chain = (await ancestors(node.id)).reverse();
  const start = acc.shareRoot ? chain.findIndex((n) => n.id === acc.shareRoot) : 0;
  return chain.slice(Math.max(start, 0)).map((n) => ({ id: n.id, name: n.name }));
}

// ---------------------------------------------------------------- mutations

/**
 * The request's sign-in and access, checked again inside the transaction once the rows are locked (it throws what the
 * first check would have thrown). A request can take long between its first check and its change: a body sent slowly, or
 * a wait for another write. A share taken back meanwhile must count.
 */
export type Guard = (db: Db) => Promise<void>;

/**
 * Locks `startId` and all its ancestors, always in id order. Concurrent writes in different folders share ancestors
 * (at least the root); taking those row locks in any other order deadlocks (parallel uploads from the desktop client
 * or the browser). Call it before touching any of these rows in a transaction.
 */
async function lockChain(db: Db, ...ids: number[]): Promise<void> {
  // For the rest of this transaction: a write that waits more than half a minute for another one's lock gives up
  // (55P03, answered 503 "busy", which the apps try again). Without a limit, writers queued behind one long
  // transaction on a user's tree each held a database connection until none was left for anyone.
  await q(`SET LOCAL lock_timeout = '30s'`, [], db);
  await lockRows(db, ids);
}

async function lockRows(db: Db, ids: number[]): Promise<void> {
  // One statement for every chain involved (a move touches two): the rows come back in id order and are locked in
  // that order, and the owner's root (the smallest id of its tree) is always the first one. So every mutation of a
  // tree starts by waiting for its root, and nothing taken afterwards can be held by another writer.
  await q(
    `WITH RECURSIVE a AS (
       SELECT id, parent_id FROM nodes WHERE id = ANY($1::bigint[])
       UNION ALL SELECT n.id, n.parent_id FROM nodes n JOIN a ON n.id = a.parent_id)
     SELECT id FROM nodes WHERE id IN (SELECT id FROM a) ORDER BY id FOR UPDATE`,
    [ids],
    db,
  );
}

/**
 * After the lock: the request's access check saw a live folder, but it (or an ancestor) may have been trashed since.
 * Writing into it would leave a live file inside the trash.
 */
async function assertLive(db: Db, ...ids: number[]): Promise<void> {
  const r = await one<{ n: number }>(
    `WITH RECURSIVE a AS (
       SELECT id, parent_id, deleted_at FROM nodes WHERE id = ANY($1::bigint[])
       UNION ALL SELECT n.id, n.parent_id, n.deleted_at FROM nodes n JOIN a ON n.id = a.parent_id)
     SELECT count(*)::int AS n FROM a WHERE deleted_at IS NOT NULL`,
    [ids],
    db,
  );
  if (r!.n) throw new HttpError(404, 'Not found');
}

/**
 * The node as it is now, inside the transaction (after `lockChain`): the caller's copy may predate another writer's
 * change (moved, trashed, restored or overwritten by a parallel request). 404 when it is gone.
 */
async function current(db: Db, id: number): Promise<Node> {
  const n = await getNode(id, db);
  if (!n) throw new HttpError(404, 'Not found');
  return n;
}

/** The node's size as it is now, inside the transaction: the caller's copy may predate another writer's change. */
async function sizeOf(db: Db, id: number): Promise<number> {
  return (await one<{ size: number }>(`SELECT size FROM nodes WHERE id = $1`, [id], db))!.size;
}

/** Adds `delta` to the size of `startId` and all its ancestors and refreshes their etags. */
async function propagate(db: Db, startId: number, delta: number): Promise<void> {
  await lockRows(db, [startId]); // (the caller's lockChain already set this transaction's lock timeout)
  await q(
    `WITH RECURSIVE a AS (
       SELECT id, parent_id FROM nodes WHERE id = $1
       UNION ALL SELECT n.id, n.parent_id FROM nodes n JOIN a ON n.id = a.parent_id)
     UPDATE nodes SET size = size + $2, etag = md5(random()::text || id),
                      mtime = CASE WHEN id = $1 THEN now() ELSE mtime END
      WHERE id IN (SELECT id FROM a)`,
    [startId, delta],
    db,
  );
}

function conflict(e: any): never {
  if (e?.code === '23505') throw new HttpError(409, 'An item with that name already exists');
  throw e;
}

/** Bytes the owner's files take, with the ones in the trash and the older versions. */
export async function usage(owner: string, db: Db = pool): Promise<number> {
  // Both halves read the index nodes_owner_files (the owner's files with id and size, schema.sql) and nothing else of
  // `nodes`: this runs for every upload and every /api/me, and used to read every user's rows each time. Only files
  // have versions, so "NOT is_dir" in the second half changes nothing but lets it use that index too.
  const r = await one<{ used: number }>(
    `SELECT (COALESCE((SELECT sum(size) FROM nodes WHERE owner = $1 AND NOT is_dir), 0)
           + COALESCE((SELECT sum(v.size) FROM versions v
                        WHERE v.node_id IN (SELECT id FROM nodes WHERE owner = $1 AND NOT is_dir)), 0))::bigint AS used`,
    [owner],
    db,
  );
  return r?.used ?? 0;
}

/**
 * Bytes that may still be written to DATA_DIR: what is free there minus the reserve set under Administration →
 * Limits. Infinity when the file system does not say (then nothing is refused on its account).
 */
export async function freeSpace(): Promise<number> {
  try {
    const s = await statfs(config.dataDir);
    // Some network and FUSE storage answers with zeros for everything: that is "unknown", not "full".
    if (!s.blocks) return Infinity;
    const free = s.bavail * s.bsize;
    return Number.isFinite(free) ? Math.max(0, free - limits().diskReserveMb * 1024 * 1024) : Infinity;
  } catch {
    return Infinity;
  }
}

/**
 * What an upload or a save for `owner` may take: the smaller of the owner's remaining quota and the free space.
 * Accounts without a quota had no limit at all, so anyone allowed to upload (a visitor of an upload link too) could
 * fill the disk to the last byte.
 */
export async function storageRoom(owner: string, atLeast = 0): Promise<Room> {
  const [left, free] = await Promise.all([remainingQuota(owner), freeSpace()]);
  // `atLeast`: bytes the quota lets through whatever is left of it (see PUT /api/nodes/:id/files/:name: a file sent
  // again takes no room). The free space is a limit all the same, the bytes are written to disk first.
  const quota = Math.max(left, atLeast);
  return free < quota ? { max: free, message: NO_SPACE } : { max: quota, message: OVER_QUOTA };
}

/** Bytes the owner may still store (Infinity without a quota); counts uploads in progress as used. */
export async function remainingQuota(owner: string): Promise<number> {
  const u = await one<{ quota_bytes: number | null }>(`SELECT quota_bytes FROM users WHERE id = $1`, [owner]);
  if (u?.quota_bytes == null) return Infinity;
  // Running uploads reserve their full size; one without a chunk for 15 minutes only what it has received (an
  // interrupted 15 GB upload used to block the retry with "quota exceeded" for a whole day). Uploads through a public
  // link always count by what they have received: a visitor who only announced big files could otherwise keep the
  // owner from storing anything.
  const pending = await one<{ n: number }>(
    `SELECT COALESCE(sum(CASE WHEN share_id IS NULL AND updated_at > now() - interval '15 minutes' THEN size ELSE received END), 0)::bigint AS n
       FROM uploads WHERE owner = $1`, [owner]);
  return Math.max(0, Number(u.quota_bytes) - (await usage(owner)) - Number(pending?.n ?? 0));
}

async function checkQuota(db: Db, owner: string, extra: number): Promise<void> {
  const u = await one<{ quota_bytes: number | null }>(`SELECT quota_bytes FROM users WHERE id = $1`, [owner], db);
  if (u?.quota_bytes != null && (await usage(owner, db)) + extra > u.quota_bytes) {
    throw new HttpError(507, 'Storage quota exceeded');
  }
}

/**
 * A name split where a number goes: "report" + ".pdf", "backup" + ".tar.gz". A folder has no extension ("Photos
 * 2024.06" became "Photos 2024 (2).06"), nor has a name whose "extension" is half of it or has a space in it.
 */
export function splitName(name: string, isDir = false): [string, string] {
  if (isDir) return [name, ''];
  const m = /^(.+?)(\.tar\.(?:gz|bz2|xz|zst)|\.[^.\s]{1,16})$/i.exec(name);
  return m ? [m[1], m[2]] : [name, ''];
}

/** "name (2).ext", "name (3).ext"… until free ([splitName] decides where the number goes). */
export async function uniqueName(parentId: number, name: string, db: Db = pool, isDir = false): Promise<string> {
  if (!(await childByName(parentId, name, db))) return name;
  const [base, ext] = splitName(name, isDir);
  // Many names per query: with one query for each number, a name used thousands of times held the folder's lock long.
  for (let from = 2, n = 20; ; from += n, n = 500) {
    const candidates = Array.from({ length: n }, (_, i) => numbered(base, ext, from + i));
    const taken = new Set((await q<{ name: string }>(
      `SELECT name FROM nodes WHERE parent_id = $1 AND name = ANY($2::text[]) AND deleted_at IS NULL`,
      [parentId, candidates.map((c) => c.normalize('NFC'))],
      db,
    )).map((r) => r.name));
    const free = candidates.find((c) => !taken.has(c.normalize('NFC')));
    if (free !== undefined) return free;
  }
}

/**
 * Folders inside folders, at most this many levels below the top. Every write walks a folder's ancestors, and file
 * systems and programs give up long before (a Windows path ends at 260 characters unless long paths are turned on).
 */
export const MAX_DEPTH = 250;

/** How many levels below the owner's top folder `id` is (the top folder is 0). */
async function depthOf(db: Db, id: number): Promise<number> {
  const r = await one<{ d: number }>(
    `WITH RECURSIVE a AS (
       SELECT id, parent_id, 0 AS d FROM nodes WHERE id = $1
       UNION ALL
       SELECT n.id, n.parent_id, a.d + 1 FROM nodes n JOIN a ON n.id = a.parent_id)
     SELECT max(d)::int AS d FROM a`,
    [id],
    db,
  );
  return r?.d ?? 0;
}

/** How many levels of folders lie inside folder `id` (0 when it holds no folders); of one in the trash, those deleted with it. */
async function heightOf(db: Db, id: number): Promise<number> {
  const r = await one<{ h: number }>(
    `WITH RECURSIVE t AS (
       SELECT id, 0 AS h FROM nodes WHERE id = $1
       UNION ALL
       SELECT n.id, t.h + 1 FROM nodes n JOIN t ON n.parent_id = t.id
        WHERE n.is_dir AND n.deleted_at IS NOT DISTINCT FROM (SELECT deleted_at FROM nodes WHERE id = $1) AND NOT n.trashed_root AND t.h <= $2)
     SELECT max(h)::int AS h FROM t`,
    [id, MAX_DEPTH],
    db,
  );
  return r?.h ?? 0;
}

/** A folder placed in `parentId`, with `inside` levels of folders of its own, must not end up too deep. */
async function assertDepth(db: Db, parentId: number, inside: number): Promise<void> {
  if ((await depthOf(db, parentId)) + 1 + inside > MAX_DEPTH) {
    throw new HttpError(400, 'Folders can be nested at most 250 levels deep');
  }
}

export async function createDir(parent: Node, name: string, guard?: Guard): Promise<Node> {
  if (!parent.is_dir) throw new HttpError(400, 'Parent is not a folder');
  return tx(async (db) => {
    await lockChain(db, parent.id);
    await assertLive(db, parent.id);
    await guard?.(db);
    await assertDepth(db, parent.id, 0);
    const n = await one<Node>(
      `INSERT INTO nodes (owner, parent_id, name, is_dir) VALUES ($1, $2, $3, true) RETURNING ${COLS}`,
      [parent.owner, parent.id, name],
      db,
    ).catch(conflict);
    await propagate(db, parent.id, 0);
    return n!;
  });
}

/**
 * Stores a finished temp file as `name` in `parent`. Overwriting an existing
 * file keeps the previous content as a version.
 */
export async function writeFile(
  parent: Node,
  name: string,
  file: string,
  size: number,
  opts: {
    noOverwrite?: boolean; sha256?: string; guard?: Guard;
    /** Leave `file` in place as well (see adoptBlob); the caller removes it once this returns. */
    keepSource?: boolean;
    /** Runs in the same transaction as the file, so what it changes is saved with the file or not at all. */
    claim?: (db: Db) => Promise<void>;
  } = {},
): Promise<{ node: Node; created: boolean }> {
  if (!parent.is_dir) throw new HttpError(400, 'Parent is not a folder');
  const blob = await adoptBlob(file, opts.keepSource);
  let pruned: string[] = [];
  let out: { node: Node; created: boolean };
  try {
    out = await tx(async (db) => {
      await lockChain(db, parent.id); // serializes writes to this folder (same name) without deadlocks
      await assertLive(db, parent.id);
      await opts.guard?.(db);
      await opts.claim?.(db);
      let existing = await childByName(parent.id, name, db);
      // Under the lock, so nothing can take the name in between: a public-link visitor's file never replaces one
      // the owner created while the upload was running.
      if (existing && opts.noOverwrite) {
        name = await uniqueName(parent.id, name, db);
        existing = undefined;
      }
      if (existing?.is_dir) throw new HttpError(409, 'A folder with that name exists');
      await checkQuota(db, parent.owner, size);
      if (existing) {
        const saved = await replaceContent(db, existing, blob, size, opts.sha256);
        pruned = saved.pruned;
        return { node: saved.node, created: false };
      }
      const node = (await one<Node>(
        `INSERT INTO nodes (owner, parent_id, name, is_dir, size, mime, blob)
         VALUES ($1, $2, $3, false, $4, $5, $6) RETURNING ${COLS}`,
        [parent.owner, parent.id, name, size, mimeOf(name), blob],
        db,
      ))!;
      await propagate(db, parent.id, size);
      await saveHash(db, blob, opts.sha256);
      return { node, created: true };
    });
  } catch (e) {
    await dropBlobs([blob]);
    throw e;
  } finally {
    unsettled.delete(blob);
  }
  // The file is saved from here on. Nothing below may reach the catch above: it removes the new content, and a
  // failed clean-up of old versions used to do exactly that to a file that had just been stored.
  await dropBlobs(pruned);
  if (!opts.sha256) queueHash(blob);
  return out;
}

/** Puts `blob` in the place of a file's content, inside the caller's transaction: the old content becomes a version. */
async function replaceContent(db: Db, old: Node, blob: string, size: number, sha256: string | undefined): Promise<{ node: Node; pruned: string[] }> {
  await q(`INSERT INTO versions (node_id, blob, size, mtime) VALUES ($1, $2, $3, $4)`, [old.id, old.blob, old.size, old.mtime], db);
  const node = (await one<Node>(
    `UPDATE nodes SET blob = $2, size = $3, etag = md5(random()::text), mtime = now()
      WHERE id = $1 RETURNING ${COLS}`,
    [old.id, blob, size],
    db,
  ))!;
  await propagate(db, old.parent_id!, size - old.size);
  const pruned = await pruneVersions(db, old.id);
  await saveHash(db, blob, sha256);
  return { node, pruned };
}

export const CHANGED = 'Someone else changed this file since you opened it';

/**
 * Stores a finished temp file as the new content of file `id`, whatever it is called and wherever it is by now. (Saved
 * by name, a file renamed while its new text was on the way came back as a second file under the old name, and a save
 * could land in another file that had taken the name.) `expectEtag`: only while the file is still that version, else 412.
 */
export async function saveContent(
  id: number, file: string, size: number, opts: { sha256: string; expectEtag?: string; guard?: Guard },
): Promise<Node> {
  const blob = await adoptBlob(file);
  let saved: { node: Node; pruned: string[] };
  try {
    saved = await tx(async (db) => {
      await lockChain(db, id);
      const chain = await ancestors(id, db);
      if (!chain.length || chain.some((n) => n.deleted_at)) {
        throw opts.expectEtag ? new HttpError(412, CHANGED) : new HttpError(404, 'Not found');
      }
      await opts.guard?.(db);
      const cur = chain[0];
      // Checked again under the lock: a save that started from an older version never overwrites a newer one.
      if (opts.expectEtag && cur.etag !== opts.expectEtag) throw new HttpError(412, CHANGED);
      await checkQuota(db, cur.owner, size);
      return replaceContent(db, cur, blob, size, opts.sha256);
    });
  } catch (e) {
    await dropBlobs([blob]);
    throw e;
  } finally {
    unsettled.delete(blob);
  }
  await dropBlobs(saved.pruned); // (never inside the catch above, as in writeFile: the file is saved)
  return saved.node;
}

const GONE = 'Target folder no longer exists';

/** "base (n).ext" as uniqueName makes it, with `base` cut (at a character) so the whole name fits a file system's 255 bytes. */
function numbered(base: string, ext: string, n: number): string {
  const tail = ` (${n})${ext}`;
  const room = 255 - Buffer.byteLength(tail);
  if (Buffer.byteLength(base) <= room) return base + tail;
  const chars = Array.from(base);
  let bytes = Buffer.byteLength(base);
  while (chars.length > 1 && bytes > room) bytes -= Buffer.byteLength(chars.pop()!);
  return chars.join('').trimEnd() + tail;
}

/**
 * Stores a finished temp file as a NEW file in `parent`, unless the folder already holds these very bytes
 * (PUT /api/nodes/:id/files/:name: a phone's system uploader, which sends a photo in one request and may send it
 * again). Never replaces a file, never makes a version. Decided under the folder's lock, so two identical requests
 * arriving together end with one file:
 * - a file called `name`, `alt` (when one is given) or one of the numbered names after them ("name (2).ext", up to
 *   the first gap) has the same content (size and SHA-256): nothing is stored, that file is the answer (the same
 *   request again does not add "(3)");
 * - else it is stored under the first of those names that is free: `name`, `alt`, then the numbered one.
 * Always takes `file` away (stored, or removed).
 */
export async function addFile(
  parent: Node, name: string, alt: string | undefined, file: string, size: number, sha256: string,
): Promise<{ node: Node; created: boolean }> {
  if (!parent.is_dir) {
    await rm(file, { force: true });
    throw new HttpError(409, 'Not a folder');
  }
  const blob = await adoptBlob(file);
  /** Files of the same size whose hash could not be computed (their content is gone from the disk): never "the same". */
  const unreadable = new Set<string>();
  let out: { node: Node; created: boolean } | undefined;
  try {
    // A file of the same size without a stored hash (the background queue has not reached it yet) is hashed between
    // two tries, not under the lock: reading a long video there would hold up every other write to the owner's files.
    for (let round = 0; !out; round++) {
      if (round > 50) throw new HttpError(503, BUSY_MESSAGE);
      const r = await tx(async (db) => {
        await lockChain(db, parent.id);
        // Trashed or deleted since the request's access check: 409, not 404 (which the apps read as "no such route").
        if (!(await getNode(parent.id, db))) throw new HttpError(409, GONE);
        await assertLive(db, parent.id).catch((e) => { throw e instanceof HttpError ? new HttpError(409, GONE) : e; });
        /** Whether `n` is a file with these bytes; `{ hash }` = cannot tell before that blob has been hashed. */
        const same = async (n: Node): Promise<boolean | { hash: string }> => {
          if (n.is_dir || !n.blob || Number(n.size) !== size || unreadable.has(n.blob)) return false;
          const h = await one<{ sha256: string }>(`SELECT sha256 FROM blob_hashes WHERE blob = $1`, [n.blob], db);
          return h ? h.sha256 === sha256 : { hash: n.blob };
        };
        // Every one of these names is asked for the same content first (nothing stored, that file is the answer):
        // `name`, `alt`, then the numbered names up to the first gap. Stopping at the first free name stored a file
        // twice when the name it could not have the first time had become free since.
        const [base, ext] = splitName(alt ?? name);
        let free: string | undefined;
        for (let i = 0; ; i++) {
          const candidate = i === 0 ? name : i === 1 ? alt : numbered(base, ext, i);
          if (candidate === undefined || (i === 1 && candidate === name)) continue;
          const there = await childByName(parent.id, candidate, db);
          if (!there) {
            free ??= candidate;
            if (i >= 2) break;
            continue;
          }
          const is = await same(there);
          if (is === true) return { node: there, created: false };
          if (is !== false) return is;
        }
        await checkQuota(db, parent.owner, size);
        const node = (await one<Node>(
          `INSERT INTO nodes (owner, parent_id, name, is_dir, size, mime, blob)
           VALUES ($1, $2, $3, false, $4, $5, $6) RETURNING ${COLS}`,
          [parent.owner, parent.id, free!, size, mimeOf(free!), blob],
          db,
        ))!;
        await propagate(db, parent.id, size);
        await saveHash(db, blob, sha256);
        return { node, created: true };
      });
      if (!('hash' in r)) out = r;
      else {
        // A blob that cannot be read (gone from the disk, a bad sector, wrong owner) is never "the same": the file is
        // stored under another name. Thrown on, it answered 500 to every repeat and this name was blocked for good.
        const known = await hashBlob(r.hash).then(() => one(`SELECT 1 FROM blob_hashes WHERE blob = $1`, [r.hash]), (e) => {
          if (!(typeof e?.code === 'string' && /^E[A-Z]+$/.test(e.code) && typeof e.syscall === 'string')) throw e;
        });
        if (!known) unreadable.add(r.hash);
      }
    }
  } catch (e) {
    await dropBlobs([blob]);
    throw e;
  } finally {
    unsettled.delete(blob);
  }
  if (!out.created) await dropBlobs([blob]); // these bytes are stored already
  return out;
}

/** Stores a known hash in the same transaction as the node that uses the blob (so gcHashes never sees it orphaned). */
async function saveHash(db: Db, blob: string, sha256: string | undefined): Promise<void> {
  if (sha256) await q(`INSERT INTO blob_hashes (blob, sha256) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [blob, sha256], db);
}

async function pruneVersions(db: Db, nodeId: number): Promise<string[]> {
  const old = await q<{ id: number; blob: string }>(
    `SELECT id, blob FROM versions WHERE node_id = $1 ORDER BY created_at DESC OFFSET $2`,
    [nodeId, limits().maxVersions],
    db,
  );
  if (old.length) await q(`DELETE FROM versions WHERE id = ANY($1)`, [old.map((v) => v.id)], db);
  return old.map((v) => v.blob);
}

/** One file of a batch upload (writeFiles): its bytes already in a temporary file, its name checked by checkName. */
export interface BatchFile {
  parent: Node;
  name: string;
  file: string;
  size: number;
  sha256: string;
  /** "Keep both": a file that already has this name stays, this one gets a free name ("name (2).ext"). */
  noOverwrite: boolean;
}

/** What became of each file of a batch, in the same order: the stored node, or why it was refused (status + message). */
export type BatchResult = { node: Node } | { status: number; error: string };

/**
 * Stores many small files at once (POST /api/uploads/batch): one transaction, one lock of each tree, one size update
 * per folder. Stored one by one, every file cost two requests, two commits and about thirty database round trips,
 * most of them under the lock of the owner's whole tree; a folder of 14,000 small files took minutes while its 156 MB
 * alone would have taken seconds. Each file is treated as writeFile would (replace with a version, or keep both); a
 * file that cannot be stored (folder gone, quota, a folder of that name) is refused on its own, the others are stored.
 * Any other failure fails the whole batch and nothing of it is stored (the senders then send the files one by one).
 * `record` runs last inside the transaction (the route saves the batch's answer there).
 */
export async function writeFiles(files: BatchFile[], record?: (db: Db, results: BatchResult[]) => Promise<void>): Promise<BatchResult[]> {
  const out: BatchResult[] = new Array(files.length);
  if (!files.length) return out;
  const adopted = await Promise.allSettled(files.map((f) => adoptBlob(f.file)));
  const failed = adopted.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed) {
    const ok = adopted.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    for (const b of ok) unsettled.delete(b);
    await dropBlobs(ok);
    throw failed.reason;
  }
  const blobs = adopted.map((r) => (r as PromiseFulfilledResult<string>).value);
  const stored = new Set<number>(); // indexes whose blob a node now uses
  let pruned: string[] = [];
  try {
    await tx(async (db) => {
      const parentIds = [...new Set(files.map((f) => f.parent.id))];
      await lockChain(db, ...parentIds);
      // Folders (or one of their ancestors) trashed since the request's access check: their files are refused.
      const gone = new Set((await q<{ id: number }>(
        `WITH RECURSIVE a AS (
           SELECT id AS start, id, parent_id, deleted_at FROM nodes WHERE id = ANY($1::bigint[])
           UNION ALL SELECT a.start, n.id, n.parent_id, n.deleted_at FROM nodes n JOIN a ON n.id = a.parent_id)
         SELECT DISTINCT start AS id FROM a WHERE deleted_at IS NOT NULL
         -- deleted for good since then (no row left): its files would break the INSERT below, and the whole batch with them
         UNION SELECT p FROM unnest($1::bigint[]) p WHERE NOT EXISTS (SELECT 1 FROM nodes WHERE id = p)`, [parentIds], db)).map((r) => Number(r.id)));
      // Quotas: each owner's quota and use read once, then the files in batch order as long as they fit (as if they
      // came one by one: a single file that does not fit no longer refuses all the others of the batch).
      const room = new Map<string, number>();
      for (const owner of new Set(files.map((f) => f.parent.owner))) {
        const u = await one<{ quota_bytes: number | null }>(`SELECT quota_bytes FROM users WHERE id = $1`, [owner], db);
        room.set(owner, u?.quota_bytes == null ? Infinity : Number(u.quota_bytes) - (await usage(owner, db)));
      }
      const live = files.map((f, i) => {
        if (gone.has(f.parent.id)) out[i] = { status: 409, error: 'Target folder no longer exists' };
        else if (f.size > room.get(f.parent.owner)!) out[i] = { status: 507, error: OVER_QUOTA };
        else room.set(f.parent.owner, room.get(f.parent.owner)! - f.size);
        return !out[i];
      });

      // What already has these names, in one query.
      const want = files.map((f, i) => (live[i] ? i : -1)).filter((i) => i >= 0);
      const existing = new Map<string, Node>();
      for (const n of await q<Node>(
        `SELECT ${COLS} FROM nodes WHERE deleted_at IS NULL
            AND (parent_id, name) IN (SELECT * FROM unnest($1::bigint[], $2::text[]))`,
        [want.map((i) => files[i].parent.id), want.map((i) => files[i].name)], db)) existing.set(`${n.parent_id}/${n.name}`, n);

      // New names go in with one INSERT; the rest (a file to replace, "keep both" against a taken name, a name twice
      // in the batch) one by one afterwards, in the batch's order.
      const fresh: number[] = [];
      const later: number[] = [];
      const claimed = new Set<string>();
      for (const i of want) {
        const key = `${files[i].parent.id}/${files[i].name}`;
        if (existing.has(key) || claimed.has(key)) later.push(i);
        else { fresh.push(i); claimed.add(key); }
      }
      const delta = new Map<number, number>();
      const grow = (parentId: number, by: number) => delta.set(parentId, (delta.get(parentId) ?? 0) + by);
      if (fresh.length) {
        const rows = await q<Node>(
          `INSERT INTO nodes (owner, parent_id, name, is_dir, size, mime, blob)
           SELECT * FROM unnest($1::text[], $2::bigint[], $3::text[], $4::bool[], $5::bigint[], $6::text[], $7::text[])
           RETURNING ${COLS}`,
          [fresh.map((i) => files[i].parent.owner), fresh.map((i) => files[i].parent.id), fresh.map((i) => files[i].name),
            fresh.map(() => false), fresh.map((i) => files[i].size), fresh.map((i) => mimeOf(files[i].name)), fresh.map((i) => blobs[i])],
          db,
        );
        const byBlob = new Map(rows.map((n) => [n.blob, n]));
        for (const i of fresh) {
          out[i] = { node: byBlob.get(blobs[i])! };
          stored.add(i);
          grow(files[i].parent.id, files[i].size);
        }
      }
      for (const i of later) {
        const f = files[i];
        let name = f.name;
        let old = await childByName(f.parent.id, name, db);
        if (old && f.noOverwrite) {
          name = await uniqueName(f.parent.id, name, db);
          old = undefined;
        }
        if (old?.is_dir) { out[i] = { status: 409, error: 'A folder with that name exists' }; continue; }
        if (old) {
          await q(`INSERT INTO versions (node_id, blob, size, mtime) VALUES ($1, $2, $3, $4)`, [old.id, old.blob, old.size, old.mtime], db);
          const node = (await one<Node>(
            `UPDATE nodes SET blob = $2, size = $3, etag = md5(random()::text), mtime = now() WHERE id = $1 RETURNING ${COLS}`,
            [old.id, blobs[i], f.size], db))!;
          pruned.push(...(await pruneVersions(db, old.id)));
          out[i] = { node };
          grow(f.parent.id, f.size - old.size);
        } else {
          const node = (await one<Node>(
            `INSERT INTO nodes (owner, parent_id, name, is_dir, size, mime, blob) VALUES ($1, $2, $3, false, $4, $5, $6) RETURNING ${COLS}`,
            [f.parent.owner, f.parent.id, name, f.size, mimeOf(name), blobs[i]], db))!;
          out[i] = { node };
          grow(f.parent.id, f.size);
        }
        stored.add(i);
      }
      const hashed = [...stored];
      if (hashed.length) {
        await q(`INSERT INTO blob_hashes (blob, sha256) SELECT * FROM unnest($1::text[], $2::text[]) ON CONFLICT DO NOTHING`,
          [hashed.map((i) => blobs[i]), hashed.map((i) => files[i].sha256)], db);
      }
      // Every folder's size (and its ancestors') once, not once per file.
      for (const [parentId, by] of delta) await propagate(db, parentId, by);
      await record?.(db, out); // in the same transaction: "the batch has an answer" always means "its files are stored"
    });
  } catch (e) {
    stored.clear();
    pruned = [];
    await dropBlobs(blobs);
    throw e;
  } finally {
    for (const b of blobs) unsettled.delete(b);
  }
  await dropBlobs([...blobs.filter((_, i) => !stored.has(i)), ...pruned]);
  return out;
}

/** `dest` null: it stays in the folder it is in, `newName` null: it keeps its name (as they are under the lock). */
export async function moveNode(node: Node, dest: Node | null, newName: string | null, guard?: Guard): Promise<Node> {
  if (node.parent_id === null) throw new HttpError(400, 'Cannot move the root folder');
  if (dest) {
    if (!dest.is_dir) throw new HttpError(400, 'Destination is not a folder');
    if (dest.owner !== node.owner) throw new HttpError(403, "Items can only be moved within the owner's storage; copy instead");
    if ((await ancestors(dest.id)).some((n) => n.id === node.id)) {
      throw new HttpError(400, 'Cannot move a folder into itself');
    }
  }
  return tx(async (db) => {
    const ids = dest ? [node.id, dest.id] : [node.id];
    await lockChain(db, ...ids);
    await assertLive(db, ...ids);
    await guard?.(db);
    const cur = await current(db, node.id); // parent and name as they are now (a parallel move may have changed them)
    const to = dest?.id ?? cur.parent_id!;
    const name = newName ?? cur.name;
    // Again under the lock: two parallel moves (a into b, b into a) both pass the check above, and the second one
    // would make a cycle that no longer hangs off the root (every recursive query over it then runs for ever).
    if ((await ancestors(to, db)).some((n) => n.id === node.id)) {
      throw new HttpError(400, 'Cannot move a folder into itself');
    }
    if (node.is_dir && to !== cur.parent_id) await assertDepth(db, to, await heightOf(db, node.id));
    const size = await sizeOf(db, node.id);
    const moved = (await one<Node>(
      `UPDATE nodes SET parent_id = $2, name = $3, etag = md5(random()::text), mime = CASE WHEN is_dir THEN mime ELSE $4 END
        WHERE id = $1 RETURNING ${COLS}`,
      [node.id, to, name, mimeOf(name)],
      db,
    ).catch(conflict))!;
    if (to === cur.parent_id) {
      await propagate(db, to, 0);
    } else {
      await propagate(db, cur.parent_id!, -size);
      await propagate(db, to, size);
    }
    return moved;
  });
}

export async function copyNode(node: Node, dest: Node, newName: string, guard?: Guard): Promise<Node> {
  if (!dest.is_dir) throw new HttpError(400, 'Destination is not a folder');
  if (node.is_dir && (await ancestors(dest.id)).some((n) => n.id === node.id)) {
    throw new HttpError(400, 'Cannot copy a folder into itself');
  }
  const created: string[] = [];
  try {
    const out = await tx(async (db) => {
      await lockChain(db, dest.id, node.id);
      await assertLive(db, dest.id, node.id);
      await guard?.(db);
      // Again under the lock: a parallel move could have put the destination inside the folder since the check above,
      // and the copy would then copy its own output without end.
      if (node.is_dir && (await ancestors(dest.id, db)).some((n) => n.id === node.id)) {
        throw new HttpError(400, 'Cannot copy a folder into itself');
      }
      if (node.is_dir) await assertDepth(db, dest.id, await heightOf(db, node.id));
      const src = await current(db, node.id); // its content now (blob, size), not the caller's copy
      const size = await sizeOf(db, node.id);
      await checkQuota(db, dest.owner, size);
      // One folder level at a time: a few statements per level instead of several per item, so a big folder is copied
      // quickly while its folders are locked. Each file's copy is a hard link (duplicateBlob).
      const copyLevel = async (items: Node[], parentOf: (n: Node) => number, nameOf: (n: Node) => string): Promise<Node[]> => {
        const blobs: (string | null)[] = [];
        for (const n of items) {
          const blob = n.blob ? await duplicateBlob(n.blob) : null;
          if (blob) created.push(blob);
          blobs.push(blob);
        }
        // Same bytes, same hash (where the source's is known yet; the queue below computes the others).
        const linked = items.flatMap((n, i) => (blobs[i] ? [[n.blob!, blobs[i]!]] : []));
        if (linked.length) {
          await q(
            `INSERT INTO blob_hashes (blob, sha256)
             SELECT c.blob, h.sha256 FROM unnest($1::text[], $2::text[]) AS c(src, blob) JOIN blob_hashes h ON h.blob = c.src
             ON CONFLICT DO NOTHING`,
            [linked.map((p) => p[0]), linked.map((p) => p[1])],
            db,
          );
        }
        return q<Node>(
          `INSERT INTO nodes (owner, parent_id, name, is_dir, size, mime, blob)
           SELECT $1, c.parent_id, c.name, c.is_dir, c.size, c.mime, c.blob
             FROM unnest($2::bigint[], $3::text[], $4::boolean[], $5::bigint[], $6::text[], $7::text[])
               AS c(parent_id, name, is_dir, size, mime, blob)
           RETURNING ${COLS}`,
          [dest.owner, items.map(parentOf), items.map(nameOf), items.map((n) => n.is_dir), items.map((n) => n.size),
            items.map((n) => (n.is_dir ? n.mime : mimeOf(nameOf(n)))), blobs],
          db,
        ).catch(conflict);
      };
      const [copy] = await copyLevel([src], () => dest.id, () => newName);
      // Source folder id → its copy's id, for the level being copied.
      let folders = src.is_dir ? new Map([[src.id, copy.id]]) : new Map<number, number>();
      while (folders.size) {
        const next = new Map<number, number>();
        // A level in pieces of 2,000 items, so a wide tree is never all in memory at once.
        for (let after = 0; ;) {
          const items = await q<Node>(
            `SELECT ${COLS} FROM nodes WHERE parent_id = ANY($1::bigint[]) AND deleted_at IS NULL AND id > $2 ORDER BY id LIMIT 2000`,
            [[...folders.keys()], after],
            db,
          );
          if (!items.length) break;
          after = items[items.length - 1].id;
          const copies = await copyLevel(items, (n) => folders.get(n.parent_id!)!, (n) => n.name);
          // Names are unique per folder, so (new parent, name) finds each copy whatever order the rows come back in.
          const byPlace = new Map(copies.map((c) => [`${c.parent_id}/${c.name}`, c.id]));
          for (const n of items) if (n.is_dir) next.set(n.id, byPlace.get(`${folders.get(n.parent_id!)}/${n.name}`)!);
        }
        folders = next;
      }
      await propagate(db, dest.id, size);
      return copy;
    });
    for (const b of created) queueHash(b); // skipped at once when the hash came along
    return out;
  } catch (e) {
    await dropBlobs(created);
    throw e;
  } finally {
    for (const b of created) unsettled.delete(b);
  }
}

export async function trashNode(node: Node): Promise<void> {
  if (node.parent_id === null) throw new HttpError(400, 'Cannot delete the root folder');
  await tx(async (db) => {
    await lockChain(db, node.id);
    // Two parallel deletes of the same item (double click, web + desktop) both pass the access check; the second
    // one would subtract the size from the folder again. A parallel move changes the parent that loses the size.
    await assertLive(db, node.id);
    const cur = await current(db, node.id);
    const size = await sizeOf(db, node.id);
    const where = pathFromChain(await ancestors(node.id, db));
    await q(
      `WITH RECURSIVE s AS (
         SELECT id FROM nodes WHERE id = $1
         UNION ALL SELECT n.id FROM nodes n JOIN s ON n.parent_id = s.id WHERE n.deleted_at IS NULL)
       UPDATE nodes SET deleted_at = now() WHERE id IN (SELECT id FROM s)`,
      [node.id],
      db,
    );
    await q(`UPDATE nodes SET trashed_root = true, trash_path = $2 WHERE id = $1`, [node.id, where], db);
    await propagate(db, cur.parent_id!, -size);
  });
}

export async function restoreNode(node: Node): Promise<Node> {
  if (!node.trashed_root) throw new HttpError(400, 'Not in trash');
  return tx(async (db) => {
    await lockChain(db, node.id);
    // A parallel restore of the same item already did it: doing it again would add its size to the folder twice.
    node = await current(db, node.id);
    if (!node.trashed_root) throw new HttpError(404, 'Not in trash');
    const size = await sizeOf(db, node.id);
    let target = node.parent_id ? await getNode(node.parent_id, db) : undefined;
    if (!target || target.deleted_at) target = await rootOf(node.owner, db);
    // Its old folder may have been moved further down since: the top folder always has room for it.
    else if (node.is_dir && (await depthOf(db, target.id)) + 1 + (await heightOf(db, node.id)) > MAX_DEPTH) target = await rootOf(node.owner, db);
    const name = await uniqueName(target.id, node.name, db, node.is_dir);
    // The item's contents first; the item itself comes back in one statement with its (possibly new) name and place.
    // Undeleting it under its old name first failed (500) whenever another item had taken that name meanwhile.
    await q(
      `WITH RECURSIVE s AS (
         SELECT id FROM nodes WHERE id = $1
         UNION ALL SELECT n.id FROM nodes n JOIN s ON n.parent_id = s.id
          WHERE n.deleted_at = (SELECT deleted_at FROM nodes WHERE id = $1) AND NOT n.trashed_root)
       UPDATE nodes SET deleted_at = NULL WHERE id IN (SELECT id FROM s) AND id <> $1`,
      [node.id],
      db,
    );
    const restored = (await one<Node>(
      `UPDATE nodes SET deleted_at = NULL, trashed_root = false, trash_path = NULL, parent_id = $2, name = $3
        WHERE id = $1 RETURNING ${COLS}`,
      [node.id, target.id, name],
      db,
    ))!;
    await propagate(db, target.id, size);
    return restored;
  });
}

/**
 * Permanently deletes a node, its subtree, versions and blobs: a user's root, or something in the trash. An item that
 * a parallel request restored meanwhile is left alone (deleting it now would also leave its size in the folders).
 */
export async function purgeNode(id: number): Promise<void> {
  const rows = await tx(async (db) => {
    await lockChain(db, id);
    const n = await getNode(id, db);
    if (!n || (n.parent_id !== null && !n.deleted_at)) return [];
    if (n.parent_id !== null) {
      // Items inside it that were deleted on their own before it (each has its own entry in Deleted files) are not
      // part of this deletion: they move to the top folder, still deleted, with their dates and old places, and can
      // be restored from there. They used to go with it. (Trashed items count in no folder's size: nothing to fix.)
      const root = await rootOf(n.owner, db);
      await q(
        `WITH RECURSIVE s AS (
           SELECT id, trashed_root FROM nodes WHERE id = $1
           UNION ALL SELECT c.id, c.trashed_root FROM nodes c JOIN s ON c.parent_id = s.id WHERE NOT s.trashed_root OR s.id = $1)
         UPDATE nodes SET parent_id = $2 WHERE id IN (SELECT id FROM s WHERE trashed_root AND id <> $1)`,
        [id, root.id],
        db,
      );
    }
    const rows = await q<{ id: string; blob: string | null }>(
      `WITH RECURSIVE s AS (
         SELECT id, blob FROM nodes WHERE id = $1
         UNION ALL SELECT n.id, n.blob FROM nodes n JOIN s ON n.parent_id = s.id)
       SELECT id::text, blob FROM s
       UNION ALL SELECT NULL, v.blob FROM versions v WHERE v.node_id IN (SELECT id FROM s)`,
      [id],
      db,
    );
    // Uploads still running into these folders would vanish with them (their rows go with the folder), and "upload
    // not found" reads as "stored" to the apps: they end as refusals instead (api/files.ts, upload_refusals).
    await q(
      `WITH gone AS (DELETE FROM uploads WHERE parent_id = ANY($1::bigint[])
                       OR share_id IN (SELECT id FROM shares WHERE node_id = ANY($1::bigint[])) RETURNING id, user_id)
       INSERT INTO upload_refusals (id, user_id, status, error)
         SELECT id, user_id, 409, 'Target folder no longer exists' FROM gone ON CONFLICT (id) DO NOTHING`,
      [rows.flatMap((r) => (r.id ? [r.id] : []))],
      db,
    );
    await q(`DELETE FROM nodes WHERE id = $1`, [id], db);
    return rows;
  });
  if (!rows.length) return;
  await dropBlobs(rows.map((r) => r.blob));
  // Office previews of the purged files (cache/previews/<id>-<etag>.pdf) go too.
  const ids = new Set(rows.map((r) => r.id).filter(Boolean));
  const previews = path.join(config.dataDir, 'cache', 'previews');
  for (const f of await readdir(previews).catch(() => [] as string[])) {
    if (ids.has(f.split('-')[0])) await rm(path.join(previews, f), { force: true });
  }
}

/**
 * Hourly job: leftovers of interrupted work. tmp/ holds request bodies being spooled and preview conversions (both
 * removed when they end, but not when the process dies); uploads/ files whose session row is gone (a crash between
 * creating the file and its row, or a row deleted with its user). Only entries untouched for a day: anything in use
 * is written to all the time.
 */
export async function cleanStorage(): Promise<void> {
  const cutoff = Date.now() - 86400_000;
  const old = async (dir: string) => {
    const out: string[] = [];
    for (const f of await readdir(dir).catch(() => [] as string[])) {
      const st = await stat(path.join(dir, f)).catch(() => null);
      if (st && st.mtimeMs < cutoff) out.push(f);
    }
    return out;
  };
  const tmp = path.join(config.dataDir, 'tmp');
  for (const f of await old(tmp)) await rm(path.join(tmp, f), { recursive: true, force: true });
  const files = await old(path.join(config.dataDir, 'uploads'));
  if (!files.length) return;
  const live = new Set((await q<{ id: string }>(`SELECT id FROM uploads WHERE id = ANY($1)`, [files])).map((u) => u.id));
  for (const f of files) if (!live.has(f)) await rm(uploadPath(f), { force: true });
}

const BLOB_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Leftover blobs removed per run (their names are held in memory until then); more wait for the next day. */
const SWEEP_MAX = 50_000;

/**
 * Which of these blobs a file or a version refers to. One statement on purpose: restoring a version moves a blob
 * from one table to the other, and a single statement sees it in one of them, whenever it looks.
 */
async function referencedBlobs(blobs: string[]): Promise<Set<string>> {
  const rows = await q<{ blob: string }>(
    `SELECT blob FROM nodes WHERE blob = ANY($1::text[]) UNION ALL SELECT blob FROM versions WHERE blob = ANY($1::text[])`, [blobs]);
  return new Set(rows.map((r) => r.blob));
}

/**
 * Sets aside stored files (DATA_DIR/blobs/xx/<uuid>) that no file and no version refers to: what a crash between
 * storing a file and saving its row leaves behind, and what dropBlobs could not remove. They used to stay for ever.
 * They are moved to DATA_DIR/leftover, not deleted; purgeLeftovers() deletes them 30 days later. Until then they can
 * be put back (into blobs/<first two characters>/): after restoring an older database backup, the files uploaded
 * since that backup are "unknown" too, and whoever then restores the right backup must still find them.
 *
 * Careful by design, since a mistake here takes someone's file away:
 * - never a blob whose save is still in progress in this process (`unsettled`);
 * - only names this server gives blobs (a UUID, in the folder of its first two characters), only regular files;
 * - only when both the change time and the modification time are older than `minAgeMs` (two days). A blob gets its
 *   row seconds after it appears in blobs/, in the transaction that follows; appearing there (a rename, a hard link or
 *   a copy) sets the change time, so a blob waiting for its transaction is never old. The modification time alone
 *   would not do: a hard link keeps the one of the file it was made from (a copy of a year-old file, an upload whose
 *   last chunk arrived yesterday);
 * - asked in the database for each folder's files, and once more for the single blob right before it is removed. A
 *   query that fails ends the run: nothing is ever removed on the strength of an answer that did not come;
 * - nothing at all when more than `maxShare` (half) of the stored files are unknown to the database. That is not what
 *   crashes leave behind: it is the wrong or an emptied database (a lost database volume, a restore still to come),
 *   and removing the files would turn that into losing everything.
 *
 * One folder at a time, so memory stays flat however many files are stored.
 */
export async function sweepBlobs(minAgeMs = 2 * 86400_000, maxShare = 0.5): Promise<{ removed: number; bytes: number }> {
  const root = path.join(config.dataDir, 'blobs');
  const cutoff = Date.now() - minAgeMs;
  const aged = async (blob: string) => {
    const st = await lstat(blobPath(blob)).catch(() => null);
    return st && st.isFile() && st.ctimeMs < cutoff && st.mtimeMs < cutoff ? st : null;
  };
  let stored = 0;
  let unknown = 0;
  const leftovers: string[] = [];
  for (const dir of (await readdir(root).catch(() => [] as string[])).sort()) {
    if (!/^[0-9a-f]{2}$/.test(dir)) continue;
    const names = (await readdir(path.join(root, dir)).catch(() => [] as string[])).filter((f) => BLOB_NAME.test(f) && f.startsWith(dir));
    stored += names.length;
    const old: string[] = [];
    for (let i = 0; i < names.length; i += 16) {
      const batch = names.slice(i, i + 16);
      const stats = await Promise.all(batch.map(aged));
      for (const [j, st] of stats.entries()) if (st) old.push(batch[j]);
    }
    for (let i = 0; i < old.length; i += 1000) {
      const batch = old.slice(i, i + 1000);
      const known = await referencedBlobs(batch);
      for (const blob of batch) {
        if (known.has(blob) || unsettled.has(blob)) continue;
        unknown++;
        if (leftovers.length < SWEEP_MAX) leftovers.push(blob);
      }
    }
  }
  if (!unknown) return { removed: 0, bytes: 0 };
  if (unknown > stored * maxShare) {
    console.warn(`${unknown} of ${stored} stored file(s) are unknown to the database: none was removed. A few leftovers are normal; `
      + `this many means the server is running on another database than the one these files belong to.`);
    return { removed: 0, bytes: 0 };
  }
  let removed = 0;
  let bytes = 0;
  const aside = path.join(config.dataDir, 'leftover');
  await mkdir(aside, { recursive: true });
  for (const blob of leftovers) {
    const st = await aged(blob);
    if (!st || unsettled.has(blob) || (await referencedBlobs([blob])).size) continue;
    try {
      await rename(blobPath(blob), path.join(aside, blob)); // all of /data is one filesystem; the move restarts its change time
    } catch (e: any) {
      if (e?.code !== 'ENOENT') console.error(`leftover blob ${blob} could not be set aside:`, e?.message);
      continue;
    }
    removed++;
    if (st.nlink <= 1) bytes += st.size; // another name of the same bytes (a copy's hard link) keeps them on disk
  }
  if (removed) {
    console.log(`set aside ${removed} stored file(s) that nothing refers to (${bytes} bytes), in ${aside}. They are deleted after `
      + `${LEFTOVER_DAYS} days; if you restore an older or newer database backup before that, move them back into blobs/ first.`);
  }
  return { removed, bytes };
}

const LEFTOVER_DAYS = 30;

/** Deletes what sweepBlobs set aside more than `maxAgeMs` (30 days) ago; the move into leftover/ started that clock. */
export async function purgeLeftovers(maxAgeMs = LEFTOVER_DAYS * 86400_000): Promise<number> {
  const aside = path.join(config.dataDir, 'leftover');
  const cutoff = Date.now() - maxAgeMs;
  let n = 0;
  for (const f of await readdir(aside).catch(() => [] as string[])) {
    if (!BLOB_NAME.test(f)) continue;
    const st = await lstat(path.join(aside, f)).catch(() => null);
    if (!st || !st.isFile() || st.ctimeMs >= cutoff) continue;
    if (await unlink(path.join(aside, f)).then(() => true, () => false)) n++;
  }
  return n;
}

/**
 * Hourly job: the sweep above, once a day (it reads the whole blob store). The time of the last run is a file next to
 * the blobs, not a row in the database: a restored database backup would bring back an old time with it, and the
 * sweep would run the moment the server starts on the restored data. For the same reason the first run on a storage
 * is a day after the server first saw it, never at once.
 */
export async function sweepBlobsDaily(): Promise<void> {
  const aside = path.join(config.dataDir, 'leftover');
  const mark = path.join(aside, '.swept');
  await mkdir(aside, { recursive: true });
  const last = await stat(mark).catch(() => null);
  if (!last) return void (await fsWriteFile(mark, ''));
  if (Date.now() - last.mtimeMs < 86400_000) return;
  await fsWriteFile(mark, new Date().toISOString());
  await sweepBlobs();
  const gone = await purgeLeftovers();
  if (gone) console.log(`deleted ${gone} leftover file(s) set aside more than ${LEFTOVER_DAYS} days ago`);
}

export async function listTrash(owner: string): Promise<Node[]> {
  return q<Node>(`SELECT ${COLS} FROM nodes WHERE owner = $1 AND trashed_root ORDER BY deleted_at DESC`, [owner]);
}

export async function expireTrash(): Promise<number> {
  const old = await q<{ id: number }>(
    `SELECT id FROM nodes WHERE trashed_root AND deleted_at < now() - make_interval(days => $1)`,
    [limits().trashDays],
  );
  for (const n of old) await purgeNode(n.id);
  return old.length;
}

// ---------------------------------------------------------------- versions

export interface Version { id: number; size: number; mtime: Date; blob: string }

export async function listVersions(nodeId: number): Promise<Version[]> {
  return q<Version>(`SELECT id, size, mtime, blob FROM versions WHERE node_id = $1 ORDER BY created_at DESC`, [nodeId]);
}

export async function restoreVersion(node: Node, versionId: number | string): Promise<Node> {
  return tx(async (db) => {
    await lockChain(db, node.id);
    await assertLive(db, node.id);
    node = (await one<Node>(`SELECT ${COLS} FROM nodes WHERE id = $1`, [node.id], db))!; // current content, not the caller's copy
    const v = await one<Version>(`SELECT id, size, mtime, blob FROM versions WHERE id = $1 AND node_id = $2`,
      [versionId, node.id], db);
    if (!v) throw new HttpError(404, 'Version not found');
    await q(`INSERT INTO versions (node_id, blob, size, mtime) VALUES ($1, $2, $3, $4)`,
      [node.id, node.blob, node.size, node.mtime], db);
    await q(`DELETE FROM versions WHERE id = $1`, [v.id], db);
    const updated = (await one<Node>(
      `UPDATE nodes SET blob = $2, size = $3, mtime = now(), etag = md5(random()::text) WHERE id = $1 RETURNING ${COLS}`,
      [node.id, v.blob, v.size],
      db,
    ))!;
    await propagate(db, node.parent_id!, v.size - node.size);
    return updated;
  });
}

// ---------------------------------------------------------------- views

let unaccent: Promise<boolean> | null = null;
/** PostgreSQL's unaccent (a trusted extension the database owner may add); without it, search stays accent-exact. */
function unaccentAvailable(): Promise<boolean> {
  return (unaccent ??= q(`CREATE EXTENSION IF NOT EXISTS unaccent`).then(() => true, (e) => {
    console.warn(`search ignores accents only with PostgreSQL's unaccent extension: ${e.message}`);
    return false;
  }));
}

export const SEARCH_LIMIT = 200;

/**
 * Names containing `text`, in the user's own files and in folders shared with them. Accents and case are ignored
 * ("cafe" finds "Café") and the text is compared in the same Unicode form the names are stored in.
 */
export async function searchNodes(user: string, text: string): Promise<Node[]> {
  const pattern = '%' + text.normalize('NFC').replace(/[\\%_]/g, (c) => '\\' + c) + '%';
  const accentFree = await unaccentAvailable();
  const match = (col: string) => (accentFree ? `unaccent(${col}) ILIKE unaccent($2)` : `${col} ILIKE $2`);
  // Own files and shared ones are searched apart and then put together. One query with "owner = me OR id IN
  // (shared)" made the planner scan everybody's files and re-read the shared tree for every match: minutes on a big
  // server, holding a database connection. The time limit keeps any search from doing that again.
  try {
    return await tx(async (db) => {
      await q(`SET LOCAL statement_timeout = '20s'`, [], db);
      return q<Node>(
        `WITH RECURSIVE shared AS (
           SELECT n.id FROM nodes n JOIN shares s ON s.node_id = n.id
            WHERE n.deleted_at IS NULL AND n.owner <> $1
              -- A disabled account's shares stop working (as in access()): its files are not found either.
              AND NOT EXISTS (SELECT 1 FROM users o WHERE o.id = s.owner AND o.disabled)
              AND ((s.type = 'user' AND s.share_with = $1)
                OR (s.type = 'group' AND s.share_with IN (SELECT group_id FROM group_members WHERE user_id = $1)))
           UNION
           SELECT c.id FROM nodes c JOIN shared t ON c.parent_id = t.id WHERE c.deleted_at IS NULL)
         SELECT ${COLS} FROM (
           SELECT ${COLS} FROM nodes WHERE owner = $1 AND deleted_at IS NULL AND parent_id IS NOT NULL AND ${match('name')}
           UNION ALL
           SELECT ${COLS.split(', ').map((c) => 'n.' + c).join(', ')} FROM shared t JOIN nodes n ON n.id = t.id
            WHERE n.deleted_at IS NULL AND ${match('n.name')}
         ) found ORDER BY is_dir DESC, lower(name) LIMIT ${SEARCH_LIMIT}`,
        [user, pattern],
        db,
      );
    });
  } catch (e: any) {
    if (e?.code === '57014') throw new HttpError(503, 'The search took too long. Try a longer part of the name.');
    throw e;
  }
}

/** How many opened files each person's Recent remembers. */
export const OPENS_KEPT = 200;

/** A person opened a file in a viewer: it moves to the top of their Recent (also a file someone shared with them). */
export async function noteOpened(userId: string, nodeId: number): Promise<void> {
  await q(
    `INSERT INTO file_opens (user_id, node_id) VALUES ($1, $2)
       ON CONFLICT (user_id, node_id) DO UPDATE SET opened_at = now()`,
    [userId, nodeId],
  );
  await q(
    `DELETE FROM file_opens WHERE user_id = $1 AND node_id IN
       (SELECT node_id FROM file_opens WHERE user_id = $1 ORDER BY opened_at DESC OFFSET ${OPENS_KEPT})`,
    [userId],
  );
}

/**
 * Recent: the person's own files by when they last changed, together with the files they opened (their own or shared
 * with them, while they still have access), newest first, 100 at most. `recentAt` = the time the list is ordered by.
 */
export async function recentFiles(userId: string): Promise<(Node & { recentAt: Date })[]> {
  // Own files the person removed from Recent (or cleared it) stay out until they change again; opened files leave
  // Recent with their file_opens row (hideRecent, clearRecent), so an opening after that brings them back.
  const own = await q<Node>(
    `SELECT ${COLS.split(', ').map((c) => 'n.' + c).join(', ')} FROM nodes n
      WHERE n.owner = $1 AND n.deleted_at IS NULL AND NOT n.is_dir
        AND n.mtime > coalesce((SELECT recent_cleared_at FROM users WHERE id = $1), '-infinity')
        AND NOT EXISTS (SELECT 1 FROM recent_hidden h WHERE h.user_id = $1 AND h.node_id = n.id AND h.hidden_at >= n.mtime)
      ORDER BY n.mtime DESC LIMIT 100`,
    [userId],
  );
  const opened = await q<Node & { opened_at: Date }>(
    `SELECT ${COLS.split(', ').map((c) => 'n.' + c).join(', ')}, o.opened_at
       FROM file_opens o JOIN nodes n ON n.id = o.node_id
      WHERE o.user_id = $1 AND n.deleted_at IS NULL AND NOT n.is_dir
      ORDER BY o.opened_at DESC LIMIT ${OPENS_KEPT}`,
    [userId],
  );
  const byId = new Map<number, Node & { recentAt: Date }>();
  for (const n of own) byId.set(n.id, { ...n, recentAt: n.mtime });
  for (const { opened_at, ...n } of opened) {
    const known = byId.get(n.id);
    if (known) {
      if (opened_at > known.recentAt) known.recentAt = opened_at;
      continue;
    }
    if (n.owner !== userId && !(await access(userId, n))) continue;
    byId.set(n.id, { ...n, recentAt: opened_at });
  }
  return [...byId.values()].sort((a, b) => b.recentAt.getTime() - a.recentAt.getTime() || b.id - a.id).slice(0, 100);
}

/** "Remove from Recent": these files leave the person's Recent (their own, or opened ones); the files are untouched. */
export async function hideRecent(userId: string, ids: (number | string)[]): Promise<void> {
  if (!ids.length) return;
  await tx(async (c) => {
    await c.query(`DELETE FROM file_opens WHERE user_id = $1 AND node_id = ANY($2::bigint[])`, [userId, ids]);
    await c.query(
      `INSERT INTO recent_hidden (user_id, node_id)
         SELECT $1, id FROM nodes WHERE id = ANY($2::bigint[]) AND owner = $1
       ON CONFLICT (user_id, node_id) DO UPDATE SET hidden_at = now()`,
      [userId, ids],
    );
  });
}

/** "Clear Recent": everything in it now leaves; files changed or opened later show up again. */
export async function clearRecent(userId: string): Promise<void> {
  await tx(async (c) => {
    await c.query(`UPDATE users SET recent_cleared_at = now() WHERE id = $1`, [userId]);
    await c.query(`DELETE FROM file_opens WHERE user_id = $1`, [userId]);
    await c.query(`DELETE FROM recent_hidden WHERE user_id = $1`, [userId]);
  });
}

export async function favoriteNodes(userId: string): Promise<Node[]> {
  const rows = await q<Node>(
    `SELECT ${COLS.split(', ').map((c) => 'n.' + c).join(', ')}
       FROM favorites f JOIN nodes n ON n.id = f.node_id
      WHERE f.user_id = $1 AND n.deleted_at IS NULL ORDER BY n.is_dir DESC, lower(n.name)`,
    [userId],
  );
  const out: Node[] = [];
  for (const n of rows) if (await access(userId, n)) out.push(n);
  return out;
}

/** The owner's top folders, the ones changed most lately first (Home's "Quick access"). */
export async function topFolders(owner: string, limit = 4): Promise<Node[]> {
  const root = await rootOf(owner);
  return q<Node>(
    `SELECT ${COLS} FROM nodes WHERE parent_id = $1 AND deleted_at IS NULL AND is_dir ORDER BY mtime DESC, lower(name) LIMIT $2`,
    [root.id, limit],
  );
}

/** How many live items each of these folders holds (not counting what is inside the items). */
export async function childCounts(ids: number[]): Promise<Map<number, number>> {
  if (!ids.length) return new Map();
  const rows = await q<{ parent_id: number; n: string }>(
    `SELECT parent_id, count(*) AS n FROM nodes WHERE parent_id = ANY($1) AND deleted_at IS NULL GROUP BY parent_id`,
    [ids],
  );
  return new Map(rows.map((r) => [Number(r.parent_id), Number(r.n)]));
}

/** Decorates nodes with per-user flags for the JSON API. */
export async function toJson(nodes: Node[], userId: string) {
  const ids = nodes.map((n) => n.id);
  const favs = new Set(
    (await q<{ node_id: number }>(`SELECT node_id FROM favorites WHERE user_id = $1 AND node_id = ANY($2)`, [userId, ids]))
      .map((r) => r.node_id),
  );
  const shared = new Set(
    (await q<{ node_id: number }>(`SELECT DISTINCT node_id FROM shares WHERE node_id = ANY($1)`, [ids])).map((r) => r.node_id),
  );
  const blobs = nodes.map((n) => n.blob).filter((b): b is string => !!b);
  const hashes = new Map(
    blobs.length
      ? (await q<{ blob: string; sha256: string }>(`SELECT blob, sha256 FROM blob_hashes WHERE blob = ANY($1)`, [blobs]))
        .map((r) => [r.blob, r.sha256])
      : [],
  );
  return nodes.map((n) => ({
    id: n.id,
    name: n.name,
    isDir: n.is_dir,
    size: n.size,
    mime: n.is_dir ? 'inode/directory' : n.mime,
    etag: n.etag,
    mtime: n.mtime,
    owner: n.owner,
    parentId: n.parent_id,
    favorite: favs.has(n.id),
    shared: shared.has(n.id),
    // Files only: hex SHA-256 of the content, null while it is still being computed in the background.
    sha256: n.is_dir ? undefined : (n.blob && hashes.get(n.blob)) || null,
  }));
}

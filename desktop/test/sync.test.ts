// Sync engine against a running Cloudy server, with two engines playing two computers sharing one server folder.
//   CLOUDY_TEST_URL=http://localhost:8080 CLOUDY_TEST_USER=admin CLOUDY_TEST_PASSWORD=… npm test
// Without CLOUDY_TEST_URL the tests are skipped.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rename, rm, symlink, chmod, lstat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Api, ApiError } from '../src/main/api.ts';
import { uploadLimit, downloadLimit } from '../src/main/throttle.ts';
import { SyncEngine, stateFitsServer, packState, unpackState, type SyncState } from '../src/main/sync.ts';

const URL = process.env.CLOUDY_TEST_URL;
const skip = !URL && 'CLOUDY_TEST_URL not set';

/** Whether this account may create symlinks (Windows: only with Developer Mode or as administrator). Without it the
 * tests that need one are skipped and say why, instead of failing with EPERM while setting up. */
async function symlinksAllowed(): Promise<boolean> {
  const dir = await mkdtemp(path.join(tmpdir(), 'cloudy-link-'));
  try {
    await mkdir(path.join(dir, 'to'));
    await symlink(path.join(dir, 'to'), path.join(dir, 'from'), 'dir');
    return true;
  } catch {
    return false;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const noLinks = !(await symlinksAllowed()) && 'this account may not create symlinks (Windows without Developer Mode)';
let api: Api;
let token: string;
let rootId: number;

before(async () => {
  if (skip) return;
  const r = await Api.login(URL!, process.env.CLOUDY_TEST_USER ?? 'admin', process.env.CLOUDY_TEST_PASSWORD ?? '', undefined, 'sync test');
  token = r.token;
  api = new Api(URL!, token);
  rootId = r.user.rootId;
});

/** A fresh server folder and two computers syncing it. */
/** `batch: false`: never small-file batches (tests of the single upload path, which they replace with fakes). */
async function setup(name: string, opts: { confirm?: (n: number) => boolean; now?: () => Date; batch?: boolean } = {}) {
  const folder = await api.mkdir(rootId, `sync-test-${name}-${Date.now()}`);
  const make = async (label: string) => {
    const dir = await mkdtemp(path.join(tmpdir(), `cloudy-${label}-`));
    let state: SyncState | null = null;
    const trashed: string[] = [];
    const confirms: number[] = [];
    const engine = new SyncEngine({
      api: new Api(URL!, token), root: dir, rootId: folder.id, live: false, now: opts.now,
      saveState: async (s) => { state = structuredClone(s); },
      trash: async (f) => { trashed.push(path.relative(dir, f).split(path.sep).join('/')); await rm(f, { recursive: true, force: true }); },
      confirmDeletes: async (n) => { confirms.push(n); return opts.confirm ? opts.confirm(n) : true; },
    });
    if (opts.batch === false) engine.api.batchLimits = async () => null;
    const sync = async () => {
      await engine.sync();
      assert.equal(engine.status.phase, 'idle', engine.status.error);
      return engine.problems;
    };
    return { dir, engine, sync, trashed, confirms, get state() { return state; } };
  };
  return { folder, a: await make('a'), b: await make('b') };
}

async function tree(dir: string, rel = ''): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const e of await readdir(path.join(dir, rel), { withFileTypes: true })) {
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) { out[p + '/'] = ''; Object.assign(out, await tree(dir, p)); } else out[p] = await readFile(path.join(dir, p), 'utf8');
  }
  return out;
}

const later = () => new Promise((r) => setTimeout(r, 20)); // distinct mtimes

test('uploads, downloads and edits both ways', { skip }, async () => {
  const { a, b } = await setup('basic');
  await mkdir(path.join(a.dir, 'Docs/Deep'), { recursive: true });
  await writeFile(path.join(a.dir, 'Docs/hello.txt'), 'hello');
  await writeFile(path.join(a.dir, 'Docs/Deep/empty.txt'), '');
  await writeFile(path.join(a.dir, 'top.md'), '# top');
  await writeFile(path.join(a.dir, '.DS_Store'), 'ignored');
  assert.deepEqual(await a.sync(), []);
  await b.sync();
  assert.deepEqual(await tree(b.dir), { 'Docs/': '', 'Docs/Deep/': '', 'Docs/Deep/empty.txt': '', 'Docs/hello.txt': 'hello', 'top.md': '# top' });

  await later();
  await writeFile(path.join(b.dir, 'Docs/hello.txt'), 'hello from b');
  await b.sync();
  await a.sync();
  assert.equal(await readFile(path.join(a.dir, 'Docs/hello.txt'), 'utf8'), 'hello from b');

  // nothing left to do: another pass changes nothing
  const before = structuredClone(a.state!.base);
  await a.sync();
  assert.deepEqual(a.state!.base, before);
});

test('renames and moves are repeated, not re-transferred', { skip }, async () => {
  const { a, b } = await setup('move');
  await mkdir(path.join(a.dir, 'Old'), { recursive: true });
  await writeFile(path.join(a.dir, 'Old/one.txt'), '1');
  await writeFile(path.join(a.dir, 'Old/two.txt'), '2');
  await a.sync();
  await b.sync();
  const id = a.state!.base['Old/one.txt'].id;

  await rename(path.join(a.dir, 'Old'), path.join(a.dir, 'New'));
  await mkdir(path.join(a.dir, 'Archive'));
  await rename(path.join(a.dir, 'New/two.txt'), path.join(a.dir, 'Archive/two.txt'));
  await a.sync();
  assert.equal(a.state!.base['New/one.txt'].id, id, 'same server file, moved');
  await b.sync();
  assert.deepEqual(await tree(b.dir), { 'Archive/': '', 'Archive/two.txt': '2', 'New/': '', 'New/one.txt': '1' });
  assert.deepEqual(b.trashed, [], 'moved, not deleted and downloaded');
  assert.equal(b.state!.base['New/one.txt'].id, id);
});

test('deletions go to the trash on the other side', { skip }, async () => {
  const { a, b } = await setup('delete');
  await mkdir(path.join(a.dir, 'Gone'), { recursive: true });
  await writeFile(path.join(a.dir, 'Gone/x.txt'), 'x');
  await writeFile(path.join(a.dir, 'keep.txt'), 'k');
  await writeFile(path.join(a.dir, 'bye.txt'), 'b');
  await a.sync();
  await b.sync();
  await rm(path.join(b.dir, 'Gone'), { recursive: true });
  await rm(path.join(b.dir, 'bye.txt'));
  await b.sync();
  await a.sync();
  assert.deepEqual(await tree(a.dir), { 'keep.txt': 'k' });
  assert.deepEqual(a.trashed.sort(), ['Gone', 'bye.txt']);
  const trash = await api.json<{ name: string }[]>('GET', '/api/trash');
  assert.ok(trash.some((t) => t.name === 'bye.txt'), 'in the server trash');
});

test('edits on both sides keep both copies', { skip }, async () => {
  const { a, b } = await setup('conflict');
  await writeFile(path.join(a.dir, 'note.txt'), 'base');
  await a.sync();
  await b.sync();
  await later();
  await writeFile(path.join(a.dir, 'note.txt'), 'from a!');
  await writeFile(path.join(b.dir, 'note.txt'), 'from b, longer');
  await a.sync();
  await b.sync();
  await a.sync();
  const ta = await tree(a.dir);
  const tb = await tree(b.dir);
  assert.deepEqual(ta, tb);
  assert.equal(ta['note.txt'], 'from a!');
  const copy = Object.keys(tb).find((k) => k.startsWith('note (conflicted copy '));
  assert.ok(copy && tb[copy] === 'from b, longer', 'b’s version kept as a conflicted copy');
});

test('a save made while the server copy of a conflict downloads is kept as a copy too', { skip }, async () => {
  const { a, b } = await setup('conflict-save');
  await writeFile(path.join(a.dir, 'note.txt'), 'base');
  await a.sync();
  await b.sync();
  await later();
  await writeFile(path.join(a.dir, 'note.txt'), 'from a!');
  await writeFile(path.join(b.dir, 'note.txt'), 'from b, longer');
  await a.sync();
  // The program on b saves once more while the server's copy is on its way (a long download in real life).
  const real = b.engine.api.download.bind(b.engine.api);
  b.engine.api.download = async (id, dest, signal) => {
    await real(id, dest, signal);
    await writeFile(path.join(b.dir, 'note.txt'), 'saved again on b during the download');
  };
  await b.sync();
  b.engine.api.download = real;
  const tb = await tree(b.dir);
  assert.equal(tb['note.txt'], 'from a!');
  const copies = Object.entries(tb).filter(([k]) => k.startsWith('note (conflicted copy ')).map(([, v]) => v);
  assert.deepEqual(copies, ['saved again on b during the download'], 'the later save is kept, not replaced by the download');
});

test('first sync of identical files compares them instead of making copies', { skip }, async () => {
  const { a, b } = await setup('compare');
  await writeFile(path.join(a.dir, 'same.txt'), 'identical');
  await writeFile(path.join(a.dir, 'diff.txt'), 'version A');
  await a.sync();
  await writeFile(path.join(b.dir, 'same.txt'), 'identical');
  await writeFile(path.join(b.dir, 'diff.txt'), 'version B');
  await b.sync();
  const tb = await tree(b.dir);
  assert.equal(Object.keys(tb).filter((k) => k.startsWith('same')).length, 1);
  assert.equal(tb['diff.txt'], 'version A');
  assert.ok(Object.keys(tb).some((k) => k.startsWith('diff (conflicted copy ')));
});

test('large files go up and down in chunks', { skip }, async () => {
  const { a, b } = await setup('large');
  const big = Buffer.alloc(9 * 1024 * 1024 + 123, 7);
  big.write('start', 0);
  big.write('end', big.length - 3);
  await writeFile(path.join(a.dir, 'big.bin'), big);
  await a.sync();
  await b.sync();
  assert.ok((await readFile(path.join(b.dir, 'big.bin'))).equals(big));
});

test('mass deletions ask first, and "no" puts the files back', { skip }, async () => {
  const { a, b } = await setup('mass', { confirm: () => false });
  await mkdir(path.join(a.dir, 'Many'));
  for (let i = 0; i < 120; i++) await writeFile(path.join(a.dir, `Many/f${i}.txt`), String(i));
  await a.sync();
  await b.sync();
  await rm(path.join(b.dir, 'Many'), { recursive: true });
  await b.sync();
  assert.deepEqual(b.confirms, [120]);
  await b.sync();
  assert.equal((await readdir(path.join(b.dir, 'Many'))).length, 120, 'downloaded again');
  await a.sync();
  assert.equal((await readdir(path.join(a.dir, 'Many'))).length, 120);
});

test('deleting well under half of the files at once asks too', { skip }, async () => {
  const { a, b } = await setup('mass-part', { confirm: () => false });
  await mkdir(path.join(a.dir, 'Many'));
  await mkdir(path.join(a.dir, 'Rest'));
  for (let i = 0; i < 100; i++) await writeFile(path.join(a.dir, `Many/f${i}.txt`), String(i));
  for (let i = 0; i < 150; i++) await writeFile(path.join(a.dir, `Rest/f${i}.txt`), String(i));
  await a.sync();
  await b.sync();
  for (let i = 0; i < 5; i++) await rm(path.join(b.dir, `Rest/f${i}.txt`));
  await b.sync();
  assert.deepEqual(b.confirms, [], 'a few files: no question');
  // 100 of 245 files: a folder on a disk that was unplugged looks like this. It used to need half of all files.
  await rm(path.join(b.dir, 'Many'), { recursive: true });
  await b.sync();
  assert.deepEqual(b.confirms, [100]);
  await b.sync();
  assert.equal((await readdir(path.join(b.dir, 'Many'))).length, 100, '"Keep the files": downloaded again');
});

test('server-side rename and selective sync', { skip }, async () => {
  const { a } = await setup('remote');
  await mkdir(path.join(a.dir, 'Photos'));
  await mkdir(path.join(a.dir, 'Work'));
  await writeFile(path.join(a.dir, 'Photos/p.jpg'), 'jpg');
  await writeFile(path.join(a.dir, 'Work/w.txt'), 'w');
  await a.sync();
  await api.move(a.state!.base['Work/w.txt'].id!, a.state!.base['Photos'].id!, 'renamed.txt');
  await a.sync();
  assert.deepEqual(await tree(a.dir), { 'Photos/': '', 'Photos/p.jpg': 'jpg', 'Photos/renamed.txt': 'w', 'Work/': '' });
  assert.deepEqual(a.trashed, []);

  await a.engine.setExcluded(['Photos']);
  await a.sync();
  assert.deepEqual(await tree(a.dir), { 'Work/': '' }, 'excluded folder removed here only');
  const listing = await api.node(a.state!.rootId);
  assert.ok(listing.children!.some((c) => c.name === 'Photos'), 'still on the server');
  await a.engine.setExcluded([]);
  await a.sync();
  assert.equal(await readFile(path.join(a.dir, 'Photos/renamed.txt'), 'utf8'), 'w');
});

test('no server: offline, nothing touched', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cloudy-offline-'));
  await writeFile(path.join(dir, 'keep.txt'), 'k');
  const engine = new SyncEngine({
    api: new Api('http://127.0.0.1:9', 'token'), root: dir, rootId: 1, live: false,
    state: { rootId: 1, base: { 'keep.txt': { dir: false, id: 5, etag: 'e', size: 1, mtime: 1 } }, folders: {} },
    saveState: async () => {}, trash: async () => { throw new Error('must not delete'); },
  });
  await engine.sync();
  engine.stop();
  assert.equal(engine.status.phase, 'offline');
  assert.equal(await readFile(path.join(dir, 'keep.txt'), 'utf8'), 'k');
});

test('sync folder missing (drive not mounted): stops instead of deleting on the server', async () => {
  let deleted = false;
  const api = new Api('http://127.0.0.1:9', 'token');
  api.trash = async () => { deleted = true; };
  const engine = new SyncEngine({
    api, root: path.join(tmpdir(), `cloudy-missing-${Date.now()}`), rootId: 1, live: false,
    state: { rootId: 1, base: { 'a.txt': { dir: false, id: 5, etag: 'e', size: 1, mtime: 1 } }, folders: {} },
    saveState: async () => {}, trash: async () => {},
  });
  await engine.sync();
  engine.stop();
  assert.equal(engine.status.phase, 'error');
  assert.match(engine.status.error ?? '', /Folder not found/);
  assert.equal(deleted, false);
});

test('paths the scan cannot read are left alone on the server', { skip: skip || noLinks }, async () => {
  const { a, b } = await setup('unknown');
  await mkdir(path.join(a.dir, 'Photos'));
  await writeFile(path.join(a.dir, 'Photos/p.txt'), 'p');
  await mkdir(path.join(a.dir, 'Locked'));
  await writeFile(path.join(a.dir, 'Locked/l.txt'), 'l');
  await writeFile(path.join(a.dir, 'note.txt'), 'n');
  await a.sync();

  // Photos moved to an external disk and replaced by a symlink; Locked made unreadable: neither is "deleted".
  const elsewhere = await mkdtemp(path.join(tmpdir(), 'cloudy-elsewhere-'));
  await rename(path.join(a.dir, 'Photos'), path.join(elsewhere, 'Photos'));
  await symlink(path.join(elsewhere, 'Photos'), path.join(a.dir, 'Photos'));
  await chmod(path.join(a.dir, 'Locked'), 0o000);
  try {
    // Windows: chmod only sets the read-only flag, the folder stays readable; then there is nothing to report.
    const locked = await readdir(path.join(a.dir, 'Locked')).then(() => false, () => true);
    const problems = await a.sync();
    if (locked) assert.ok(problems.some((p) => p.path === 'Locked'), 'unreadable folder is reported');
  } finally {
    await chmod(path.join(a.dir, 'Locked'), 0o755);
  }
  await b.sync();
  assert.deepEqual(await tree(b.dir), { 'Locked/': '', 'Locked/l.txt': 'l', 'Photos/': '', 'Photos/p.txt': 'p', 'note.txt': 'n' }, 'still all on the server');

  // readable again: back to normal, nothing lost
  await a.sync();
  assert.deepEqual(a.trashed, []);
});

test('a second spelling of a name on the server does not delete the local file', { skip, }, async () => {
  const { a, folder } = await setup('case');
  await writeFile(path.join(a.dir, 'Photo.jpg'), 'one');
  await a.sync();
  const dup = await api.mkdir(folder.id, 'photo.jpg'); // the web app allows it; macOS/Windows cannot hold both
  const engine = new SyncEngine({
    api, root: a.dir, rootId: folder.id, live: false, platform: 'darwin', state: a.state!,
    saveState: async () => {}, trash: async () => { throw new Error('must not delete'); },
  });
  await engine.sync();
  assert.equal(engine.status.phase, 'idle', engine.status.error);
  assert.ok(engine.problems.some((p) => p.path.toLowerCase() === 'photo.jpg'), 'the duplicate is reported');
  assert.equal(await readFile(path.join(a.dir, 'Photo.jpg'), 'utf8'), 'one');
  const listing = await api.node(folder.id);
  assert.equal(listing.children!.filter((c) => c.name.toLowerCase() === 'photo.jpg').length, 2, 'nothing removed on the server');
  await api.trash(dup.id);
});

// ---------------------------------------------------------------- regression tests (review 2026-11-04)

/** How the temp folder's filesystem compares names (APFS: both true; ext4: both false). */
async function folding(): Promise<{ caseFold: boolean; normFold: boolean }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'cloudy-fold-'));
  await writeFile(path.join(dir, 'xé'), '');
  const exists = async (n: string) => !!(await lstat(path.join(dir, n)).catch(() => null));
  const out = { caseFold: await exists('XÉ'), normFold: await exists('xé') };
  await rm(dir, { recursive: true, force: true });
  return out;
}
const fold = await folding();
const noCaseFold = skip || (!fold.caseFold && 'the temp folder is case-sensitive');
const noNormFold = skip || (!fold.normFold && 'the temp folder does not fold Unicode forms');

/** Server listing of a folder, by name. */
async function names(id: number): Promise<string[]> {
  return ((await api.node(id)).children ?? []).map((c) => c.name).sort();
}

test('Electron network errors (net::ERR_*) mean offline, and nothing is touched', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cloudy-netfail-'));
  await writeFile(path.join(dir, 'keep.txt'), 'k');
  const fetchImpl = async () => { throw new Error('net::ERR_INTERNET_DISCONNECTED'); };
  const engine = new SyncEngine({
    api: new Api('https://cloud.example', 'token', 'test', fetchImpl), root: dir, rootId: 1, live: false,
    state: { rootId: 1, base: { 'keep.txt': { dir: false, id: 5, etag: 'e', size: 1, mtime: 1 } }, folders: {} },
    saveState: async () => {}, trash: async () => { throw new Error('must not delete'); },
  });
  await engine.sync();
  await engine.stop();
  assert.equal(engine.status.phase, 'offline');
  assert.equal(await readFile(path.join(dir, 'keep.txt'), 'utf8'), 'k');
});

test('live events: a stream that goes silent ends (so the engine reconnects) instead of hanging', async () => {
  const fetchImpl = async (_url: string, init?: RequestInit) => new Response(new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode('retry: 5000\n\n'));
      init?.signal?.addEventListener('abort', () => c.error(init.signal!.reason));
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } });
  const t0 = Date.now();
  await assert.rejects(new Api('https://cloud.example', 't', 'test', fetchImpl).events(() => {}, new AbortController().signal, 300),
    (e: any) => e.code === 'ETIMEDOUT');
  assert.ok(Date.now() - t0 < 5000);
});

test('storage full (507) on one upload does not stop the downloads of the same cycle', { skip }, async () => {
  const { a, b } = await setup('quota', { batch: false });
  await writeFile(path.join(a.dir, 'from-a.txt'), 'a');
  await a.sync();
  await writeFile(path.join(b.dir, 'from-b.txt'), 'b');
  b.engine.api.upload = async () => { throw new ApiError(507, 'Storage quota exceeded'); };
  const problems = await b.sync(); // asserts phase idle, not "error"
  assert.ok(problems.some((p) => p.path === 'from-b.txt' && /quota/i.test(p.message)));
  assert.equal(await readFile(path.join(b.dir, 'from-a.txt'), 'utf8'), 'a', 'downloaded anyway');
});

test('a folder deleted on the server while a file was added to it here comes back with that file', { skip }, async () => {
  const { a, b, folder } = await setup('trashed-parent');
  await mkdir(path.join(a.dir, 'Proj'));
  await writeFile(path.join(a.dir, 'Proj/old.txt'), 'old');
  await a.sync();
  await api.trash(a.state!.base['Proj'].id!);
  await writeFile(path.join(a.dir, 'Proj/new.txt'), 'new');
  assert.deepEqual(await a.sync(), []);
  await a.sync();
  assert.deepEqual(await names(folder.id), ['Proj']);
  await b.sync();
  assert.deepEqual(await tree(b.dir), { 'Proj/': '', 'Proj/new.txt': 'new' }, 'the new file reached the server');
  assert.deepEqual(a.trashed, ['Proj/old.txt'], 'the file deleted on the server went to the trash here');
});

test('two conflicts on the same file in the same second keep every copy', { skip }, async () => {
  const fixed = () => new Date(2026, 10, 4, 12, 0, 0);
  const { a, b } = await setup('conflict-twice', { now: fixed });
  await writeFile(path.join(a.dir, 'note.txt'), 'base');
  await a.sync();
  await b.sync();
  for (const round of ['1', '2']) {
    await later();
    await writeFile(path.join(a.dir, 'note.txt'), `a${round}`);
    await writeFile(path.join(b.dir, 'note.txt'), `from b, round ${round}`);
    await a.sync();
    await b.sync();
  }
  const tb = await tree(b.dir);
  const copies = Object.entries(tb).filter(([k]) => k.startsWith('note (conflicted copy ')).map(([, v]) => v).sort();
  assert.deepEqual(copies, ['from b, round 1', 'from b, round 2']);
  assert.equal(tb['note.txt'], 'a2');
});

test('a short download never replaces the local file', { skip }, async () => {
  const { a, b } = await setup('short');
  await writeFile(path.join(a.dir, 'doc.txt'), 'first version');
  await a.sync();
  await b.sync();
  await later();
  await writeFile(path.join(a.dir, 'doc.txt'), 'second version, longer');
  await a.sync();
  const real = b.engine.api.download.bind(b.engine.api);
  b.engine.api.download = async (id, dest) => { await writeFile(dest, 'second'); }; // cut off, but "successful"
  const problems = await b.sync();
  assert.ok(problems.some((p) => p.path === 'doc.txt'), 'reported');
  assert.equal(await readFile(path.join(b.dir, 'doc.txt'), 'utf8'), 'first version', 'not replaced by the short copy');
  b.engine.api.download = real;
  await b.sync();
  assert.equal(await readFile(path.join(b.dir, 'doc.txt'), 'utf8'), 'second version, longer');
});

test('a folder deleted on the server is not removed here when a file was added to it during the cycle', { skip }, async () => {
  const { a, b } = await setup('late-add');
  await mkdir(path.join(a.dir, 'Gone'));
  await writeFile(path.join(a.dir, 'Gone/x.txt'), 'x');
  await a.sync();
  await b.sync();
  await rm(path.join(b.dir, 'Gone'), { recursive: true });
  await b.sync();
  const scan = a.engine.scanLocal.bind(a.engine);
  a.engine.scanLocal = async () => {
    const out = await scan();
    await writeFile(path.join(a.dir, 'Gone/late.txt'), 'written after the scan'); // e.g. saved while files transfer
    return out;
  };
  await a.sync();
  a.engine.scanLocal = scan;
  assert.ok(!a.trashed.includes('Gone'), 'the folder was not removed as a whole');
  assert.equal(await readFile(path.join(a.dir, 'Gone/late.txt'), 'utf8'), 'written after the scan');
  await a.sync();
  await b.sync();
  assert.deepEqual(await tree(b.dir), { 'Gone/': '', 'Gone/late.txt': 'written after the scan' });
});

test('excluding a folder that has changes not on the server yet keeps it on this computer', { skip }, async () => {
  const { a, folder } = await setup('exclude-kept');
  await mkdir(path.join(a.dir, 'Photos'));
  await writeFile(path.join(a.dir, 'Photos/p.jpg'), 'p');
  await mkdir(path.join(a.dir, 'Work'));
  await writeFile(path.join(a.dir, 'Work/w.txt'), 'w');
  await a.sync();
  await writeFile(path.join(a.dir, 'Photos/new.jpg'), 'not uploaded yet');
  const kept: string[] = [];
  a.engine.on('kept', (f: string) => kept.push(f));
  await a.engine.setExcluded(['Photos', 'Work']);
  await a.sync();
  assert.deepEqual(kept, ['Photos']);
  assert.deepEqual(a.trashed, ['Work'], 'the unchanged folder is removed here');
  assert.equal(await readFile(path.join(a.dir, 'Photos/new.jpg'), 'utf8'), 'not uploaded yet');
  assert.deepEqual(await names(folder.id), ['Photos', 'Work'], 'both stay on the server');
});

test('an emptied sync folder (e.g. a disk not mounted) asks before deleting on the server, even with few files', { skip }, async () => {
  const { a, folder } = await setup('emptied', { confirm: () => false });
  for (const n of ['1.txt', '2.txt', '3.txt']) await writeFile(path.join(a.dir, n), n);
  await a.sync();
  for (const n of ['1.txt', '2.txt', '3.txt']) await rm(path.join(a.dir, n));
  await a.sync();
  assert.deepEqual(a.confirms, [3]);
  assert.deepEqual(await names(folder.id), ['1.txt', '2.txt', '3.txt']);
  await a.sync();
  assert.deepEqual(Object.keys(await tree(a.dir)).sort(), ['1.txt', '2.txt', '3.txt'], 'copied back');
});

test('a listing that fails while walking (404) leaves the files in that folder alone', { skip }, async () => {
  const { a } = await setup('walk-404');
  await mkdir(path.join(a.dir, 'F'));
  await writeFile(path.join(a.dir, 'F/one.txt'), '1');
  await a.sync();
  const fid = a.state!.base['F'].id!;
  const real = a.engine.api.node;
  a.engine.api.node = async (id) => { if (id === fid) throw new ApiError(404, 'Not found'); return real(id); };
  a.engine.state.folders = {}; // listings are read again
  await a.sync();
  a.engine.api.node = real;
  assert.deepEqual(a.trashed, []);
  assert.equal(await readFile(path.join(a.dir, 'F/one.txt'), 'utf8'), '1');
});

test('a sync state from another folder is not applied to this one', { skip }, async () => {
  const { a, b } = await setup('other-root');
  await writeFile(path.join(a.dir, 'a.txt'), 'a');
  await a.sync();
  const dir = await mkdtemp(path.join(tmpdir(), 'cloudy-other-'));
  const engine = new SyncEngine({
    api, root: dir, rootId: a.state!.rootId, live: false, state: structuredClone(a.state!),
    saveState: async () => {}, trash: async () => { throw new Error('must not delete'); },
  });
  await engine.sync();
  assert.equal(engine.status.phase, 'idle', engine.status.error);
  assert.equal(await readFile(path.join(dir, 'a.txt'), 'utf8'), 'a', 'downloaded, not deleted on the server');
  await b.sync();
  assert.equal(await readFile(path.join(b.dir, 'a.txt'), 'utf8'), 'a');
});

test('stop() aborts a running download at once and does not report it as an error', { skip }, async () => {
  const { a, b } = await setup('stop');
  await writeFile(path.join(a.dir, 'slow.bin'), 'x');
  await a.sync();
  let started!: () => void;
  const begun = new Promise<void>((r) => { started = r; });
  b.engine.api.download = (_id, _dest, signal) => new Promise((_resolve, reject) => {
    started();
    signal!.addEventListener('abort', () => reject(signal!.reason));
  });
  const running = b.engine.sync();
  await begun;
  const t0 = Date.now();
  await b.engine.stop({ save: true });
  await running;
  assert.ok(Date.now() - t0 < 2000, 'stopped quickly');
  assert.notEqual(b.engine.status.phase, 'error');
  assert.ok(b.state, 'saved once on stop');
  assert.equal(b.state!.base['slow.bin'], undefined, 'the aborted download is not recorded');
});

test('an upload chunk that fails on the way is retried from what the server stored', { skip }, async () => {
  const { a, b } = await setup('retry');
  let cut = 0;
  a.engine.api.fetch = async (url, init) => {
    const res = await fetch(url, init);
    // The first chunk reaches the server, but its answer is lost.
    if (init?.method === 'PUT' && url.includes('/api/uploads/') && cut++ === 0) throw new TypeError('fetch failed');
    return res;
  };
  const big = Buffer.alloc(9 * 1024 * 1024, 3);
  big.write('tail', big.length - 4);
  await writeFile(path.join(a.dir, 'big.bin'), big);
  assert.deepEqual(await a.sync(), []);
  assert.equal(cut, 2, 'one retry, then the second (last) chunk');
  await b.sync();
  assert.ok((await readFile(path.join(b.dir, 'big.bin'))).equals(big));
});

test('a case-only rename on the server is repeated here, without a conflicted copy', { skip: noCaseFold }, async () => {
  const { a, folder } = await setup('case-rename');
  await writeFile(path.join(a.dir, 'Photo.jpg'), 'one');
  await a.sync();
  await api.move(a.state!.base['Photo.jpg'].id!, folder.id, 'photo.jpg');
  assert.deepEqual(await a.sync(), []);
  assert.deepEqual(await readdir(a.dir), ['photo.jpg']);
  assert.deepEqual(await names(folder.id), ['photo.jpg']);
  assert.deepEqual(a.trashed, []);
});

test('a case-only rename here is repeated on the server', { skip: noCaseFold }, async () => {
  const { a, folder } = await setup('case-rename-local');
  await writeFile(path.join(a.dir, 'report.pdf'), 'r');
  await a.sync();
  await rename(path.join(a.dir, 'report.pdf'), path.join(a.dir, 'Report.pdf'));
  await a.sync();
  assert.deepEqual(await names(folder.id), ['Report.pdf']);
  await a.sync();
  assert.deepEqual(await names(folder.id), ['Report.pdf'], 'stable');
});

test('first sync: a local folder spelled differently from the server folder is merged into it', { skip: noCaseFold }, async () => {
  const { a, b, folder } = await setup('case-merge');
  await mkdir(path.join(b.dir, 'Docs'));
  await writeFile(path.join(b.dir, 'Docs/theirs.txt'), 'theirs');
  await b.sync();
  await mkdir(path.join(a.dir, 'docs'));
  await writeFile(path.join(a.dir, 'docs/mine.txt'), 'mine');
  for (let i = 0; i < 3; i++) assert.deepEqual(await a.sync(), []);
  assert.deepEqual(await names(folder.id), ['Docs'], 'one folder on the server, not renamed, nothing trashed');
  assert.deepEqual(a.trashed, []);
  await b.sync();
  assert.deepEqual(await tree(b.dir), { 'Docs/': '', 'Docs/mine.txt': 'mine', 'Docs/theirs.txt': 'theirs' });
  assert.deepEqual(Object.keys(await tree(a.dir)).sort(), ['docs/', 'docs/mine.txt', 'docs/theirs.txt']);
});

test('a decomposed (NFD) local name is the same file as the composed (NFC) server name', { skip: noNormFold }, async () => {
  const { a, b, folder } = await setup('nfd');
  await writeFile(path.join(b.dir, 'café.txt'), 'same');
  await b.sync();
  await writeFile(path.join(a.dir, 'café.txt'), 'same');
  for (let i = 0; i < 2; i++) assert.deepEqual(await a.sync(), []);
  assert.deepEqual(await names(folder.id), ['café.txt'], 'no duplicate, not renamed');
  assert.deepEqual(a.trashed, []);
});

// Servers from 1.19 store every name composed (NFC). Where the disk keeps both forms (Linux), a decomposed local name
// comes back from the server composed: the file is renamed here once, never uploaded again or duplicated.
test('a decomposed (NFD) local name takes the server\'s composed spelling once, where the disk keeps both forms', { skip: skip || (fold.normFold && 'the temp folder folds Unicode forms') }, async () => {
  const { a, folder } = await setup('nfd-keep');
  await writeFile(path.join(a.dir, 'café.txt'), 'same');
  for (let i = 0; i < 3; i++) assert.deepEqual(await a.sync(), []);
  assert.deepEqual(await readdir(a.dir), ['café.txt'], 'renamed to the composed form, no duplicate');
  assert.deepEqual(await names(folder.id), ['café.txt']);
  const [file] = (await api.node(folder.id)).children ?? [];
  assert.deepEqual(await api.json('GET', `/api/nodes/${file.id}/versions`), [], 'uploaded once');
  assert.deepEqual(a.trashed, []);
});

test('a local symlink spelled differently from a server folder is never written through', { skip: noCaseFold || noLinks }, async () => {
  const { a, b } = await setup('case-symlink');
  const outside = await mkdtemp(path.join(tmpdir(), 'cloudy-outside-'));
  await symlink(outside, path.join(a.dir, 'Photos'));
  await mkdir(path.join(b.dir, 'photos'));
  await writeFile(path.join(b.dir, 'photos/x.txt'), 'x');
  await b.sync();
  await a.sync();
  assert.deepEqual(await readdir(outside), [], 'nothing written outside the sync folder');
  await b.sync();
  assert.deepEqual(await tree(b.dir), { 'photos/': '', 'photos/x.txt': 'x' }, 'and nothing deleted on the server');
});

test('a folder replaced by a symlink after the scan is not written through', { skip: skip || noLinks }, async () => {
  const { a, b } = await setup('swap-symlink');
  await mkdir(path.join(a.dir, 'Sub'));
  await a.sync();
  await b.sync();
  await writeFile(path.join(b.dir, 'Sub/new.txt'), 'n');
  await b.sync();
  const outside = await mkdtemp(path.join(tmpdir(), 'cloudy-outside-'));
  const scan = a.engine.scanLocal.bind(a.engine);
  a.engine.scanLocal = async () => {
    const out = await scan();
    await rm(path.join(a.dir, 'Sub'), { recursive: true });
    await symlink(outside, path.join(a.dir, 'Sub'));
    return out;
  };
  const problems = await a.sync();
  a.engine.scanLocal = scan;
  assert.deepEqual(await readdir(outside), [], 'nothing written outside the sync folder');
  assert.ok(problems.some((p) => p.path === 'Sub/new.txt'));
});

// ---------------------------------------------------------------- second review (2026-11-04)

test('an edit on the server of a file spelled differently here (case) is not turned into a rename', { skip: noCaseFold }, async () => {
  const { a, b, folder } = await setup('case-edit');
  await writeFile(path.join(b.dir, 'Report.txt'), 'v1');
  await b.sync();
  await writeFile(path.join(a.dir, 'report.txt'), 'v1'); // the same file, already here in another case
  await a.sync();
  await later();
  await writeFile(path.join(b.dir, 'Report.txt'), 'v2, edited elsewhere');
  await b.sync();
  for (let i = 0; i < 2; i++) assert.deepEqual(await a.sync(), []);
  assert.deepEqual(await names(folder.id), ['Report.txt'], 'the server spelling is kept');
  assert.deepEqual(await readdir(a.dir), ['report.txt']);
  assert.equal(await readFile(path.join(a.dir, 'report.txt'), 'utf8'), 'v2, edited elsewhere');
});

test('an interrupted first sync keeps the server spelling of a folder spelled differently here', { skip: noCaseFold }, async () => {
  const { a, b, folder } = await setup('case-interrupted', { batch: false });
  await mkdir(path.join(b.dir, 'Photos'));
  await writeFile(path.join(b.dir, 'Photos/a.txt'), 'aaa');
  await b.sync();
  await mkdir(path.join(a.dir, 'photos'));
  await writeFile(path.join(a.dir, 'photos/b.txt'), 'bbbb');
  const upload = a.engine.api.upload;
  a.engine.api.upload = async () => { throw new TypeError('fetch failed'); }; // the network drops mid-cycle
  await a.engine.sync();
  assert.equal(a.engine.status.phase, 'offline');
  a.engine.api.upload = upload;
  // The app restarts from what was saved (as after quitting mid-cycle).
  const again = new SyncEngine({
    api, root: a.dir, rootId: folder.id, live: false, state: structuredClone(a.state!),
    saveState: async () => {}, trash: async () => { throw new Error('must not delete'); },
  });
  for (let i = 0; i < 2; i++) {
    await again.sync();
    assert.equal(again.status.phase, 'idle', again.status.error);
  }
  assert.deepEqual(await names(folder.id), ['Photos'], 'not renamed to "photos"');
  const photos = (await api.node(folder.id)).children!.find((c) => c.name === 'Photos')!;
  assert.deepEqual(await names(photos.id), ['a.txt', 'b.txt']);
});

test('a folder two levels up replaced by a symlink after the scan gets nothing created through it', { skip: skip || noLinks }, async () => {
  const { a, b } = await setup('swap-symlink-deep');
  await mkdir(path.join(a.dir, 'Top/Sub'), { recursive: true });
  await a.sync();
  await b.sync();
  await writeFile(path.join(b.dir, 'Top/Sub/new.txt'), 'n');
  await b.sync();
  const outside = await mkdtemp(path.join(tmpdir(), 'cloudy-outside-'));
  const scan = a.engine.scanLocal.bind(a.engine);
  a.engine.scanLocal = async () => {
    const out = await scan();
    await rm(path.join(a.dir, 'Top'), { recursive: true });
    await symlink(outside, path.join(a.dir, 'Top'));
    return out;
  };
  const problems = await a.sync();
  a.engine.scanLocal = scan;
  assert.deepEqual(await readdir(outside), [], 'no folders or files created at the link target');
  assert.ok(problems.some((p) => p.path === 'Top/Sub/new.txt'));
});

/** A server answering only the root listing (for stateFitsServer). */
const fakeRoot = (children: { id: number; name: string; isDir: boolean; etag: string }[]) => ({
  node: async () => ({ node: { id: 1, name: '', isDir: true, size: 0, etag: 'r', mtime: '', parentId: null },
    children: children.map((c) => ({ ...c, size: 0, mtime: '', parentId: 1 })) }),
});
const savedState = (children: { id: number; name: string; isDir: boolean; etag: string }[]): SyncState => ({
  rootId: 1,
  base: Object.fromEntries(children.map((c) => [c.name, { dir: c.isDir, id: c.id, etag: c.etag, size: 0, mtime: 0 }])),
  folders: { '': { id: 1, etag: 'r', children: children.map((c) => ({ ...c, size: 0, mtime: '' })) } },
});

test('signing in again: a state that still fits the server is kept, one from a reset server is not', async () => {
  const before = [
    { id: 2, name: 'Photos', isDir: true, etag: 'p' },
    { id: 3, name: 'Work', isDir: true, etag: 'w' },
    { id: 4, name: 'notes.txt', isDir: false, etag: 'n' },
  ];
  const state = savedState(before);
  assert.equal(await stateFitsServer(fakeRoot(before), state), true, 'unchanged');
  assert.equal(await stateFitsServer(fakeRoot([{ ...before[0], etag: 'p2' }, { ...before[1], name: 'Jobs' }, before[2]]), state), true,
    'a folder edited and one renamed meanwhile');
  assert.equal(await stateFitsServer(fakeRoot([...before, { id: 9, name: 'New', isDir: true, etag: 'x' }]), state), true, 'something added');
  // Reset server, account recreated: ids start again and now name other things.
  assert.equal(await stateFitsServer(fakeRoot([{ id: 2, name: 'Work', isDir: true, etag: 'a' }, { id: 3, name: 'Photos', isDir: true, etag: 'b' }]), state), false);
  assert.equal(await stateFitsServer(fakeRoot([{ id: 2, name: 'Photos', isDir: true, etag: 'a' }, { id: 3, name: 'Work', isDir: true, etag: 'b' },
    { id: 4, name: 'notes', isDir: true, etag: 'c' }]), state), false, 'an id that changed between file and folder');
  assert.equal(await stateFitsServer(fakeRoot([]), state), false, 'empty server');
  assert.equal(await stateFitsServer(fakeRoot([{ id: 4, name: 'notes.txt', isDir: false, etag: 'other' }]), state), false, 'same name, new content id');
  assert.equal(await stateFitsServer(fakeRoot([]), { rootId: 1, base: {}, folders: {} }), true, 'nothing synced yet');
  assert.equal(await stateFitsServer(fakeRoot(before), { rootId: 1, base: state.base, folders: {} }), false, 'no listing to compare with');
});

// ---------------------------------------------------------------- watcher, incremental scans, own writes

async function waitFor(what: string, cond: () => Promise<boolean> | boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

/** Starts the engine (watcher) and waits for its first cycle to finish. */
async function startEngine(engine: SyncEngine): Promise<void> {
  const before = engine.status.lastSync ?? 0;
  engine.start();
  await waitFor('first cycle after start', () => (engine.status.lastSync ?? 0) > before && engine.status.phase === 'idle');
}

/** Counts the cycles an engine runs. */
function countCycles(engine: SyncEngine) {
  const counter = { n: 0 };
  const cycle = engine.cycle.bind(engine);
  engine.cycle = async () => { counter.n++; return cycle(); };
  return counter;
}

test('with the watcher, local changes are synced by reading only the folders that changed', { skip }, async () => {
  const { a, b } = await setup('watch');
  for (let i = 0; i < 20; i++) {
    await mkdir(path.join(a.dir, `F${i}`));
    await writeFile(path.join(a.dir, `F${i}/x.txt`), `x${i}`);
  }
  await a.sync();
  try {
    await startEngine(a.engine);
    const synced = async (want: Record<string, string>) => {
      await b.sync();
      const t = await tree(b.dir);
      return Object.entries(want).every(([k, v]) => (v === '<gone>' ? !(k in t) : t[k] === v));
    };

    await writeFile(path.join(a.dir, 'F3/new.txt'), 'new');
    await waitFor('new file uploaded', () => synced({ 'F3/new.txt': 'new' }));
    assert.equal(a.engine.lastScan.full, false, 'an incremental scan');
    assert.ok(a.engine.lastScan.read <= 3, `read ${a.engine.lastScan.read} of ${a.engine.lastScan.dirs} folders`);

    await later();
    await writeFile(path.join(a.dir, 'F4/x.txt'), 'edited');
    await waitFor('edit uploaded', () => synced({ 'F4/x.txt': 'edited' }));

    await mkdir(path.join(a.dir, 'New/Sub'), { recursive: true });
    await writeFile(path.join(a.dir, 'New/Sub/deep.txt'), 'deep');
    await waitFor('new nested folder uploaded', () => synced({ 'New/Sub/deep.txt': 'deep' }));

    await rename(path.join(a.dir, 'F5'), path.join(a.dir, 'Renamed'));
    await waitFor('folder rename', () => synced({ 'Renamed/x.txt': 'x5', 'F5/x.txt': '<gone>' }));

    await rm(path.join(a.dir, 'F6'), { recursive: true });
    await waitFor('folder deletion', () => synced({ 'F6/x.txt': '<gone>' }));
    assert.deepEqual(a.engine.problems, []);
  } finally {
    await a.engine.stop();
  }
});

test("the engine's own downloads do not start another cycle", { skip }, async () => {
  const { a, b } = await setup('echo');
  await writeFile(path.join(a.dir, 'one.txt'), '1');
  await a.sync();
  await b.sync();
  try {
    await startEngine(a.engine);
    const cycles = countCycles(a.engine);
    await mkdir(path.join(b.dir, 'Dir'));
    await writeFile(path.join(b.dir, 'Dir/two.txt'), '2');
    await writeFile(path.join(b.dir, 'one.txt'), 'one, edited');
    await b.sync();
    a.engine.schedule(0); // what the server's live event does
    await waitFor('downloads', async () => (await tree(a.dir))['Dir/two.txt'] === '2' && a.engine.status.phase === 'idle');
    assert.equal(await readFile(path.join(a.dir, 'one.txt'), 'utf8'), 'one, edited');
    const after = cycles.n;
    await new Promise((r) => setTimeout(r, 4000)); // the watcher's events for those writes arrive meanwhile
    assert.equal(cycles.n, after, 'no cycle for its own writes');

    // A real edit right after is still seen.
    await later();
    await writeFile(path.join(a.dir, 'Dir/two.txt'), 'two, edited by the user');
    await waitFor('user edit uploaded', async () => { await b.sync(); return (await tree(b.dir))['Dir/two.txt'] === 'two, edited by the user'; });
  } finally {
    await a.engine.stop();
  }
});

test('when the watcher fails, every cycle reads the whole folder again', { skip }, async () => {
  const { a } = await setup('watch-failed');
  await mkdir(path.join(a.dir, 'D'));
  try {
    await startEngine(a.engine);
    a.engine.watcherFailed();
    await writeFile(path.join(a.dir, 'D/f.txt'), 'f');
    await waitFor('cycle after the failure', () => a.engine.status.phase === 'idle' && a.engine.lastScan.full && a.engine.lastScan.read === a.engine.lastScan.dirs);
    a.engine.schedule(0);
    await waitFor('uploaded', async () => !!(await api.node(a.engine.rootId)).children?.find((c) => c.name === 'D'));
  } finally {
    await a.engine.stop();
  }
});

test('files that are the same on both sides are not downloaded when the server knows their hash', { skip }, async () => {
  const { a, b } = await setup('hash');
  await writeFile(path.join(a.dir, 'same.txt'), 'same content');
  await writeFile(path.join(a.dir, 'differs.txt'), 'version A');
  await a.sync();
  const listed = (await api.node(a.engine.rootId)).children!;
  if (!listed.some((c) => c.sha256)) return; // a server before 1.16: nothing to test
  await later();
  await writeFile(path.join(b.dir, 'same.txt'), 'same content'); // already there (another copy, other time)
  await writeFile(path.join(b.dir, 'differs.txt'), 'version B'); // same size, other content
  let downloads = 0;
  const download = b.engine.api.download.bind(b.engine.api);
  b.engine.api.download = async (...args) => { downloads++; return download(...args); };
  await b.sync();
  assert.equal(downloads, 1, 'only the file that differs');
  const t = await tree(b.dir);
  assert.equal(t['same.txt'], 'same content');
  assert.equal(t['differs.txt'], 'version A');
  assert.equal(Object.values(t).filter((v) => v === 'version B').length, 1, 'ours kept as a conflicted copy');
});

test('many folders deleted at once are synced in one go', { skip }, async () => {
  const { a, b } = await setup('many-deletes');
  for (let i = 0; i < 150; i++) {
    await mkdir(path.join(a.dir, `Top/D${i}`), { recursive: true });
    await writeFile(path.join(a.dir, `Top/D${i}/f.txt`), String(i));
  }
  await writeFile(path.join(a.dir, 'Top/keep.txt'), 'keep');
  await a.sync();
  await b.sync();
  for (let i = 0; i < 150; i++) await rm(path.join(a.dir, `Top/D${i}`), { recursive: true });
  await a.sync();
  assert.deepEqual(a.confirms, [150], 'asked once for the 150 files');
  await b.sync();
  assert.deepEqual(await tree(b.dir), { 'Top/': '', 'Top/keep.txt': 'keep' });
  assert.equal(Object.keys(a.state!.base).length, 2, 'base holds only what is left');
});

test('the state is stored compactly and reads back the same (also the older form)', async () => {
  const state: SyncState = {
    rootId: 7, root: '/x',
    base: { 'a': { dir: true, id: 2, size: 0, mtime: 0, ino: 11 }, 'a/f.txt': { dir: false, id: 3, etag: 'e', rmtime: 'm', size: 5, mtime: 9, ino: 12, lname: 'F.txt' }, 'new': { dir: false, size: 1, mtime: 2 } },
    folders: { '': { id: 7, etag: 'r', children: [{ id: 2, name: 'a', isDir: true, size: 0, etag: 'x', mtime: 't' }] },
      'a': { id: 2, etag: 'x', children: [{ id: 3, name: 'f.txt', isDir: false, size: 5, etag: 'e', mtime: 'm', sha256: 'abc' }] } },
  };
  const packed = JSON.parse(JSON.stringify(packState(state)));
  assert.deepEqual(unpackState(packed), state);
  assert.ok(JSON.stringify(packed).length < JSON.stringify(state).length * 0.75);
  assert.deepEqual(unpackState(JSON.parse(JSON.stringify(state))), state, 'version 1 file');
  assert.equal(unpackState(null), null);
  assert.equal(unpackState({ v: 2, rootId: 1, base: 5, folders: {} }), null, 'damaged');
});

test('two folders swapped by renames while the watcher runs: nothing is deleted on the server', { skip }, async () => {
  const { a, folder } = await setup('swap');
  await mkdir(path.join(a.dir, 'A/x'), { recursive: true });
  await mkdir(path.join(a.dir, 'B/x'), { recursive: true });
  await writeFile(path.join(a.dir, 'A/x/f1.txt'), 'one');
  await writeFile(path.join(a.dir, 'B/x/f2.txt'), 'two');
  await a.sync();
  const list = async (p: string) => {
    let id = folder.id;
    for (const n of p.split('/')) id = (await api.node(id)).children!.find((c) => c.name === n)!.id;
    return (await api.node(id)).children!.map((c) => c.name).sort();
  };
  try {
    await startEngine(a.engine);
    await rename(path.join(a.dir, 'A'), path.join(a.dir, 'T'));
    await rename(path.join(a.dir, 'B'), path.join(a.dir, 'A'));
    await rename(path.join(a.dir, 'T'), path.join(a.dir, 'B'));
    await waitFor('swap synced', async () => (await list('A/x')).join() === 'f2.txt' && (await list('B/x')).join() === 'f1.txt');
    await later();
    await writeFile(path.join(a.dir, 'A/x/f2.txt'), 'two, edited'); // an edit in a folder whose path was cached
    await waitFor('edit synced', async () => a.engine.status.phase === 'idle' && a.engine.lastScan.full === false
      && (await list('A/x')).join() === 'f2.txt' && (await list('B/x')).join() === 'f1.txt');
    await new Promise((r) => setTimeout(r, 2500));
    assert.deepEqual(await list('A/x'), ['f2.txt']);
    assert.deepEqual(await list('B/x'), ['f1.txt'], 'f1 still on the server');
  } finally {
    await a.engine.stop();
  }
});

test('a folder excluded while a cycle reads the server is not deleted on the server', { skip }, async () => {
  const { a, folder } = await setup('exclude-race');
  await mkdir(path.join(a.dir, 'Keep'));
  for (let i = 0; i < 5; i++) await writeFile(path.join(a.dir, `Keep/f${i}.txt`), `f${i}`);
  for (let i = 0; i < 20; i++) await writeFile(path.join(a.dir, `other${i}.txt`), `o${i}`);
  await a.sync();
  const keepId = (await api.node(folder.id)).children!.find((c) => c.name === 'Keep')!.id;
  await api.mkdir(keepId, 'sub'); // changes Keep's etag, so the next walk lists it
  const node = a.engine.api.node.bind(a.engine.api);
  let fired = false;
  a.engine.api.node = async (id: number) => {
    const out = await node(id);
    if (id === keepId && !fired) { fired = true; await a.engine.setExcluded(['Keep']); } // unticked in Settings right now
    return out;
  };
  await a.sync();
  assert.ok(fired);
  assert.ok((await api.node(folder.id)).children!.find((c) => c.name === 'Keep'), 'Keep is still on the server');
  await a.sync(); // the next cycle removes it here (unchanged), as excluding does
  assert.ok((await api.node(folder.id)).children!.find((c) => c.name === 'Keep'), 'and still on the server');
  assert.deepEqual(a.trashed, ['Keep']);
});

test('badges: new items wait, synced ones are synced, problems show up to the top, ignored and excluded have none', { skip }, async () => {
  const { a } = await setup('badges');
  await mkdir(path.join(a.dir, 'Docs/Deep'), { recursive: true });
  await mkdir(path.join(a.dir, 'Off'));
  await writeFile(path.join(a.dir, 'Docs/Deep/note.txt'), 'note');
  await writeFile(path.join(a.dir, '.DS_Store'), 'ignored');
  assert.equal(a.engine.badge('Docs/Deep/note.txt'), 'syncing'); // not synced yet
  const seen = new Set<string>();
  const during: (string | null)[] = [];
  a.engine.on('badges', (paths: string[]) => {
    for (const p of paths) seen.add(p);
    if (paths.includes('Docs/Deep/note.txt')) during.push(a.engine.badge('Docs'));
  });
  assert.deepEqual(await a.sync(), []);
  assert.ok(during.includes('syncing'), 'its folders show "syncing" while it is uploaded');
  for (const p of ['Docs/Deep/note.txt', 'Docs/Deep', 'Docs', '']) assert.ok(seen.has(p), `a change is announced for "${p}"`);
  for (const p of ['', 'Docs', 'Docs/Deep', 'Docs/Deep/note.txt', 'Off']) assert.equal(a.engine.badge(p), 'synced', p);
  assert.equal(a.engine.badge('.DS_Store'), null);
  assert.equal(a.engine.badge('Docs/Deep/NOTE.TXT'.normalize('NFD')), a.engine['caseInsensitive'] ? 'synced' : 'syncing');

  // A name the server refuses: the file and every folder above it show the problem.
  await writeFile(path.join(a.dir, 'Docs/Deep/ trailing.txt'), 'x');
  await a.sync();
  assert.ok(a.engine.problems.length > 0);
  assert.equal(a.engine.badge('Docs/Deep/ trailing.txt'), 'error');
  assert.equal(a.engine.badge('Docs'), 'error');
  assert.equal(a.engine.badge(''), 'error');
  assert.equal(a.engine.badge('Off'), 'synced');
  await rm(path.join(a.dir, 'Docs/Deep/ trailing.txt'));
  await a.sync();
  assert.equal(a.engine.badge('Docs'), 'synced');

  await a.engine.setExcluded(['Off']);
  assert.equal(a.engine.badge('Off'), null);
  await a.engine.stop();
});

test('badges: a renamed file and a folder already on both sides are announced once synced', { skip }, async () => {
  const { a, b } = await setup('badges-moves');
  await mkdir(path.join(a.dir, 'Empty'));
  await writeFile(path.join(a.dir, 'a.txt'), 'a');
  await a.sync();

  // Renamed here: Finder asks for the new name at once ("syncing"); the move must announce it, or it stays blue.
  await rename(path.join(a.dir, 'a.txt'), path.join(a.dir, 'b.txt'));
  assert.equal(a.engine.badge('b.txt'), 'syncing');
  const seen = new Set<string | null>();
  a.engine.on('badges', (paths: string[] | null) => { if (paths === null) seen.add(null); else for (const p of paths) seen.add(p); });
  await a.sync();
  assert.equal(a.engine.badge('b.txt'), 'synced');
  assert.ok(seen.has('b.txt'), 'the new name is announced');

  // A folder that exists on both sides but not in the state (a re-linked folder): recorded, and announced.
  await mkdir(path.join(b.dir, 'Empty'));
  assert.equal(b.engine.badge('Empty'), 'syncing');
  const seenB = new Set<string>();
  b.engine.on('badges', (paths: string[] | null) => { for (const p of paths ?? []) seenB.add(p); });
  await b.sync();
  assert.equal(b.engine.badge('Empty'), 'synced');
  assert.ok(seenB.has('Empty'), 'the recorded folder is announced');
  await a.engine.stop();
  await b.engine.stop();
});

// ---------------------------------------------------------------- retries, server errors, touched files, pausing

test('failed passes leave one retry pending and wait longer each time; a pass that works starts over', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cloudy-retry-'));
  let online = false;
  const fetchImpl = async () => {
    if (!online) throw new Error('net::ERR_INTERNET_DISCONNECTED');
    return Response.json({ node: { id: 1, name: 'root', isDir: true, size: 0, etag: 'e', mtime: '', parentId: null }, children: [] });
  };
  const engine = new SyncEngine({
    api: new Api('https://cloud.example', 'token', 'test', fetchImpl), root: dir, rootId: 1, live: false,
    saveState: async () => {}, trash: async () => { throw new Error('must not delete'); },
  });
  // Long timers (the retry waits 30 s to 5 min) that are still pending, with their delay.
  const pending = new Map<unknown, number>();
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    const timer = realSet(() => { pending.delete(timer); fn(...args); }, ms);
    if ((ms ?? 0) >= 30_000) pending.set(timer, ms!);
    return timer;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((timer?: NodeJS.Timeout) => { pending.delete(timer); realClear(timer); }) as typeof clearTimeout;
  try {
    // Offline: the periodic check, every reconnect of the live events and every file event fail one after the other.
    for (const wait of [30_000, 60_000, 120_000, 240_000, 300_000, 300_000]) {
      await engine.sync();
      assert.equal(engine.status.phase, 'offline');
      assert.deepEqual([...pending.values()], [wait], 'one retry, not one more per failed pass');
    }
    online = true;
    await engine.sync(); // "Sync now", waking up, a change: not held back by the wait
    assert.equal(engine.status.phase, 'idle', engine.status.error);
    assert.deepEqual([...pending.values()], [], 'nothing to retry after a pass that worked');
    online = false;
    await engine.sync();
    assert.deepEqual([...pending.values()], [30_000], 'the next failure starts with the short wait');
    await engine.stop();
    assert.deepEqual([...pending.values()], [], 'stop() leaves no retry behind');
  } finally {
    globalThis.setTimeout = realSet;
    globalThis.clearTimeout = realClear;
    await engine.stop();
  }
});

test('a server error (500) for one file is that file\'s problem: the others are synced and it is tried again', { skip }, async () => {
  const { a, b } = await setup('one-500', { batch: false });
  for (const n of ['one.txt', 'bad.txt', 'two.txt']) await writeFile(path.join(a.dir, n), n);
  const upload = a.engine.api.upload.bind(a.engine.api);
  a.engine.api.upload = async (parentId, name, ...rest) => {
    if (name === 'bad.txt') throw new ApiError(500, 'Internal error');
    return upload(parentId, name, ...rest);
  };
  const problems = await a.sync(); // asserts phase idle: the cycle was not stopped
  assert.deepEqual(problems, [{ path: 'bad.txt', message: 'Internal error' }], 'listed with its path');
  await b.sync();
  assert.deepEqual(await tree(b.dir), { 'one.txt': 'one.txt', 'two.txt': 'two.txt' }, 'the other files went up');
  a.engine.api.upload = upload;
  assert.deepEqual(await a.sync(), [], 'tried again by the next pass');
  await b.sync();
  assert.equal(await readFile(path.join(b.dir, 'bad.txt'), 'utf8'), 'bad.txt');

  // File after file answered like that: the server is unwell, and the pass stops as it does for a restarting one (503).
  for (let i = 0; i < 30; i++) await writeFile(path.join(a.dir, `more${i}.txt`), String(i));
  let tried = 0;
  a.engine.api.upload = async () => { tried++; throw new ApiError(500, 'Internal error'); };
  await a.engine.sync();
  assert.equal(a.engine.status.phase, 'error');
  assert.ok(tried >= 5 && tried < 30, `stopped after ${tried} files`);
  tried = 0;
  a.engine.api.upload = async () => { tried++; throw new ApiError(503, 'Service unavailable'); };
  await a.engine.sync();
  assert.equal(a.engine.status.phase, 'error');
  assert.ok(tried <= 6, `a 503 stops at once (${tried} uploads were running)`);
  a.engine.api.upload = upload;
  assert.deepEqual(await a.sync(), []);
  await a.engine.stop();
});

test('a file whose time alone changed is not uploaded again when the server knows its hash', { skip }, async () => {
  const { a } = await setup('touch', { batch: false });
  const file = path.join(a.dir, 'doc.txt');
  await writeFile(file, 'the same content');
  await a.sync();
  const listed = (await api.node(a.engine.rootId)).children!;
  if (!listed.some((c) => c.sha256)) return; // a server before 1.16: nothing to test
  const etag = a.state!.base['doc.txt'].etag;
  let uploads = 0;
  const upload = a.engine.api.upload.bind(a.engine.api);
  a.engine.api.upload = async (...args) => { uploads++; return upload(...args); };

  const when = new Date(Date.now() - 86_400_000); // touched, or restored from a backup with another time
  await utimes(file, when, when);
  assert.deepEqual(await a.sync(), []);
  assert.equal(uploads, 0, 'nothing uploaded: no new version on the server');
  assert.equal(a.state!.base['doc.txt'].mtime, Math.floor((await lstat(file)).mtimeMs), 'the new time is noted');
  assert.equal(a.state!.base['doc.txt'].etag, etag);
  assert.equal((await api.node(a.engine.rootId)).children!.find((c) => c.name === 'doc.txt')!.etag, etag, 'the server file is untouched');
  await a.sync();
  assert.equal(uploads, 0, 'and it is not looked at again');

  // Other content of the same size is an edit like any other.
  await writeFile(file, 'THE SAME CONTENT');
  await utimes(file, new Date(), new Date());
  assert.deepEqual(await a.sync(), []);
  assert.equal(uploads, 1);
});

test('pausing while the folders are read: nothing is renamed, deleted or asked in that cycle, and the status says paused', { skip }, async () => {
  const { a, b, folder } = await setup('pause-scan');
  for (const n of ['old.txt', 'mine.txt', 'keep.txt']) await writeFile(path.join(a.dir, n), n);
  await a.sync();
  await b.sync();
  const after: string[] = []; // status changes after the pause
  a.engine.on('status', (s: { phase: string }) => after.push(s.phase));
  const scan = a.engine.scanLocal.bind(a.engine);
  const pauseAfterScan = () => {
    a.engine.scanLocal = async (full) => {
      const out = await scan(full);
      a.engine.scanLocal = scan;
      a.engine.pause(); // the user chooses Pause right now
      after.length = 0;
      return out;
    };
  };

  // Renamed on the server (by b) and another file renamed here: this cycle would repeat both on the other side.
  await rename(path.join(b.dir, 'old.txt'), path.join(b.dir, 'new.txt'));
  await b.sync();
  await rename(path.join(a.dir, 'mine.txt'), path.join(a.dir, 'mine2.txt'));
  pauseAfterScan();
  await a.engine.sync();
  assert.equal(a.engine.status.phase, 'paused');
  assert.deepEqual(after.filter((p) => p !== 'paused'), [], 'the status stays "paused"');
  assert.deepEqual(Object.keys(await tree(a.dir)).sort(), ['keep.txt', 'mine2.txt', 'old.txt'], 'nothing renamed here');
  assert.deepEqual(await names(folder.id), ['keep.txt', 'mine.txt', 'new.txt'], 'nothing renamed on the server');
  a.engine.resume();
  await a.sync();
  assert.deepEqual(Object.keys(await tree(a.dir)).sort(), ['keep.txt', 'mine2.txt', 'new.txt'], 'after resuming, both renames are repeated');
  assert.deepEqual(await names(folder.id), ['keep.txt', 'mine2.txt', 'new.txt']);

  // Everything deleted on the server: this cycle would ask "delete them here too?" and then delete.
  await b.sync();
  for (const n of ['keep.txt', 'mine2.txt', 'new.txt']) await rm(path.join(b.dir, n));
  await b.sync();
  assert.deepEqual(await names(folder.id), []);
  pauseAfterScan();
  await a.engine.sync();
  assert.equal(a.engine.status.phase, 'paused');
  assert.deepEqual(after.filter((p) => p !== 'paused'), []);
  assert.deepEqual(a.confirms, [], 'no question while paused');
  assert.deepEqual(a.trashed, [], 'nothing deleted');
  assert.deepEqual(Object.keys(await tree(a.dir)).sort(), ['keep.txt', 'mine2.txt', 'new.txt']);
  a.engine.resume();
  await a.sync();
  assert.deepEqual(a.confirms, [3], 'asked once syncing goes on');
  assert.deepEqual(a.trashed.sort(), ['keep.txt', 'mine2.txt', 'new.txt']);
  await a.engine.stop();
});

// ---------------------------------------------------------------- small files in batches (servers from 2.3)

/** Counts what the engine sends: single uploads, batches and the files in them. */
function countUploads(engine: SyncEngine) {
  const n = { single: 0, batches: 0, batched: 0 };
  const upload = engine.api.upload.bind(engine.api);
  const uploadBatch = engine.api.uploadBatch.bind(engine.api);
  engine.api.upload = async (...args) => { n.single++; return upload(...args); };
  engine.api.uploadBatch = async (entries, signal) => { n.batches++; n.batched += entries.length; return uploadBatch(entries, signal); };
  return n;
}

test('many small files go up in batches, not one request each', { skip }, async () => {
  const { a, b } = await setup('batch');
  if (!(await api.batchLimits())) return; // a server before 2.3: nothing to test
  const want: Record<string, string> = {};
  for (const d of ['one', 'two', 'two/deep']) {
    await mkdir(path.join(a.dir, d), { recursive: true });
    want[d + '/'] = '';
  }
  for (let i = 0; i < 150; i++) {
    const p = `${['one', 'two', 'two/deep'][i % 3]}/f${i}.txt`;
    await writeFile(path.join(a.dir, p), `content ${i}`);
    want[p] = `content ${i}`;
  }
  await writeFile(path.join(a.dir, 'big.bin'), Buffer.alloc(9 * 1024 * 1024, 7)); // over the batch limit: on its own
  const n = countUploads(a.engine);
  assert.deepEqual(await a.sync(), []);
  assert.equal(n.batched, 150, 'every small file went in a batch');
  assert.ok(n.batches >= 1 && n.batches <= 2, `${n.batches} batch request(s)`);
  assert.equal(n.single, 1, 'only the big file went on its own');
  assert.equal(Object.values(a.state!.base).filter((e) => !e.dir).length, 151, 'all noted as synced');
  await b.sync();
  const got = await tree(b.dir);
  delete got['big.bin'];
  assert.deepEqual(got, want);
  assert.deepEqual(await a.sync(), [], 'nothing left to do');
  assert.equal(n.batches + n.single <= 3, true, 'and nothing sent again');
  await a.engine.stop();
  await b.engine.stop();
});

test('a server without batches (404) gets the files one by one, and is not asked again in that pass', { skip }, async () => {
  const { a, b } = await setup('batch-404');
  const real = a.engine.api.fetch;
  let batchCalls = 0;
  a.engine.api.fetch = (async (url: any, init?: any) => {
    if (String(url).endsWith('/api/me')) {
      const me = await (await real(url, init)).json();
      return new Response(JSON.stringify({ ...me, uploadBatch: { files: 500, bytes: 8 * 1024 * 1024 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (String(url).endsWith('/api/uploads/batch')) { batchCalls++; return new Response('{"error":"Not found"}', { status: 404 }); }
    return real(url, init);
  }) as typeof fetch;
  for (let i = 0; i < 12; i++) await writeFile(path.join(a.dir, `f${i}.txt`), `x${i}`);
  const n = countUploads(a.engine);
  assert.deepEqual(await a.sync(), []);
  assert.equal(batchCalls, 1, 'tried once');
  assert.equal(n.single, 12, 'then each file on its own');
  assert.equal(await a.engine.api.batchLimits(), null, 'remembered as a server without batches');
  await b.sync();
  assert.equal(Object.keys(await tree(b.dir)).length, 12);
  await a.engine.stop();
  await b.engine.stop();
});

test('a file the server refuses inside a batch is that file\'s problem; the others are synced', { skip }, async () => {
  const { a, b } = await setup('batch-refused');
  if (!(await api.batchLimits())) return;
  for (const n of ['one.txt', 'bad.txt', 'two.txt']) await writeFile(path.join(a.dir, n), n);
  const uploadBatch = a.engine.api.uploadBatch.bind(a.engine.api);
  a.engine.api.uploadBatch = async (entries, signal) => {
    const keep = entries.filter((e) => e.name !== 'bad.txt');
    const results = await uploadBatch(keep, signal);
    return entries.map((e) => (e.name === 'bad.txt' ? { status: 409, error: 'A folder with that name exists' } : results.shift()!));
  };
  const problems = await a.sync();
  assert.deepEqual(problems, [{ path: 'bad.txt', message: 'A folder with that name exists' }]);
  assert.equal(a.state!.base['bad.txt'], undefined, 'not noted as synced');
  await b.sync();
  assert.deepEqual(await tree(b.dir), { 'one.txt': 'one.txt', 'two.txt': 'two.txt' });
  a.engine.api.uploadBatch = uploadBatch;
  assert.deepEqual(await a.sync(), [], 'tried again by the next pass');
  await b.sync();
  assert.equal(await readFile(path.join(b.dir, 'bad.txt'), 'utf8'), 'bad.txt');
  await a.engine.stop();
  await b.engine.stop();
});

test('touched files are not uploaded again in a batch either (no new versions)', { skip }, async () => {
  const { a } = await setup('batch-touch');
  if (!(await api.batchLimits())) return;
  for (let i = 0; i < 5; i++) await writeFile(path.join(a.dir, `f${i}.txt`), `same ${i}`);
  await a.sync();
  if (!(await api.node(a.engine.rootId)).children!.some((c) => c.sha256)) return;
  const n = countUploads(a.engine);
  const when = new Date(Date.now() - 86_400_000);
  for (let i = 0; i < 5; i++) await utimes(path.join(a.dir, `f${i}.txt`), when, when);
  assert.deepEqual(await a.sync(), []);
  assert.deepEqual(n, { single: 0, batches: 0, batched: 0 }, 'nothing sent');
  await a.engine.stop();
});

test('Transfers: progress while a download runs; cancel keeps the file off this computer until Retry', { skip }, async () => {
  const { a, b } = await setup('cancel');
  await writeFile(path.join(a.dir, 'big.bin'), Buffer.alloc(300_000, 7));
  await writeFile(path.join(a.dir, 'small.txt'), 'small');
  await a.sync();
  const bigId = (await api.node(a.engine.rootId)).children!.find((n) => n.name === 'big.bin')!.id;
  const real = b.engine.api.download.bind(b.engine.api);
  let started!: () => void;
  const begun = new Promise<void>((r) => { started = r; });
  b.engine.api.download = (id, dest, signal, progress) => {
    if (id !== bigId) return real(id, dest, signal, progress);
    progress?.(100_000);
    started();
    return new Promise((_resolve, reject) => signal!.addEventListener('abort', () => reject(signal!.reason)));
  };
  const running = b.engine.sync();
  await begun;
  const during = b.engine.transfers();
  const big = during.active.find((t) => t.path === 'big.bin');
  assert.ok(big, 'big.bin is active');
  assert.equal(big!.up, false);
  assert.equal(big!.size, 300_000);
  assert.equal(big!.done, 100_000);
  assert.equal(b.engine.cancelTransfer('big.bin'), true);
  await running;
  assert.equal(b.engine.status.phase, 'idle');
  assert.deepEqual(b.engine.problems.map((x) => x.path), ['big.bin'], 'listed as not synced');
  const after = b.engine.transfers();
  assert.deepEqual(after.failed.map((t) => [t.path, t.state]), [['big.bin', 'cancelled']]);
  assert.deepEqual(after.done.list.map((t) => t.path), ['small.txt']);
  assert.equal(await lstat(path.join(b.dir, 'big.bin')).catch(() => null), null, 'nothing half-written');
  assert.deepEqual((await readdir(b.dir)).filter((n) => n.startsWith('.cloudy-tmp')), [], 'no temp file left');

  // Another pass leaves it alone; Retry fetches it.
  await b.sync();
  assert.equal(await lstat(path.join(b.dir, 'big.bin')).catch(() => null), null);
  b.engine.api.download = real;
  b.engine.retryTransfers('big.bin');
  await b.sync();
  assert.equal((await lstat(path.join(b.dir, 'big.bin'))).size, 300_000);
  const end = b.engine.transfers();
  assert.deepEqual(end.failed, []);
  assert.deepEqual(end.done.list.map((t) => t.path).sort(), ['big.bin', 'small.txt']);
  b.engine.clearCompleted();
  assert.equal(b.engine.transfers().done.count, 0);
});

test('a folder inside a synced folder can be turned off: it leaves this computer only, the rest keeps syncing', { skip }, async () => {
  const { a, b } = await setup('sub-exclude');
  await mkdir(path.join(a.dir, 'Projects/App'), { recursive: true });
  await mkdir(path.join(a.dir, 'Projects/Archive 2024'), { recursive: true });
  await writeFile(path.join(a.dir, 'Projects/readme.txt'), 'r');
  await writeFile(path.join(a.dir, 'Projects/App/main.ts'), 'm');
  await writeFile(path.join(a.dir, 'Projects/Archive 2024/old.txt'), 'o');
  await a.sync();
  await b.sync();
  await b.engine.setExcluded(['Projects/Archive 2024']);
  await b.sync();
  assert.deepEqual(b.trashed, ['Projects/Archive 2024'], 'only the subfolder left this computer');
  assert.deepEqual(await tree(b.dir), { 'Projects/': '', 'Projects/App/': '', 'Projects/App/main.ts': 'm', 'Projects/readme.txt': 'r' });
  const s = b.engine.summary(['Projects']);
  assert.equal(s.sub['Projects'].App.items, 1, 'numbers for an opened folder');
  assert.equal(s.sub['Projects']['readme.txt'].dir, false);
  assert.equal(s.sub['Projects']['Archive 2024'], undefined);
  // the rest keeps syncing both ways, the turned-off folder is left alone on the server
  await writeFile(path.join(a.dir, 'Projects/Archive 2024/older.txt'), 'x');
  await writeFile(path.join(a.dir, 'Projects/App/more.ts'), 'y');
  await a.sync();
  await b.sync();
  assert.equal(await readFile(path.join(b.dir, 'Projects/App/more.ts'), 'utf8'), 'y');
  assert.equal(await lstat(path.join(b.dir, 'Projects/Archive 2024')).catch(() => null), null);
  await a.sync();
  assert.equal(await readFile(path.join(a.dir, 'Projects/Archive 2024/old.txt'), 'utf8'), 'o', 'nothing deleted on the server');
  // turned on again: it comes back
  await b.engine.setExcluded([]);
  await b.sync();
  assert.equal(await readFile(path.join(b.dir, 'Projects/Archive 2024/older.txt'), 'utf8'), 'x');
});

test('stop syncing with "remove the files": synced files go to the Trash, files not on the server stay', { skip }, async () => {
  const { a, folder } = await setup('stop-remove');
  await mkdir(path.join(a.dir, 'Docs/Deep'), { recursive: true });
  await mkdir(path.join(a.dir, 'Photos'));
  await writeFile(path.join(a.dir, 'Docs/a.txt'), 'a');
  await writeFile(path.join(a.dir, 'Docs/Deep/b.txt'), 'b');
  await writeFile(path.join(a.dir, 'Photos/p.jpg'), 'p');
  await writeFile(path.join(a.dir, 'top.txt'), 't');
  await a.sync();
  await later();
  await writeFile(path.join(a.dir, 'Docs/a.txt'), 'edited, not uploaded');
  await writeFile(path.join(a.dir, 'Docs/Deep/new.txt'), 'new');
  await a.engine.stop();
  const r = await a.engine.removeLocalCopies();
  assert.equal(r.kept, 2);
  assert.deepEqual(await tree(a.dir), { 'Docs/': '', 'Docs/a.txt': 'edited, not uploaded', 'Docs/Deep/': '', 'Docs/Deep/new.txt': 'new' });
  assert.deepEqual(a.trashed.sort(), ['Docs/Deep/b.txt', 'Photos', 'top.txt']);
  assert.deepEqual(await names(folder.id), ['Docs', 'Photos', 'top.txt'], 'nothing changed on the server');
});

test('ignore rules: left out both ways, nothing deleted when a rule is added, compared when it is removed', { skip }, async () => {
  const { a, b, folder } = await setup('ignore');
  await mkdir(path.join(a.dir, 'web/node_modules/react'), { recursive: true });
  await writeFile(path.join(a.dir, 'web/node_modules/react/index.js'), 'r');
  await writeFile(path.join(a.dir, 'web/app.js'), 'app');
  await writeFile(path.join(a.dir, 'notes.tmp'), 'tmp');
  await writeFile(path.join(a.dir, 'keep.txt'), 'k');
  await a.sync();
  await b.sync(); // b has no rules: gets everything
  assert.equal(await readFile(path.join(b.dir, 'web/node_modules/react/index.js'), 'utf8'), 'r');
  // a adds rules for things already synced: they stay on both sides, and are no longer synced
  a.engine.setIgnore(['node_modules/', '*.tmp']);
  await a.sync();
  assert.deepEqual(a.trashed, []);
  assert.equal(await readFile(path.join(a.dir, 'notes.tmp'), 'utf8'), 'tmp');
  assert.deepEqual(await names(folder.id), ['keep.txt', 'notes.tmp', 'web'], 'nothing deleted on the server');
  assert.equal(a.engine.ignoredHere.get('node_modules/')?.dirs, 1);
  assert.equal(a.engine.ignoredHere.get('*.tmp')?.items, 1);
  // new ignored items are not uploaded; ignored items on the server are not downloaded
  await writeFile(path.join(a.dir, 'more.tmp'), 'm');
  await writeFile(path.join(b.dir, 'from-b.tmp'), 'b');
  await later();
  await writeFile(path.join(a.dir, 'notes.tmp'), 'edited here, not uploaded');
  await b.sync();
  await a.sync();
  assert.deepEqual(await names(folder.id), ['from-b.tmp', 'keep.txt', 'notes.tmp', 'web']);
  assert.equal(await lstat(path.join(a.dir, 'from-b.tmp')).catch(() => null), null, 'not downloaded');
  assert.equal(a.engine.ignoredHere.get('*.tmp')?.items, 2);
  // the rule goes: compared like a first sync (same content → nothing; different → both kept)
  a.engine.setIgnore([]);
  await a.sync();
  assert.equal(await readFile(path.join(a.dir, 'from-b.tmp'), 'utf8'), 'b');
  assert.equal(await readFile(path.join(a.dir, 'web/node_modules/react/index.js'), 'utf8'), 'r');
  const top = await readdir(a.dir);
  assert.ok(top.includes('more.tmp') && top.includes('notes.tmp') && top.some((n) => n.startsWith('notes (conflicted copy')), top.join(', '));
  assert.deepEqual(a.trashed, []);
});

test('speed limits hold real uploads and downloads to the limit', { skip }, async () => {
  const { a, b } = await setup('speed');
  const data = Buffer.alloc(3 << 20, 7); // 3 MiB
  await writeFile(path.join(a.dir, 'big.bin'), data);
  try {
    uploadLimit.set(2 << 20); // 2 MiB/s: ~1 s after the first second's worth
    let t0 = Date.now();
    await a.sync();
    const up = Date.now() - t0;
    downloadLimit.set(2 << 20);
    t0 = Date.now();
    await b.sync();
    const down = Date.now() - t0;
    assert.ok(up >= 900, `upload took ${up} ms`);
    assert.ok(down >= 900, `download took ${down} ms`);
    assert.deepEqual(await readFile(path.join(b.dir, 'big.bin')), data);
  } finally {
    uploadLimit.set(0);
    downloadLimit.set(0);
  }
});

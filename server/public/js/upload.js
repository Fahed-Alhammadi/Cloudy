// Uploads with a progress panel. Works for logged-in users and public links.
// Small files go up many to a request (POST /api/uploads/batch) when the server offers it; every other file is a
// resumable chunked upload (POST /api/uploads, then PUT /api/uploads/<id>). Several requests run at once.
import { api, xhrPut, ApiError } from './api.js';
import { h, icon, fileIcon, formatSize, toast, modal, shownName } from './ui.js';
import { t, locale } from './i18n.js';

let panel = null;
let shownDest = null; // the latest upload's destination: { onShow(), isOnScreen() } for the panel's "Show in folder"
let active = 0;
let totals = { done: 0, all: 0 };

// Bumped when uploads are stopped at sign-out: the batches that were running then end without a closing message.
let generation = 0;

/** Running uploadAll() calls: "Cancel all" and signing out stop each of them. */
const jobs = new Set();

// ---- pause: "Pause all" holds every upload, a file's own pause holds that file. A running chunk stops at once and the
// file goes on from what the server already has (it says how much arrived); small files packed into a batch that is
// on its way finish it, and nothing new starts while paused.
let pausedAll = false;
const resumers = new Set();
const isPaused = (row) => pausedAll || !!row?.paused;
/** Waits until the row may go on (or is cancelled). */
function whilePaused(row) {
  if (!isPaused(row) || row.cancelled) return Promise.resolve();
  return new Promise((resolve) => {
    const check = () => { if (!isPaused(row) || row.cancelled) { resumers.delete(check); resolve(); } };
    resumers.add(check);
  });
}
function wake() {
  for (const fn of [...resumers]) fn();
  for (const job of jobs) job.pump?.();
  notify();
}
/** Waits `ms`, or until `gone()` turns true (a cancel): Cancel used to do nothing until the wait, up to a minute, was over. */
function waitUnless(ms, gone) {
  return new Promise((resolve) => {
    const end = () => { clearTimeout(timer); resumers.delete(check); resolve(); };
    const check = () => { if (gone()) end(); };
    const timer = setTimeout(end, ms);
    resumers.add(check);
    check();
  });
}
/** Pause or resume every upload (the panel's header). */
export function pauseAll(on) {
  pausedAll = on;
  if (on) for (const job of jobs) job.holdAll();
  if (panel?.isConnected) panel.updateCount();
  for (const job of jobs) job.draw();
  wake();
}

/**
 * Set once a batch was answered 404: a server from before batches (the page was loaded from a newer one). From then on
 * every file goes up on its own.
 */
let batchMissing = false;

const FOLDERS_AT_ONCE = 6;
const BATCHES_AT_ONCE = 2;
const SINGLES_BESIDE_BATCHES = 3;
const SINGLES_ALONE = 4;
/** Drops with more files than this show one summary line instead of a row per file (14,000 rows froze the page). */
const SUMMARY_FROM = 200;
/** A summary lists at most this many failed files by name; the rest are counted. */
const FAILED_ROWS = 100;
/** The server takes a manifest of 512 KiB; names are counted as UTF-8, with room to spare. */
const MANIFEST_MAX = 480 * 1024;

// Closing or reloading the tab ends running uploads: the browser asks first.
window.addEventListener('beforeunload', (e) => { if (active > 0) { e.preventDefault(); e.returnValue = ''; } });

/** Whether files are still going up (signing out asks first). */
export const uploadsRunning = () => active > 0;

/** Signing out: every running upload stops, and the panel goes (it stayed on the sign-in page). */
export function stopAllUploads() {
  generation++;
  pausedAll = false;
  for (const job of [...jobs]) job.cancel();
  if (!panel) return;
  panel.remove();
  panel = null;
  notify();
}

const count = (n) => n.toLocaleString(locale());

/** Bytes per second, smoothed over samples at least half a second apart; 0 until it is known. */
function rateMeter() {
  let last = null;
  let rate = 0;
  return {
    add(sent) {
      const now = performance.now();
      if (!last || sent < last.sent) { last = { at: now, sent }; return rate; }
      const dt = (now - last.at) / 1000;
      if (dt < 0.5) return rate;
      const r = (sent - last.sent) / dt;
      rate = rate ? rate * 0.7 + r * 0.3 : r;
      last = { at: now, sent };
      return rate;
    },
    reset() { last = null; rate = 0; },
  };
}
/** "15 s", "4 min", "1.5 h": how long the rest takes at this speed, or '' while the speed is not known. */
function timeLeft(bytes, rate) {
  if (!(rate > 0) || !(bytes > 0)) return '';
  const s = Math.max(1, Math.ceil(bytes / rate));
  if (s < 60) return t('{n} s', { n: s });
  if (s < 3600) return t('{n} min', { n: Math.ceil(s / 60) });
  return t('{n} h', { n: (Math.round(s / 360) / 10).toLocaleString(locale()) });
}
const overall = rateMeter();

// ---- the top bar's uploads ring (app.js): what is going on, told to whoever listens, at most every 200 ms
const listeners = new Set();
/** Running uploads: how many files are left, and the bytes out of all bytes (for the ring). */
export function transferState() {
  let total = 0;
  let sent = 0;
  for (const job of jobs) { total += job.total; sent += Math.min(job.total, job.finishedBytes + job.sending); }
  return { active, total, sent, paused: pausedAll && active > 0, shown: !!panel?.isConnected, open: !!panel?.isConnected && !panel.classList.contains('folded') };
}
/** fn(state) now and after every change; returns the function that stops it. */
export function watchTransfers(fn) {
  listeners.add(fn);
  fn(transferState());
  return () => listeners.delete(fn);
}
let notifyTimer = 0;
function notify() {
  if (notifyTimer) return;
  notifyTimer = setTimeout(() => {
    notifyTimer = 0;
    const state = transferState();
    for (const fn of listeners) fn(state);
  }, 200);
}
/** Opens or closes the uploads panel (the ring's button). */
export function showTransfers(open) {
  if (!panel?.isConnected) return;
  panel.setFolded(!open);
  if (open) panel.querySelector('button:not([hidden])')?.focus({ preventScroll: true });
}

/** Redraws counts and summaries at most every 150 ms: thousands of small files finish within a few seconds. */
let paintTimer = 0;
function paint() {
  if (paintTimer) return;
  paintTimer = setTimeout(() => {
    paintTimer = 0;
    for (const job of jobs) job.draw();
    if (panel?.isConnected) panel.updateCount();
  }, 150);
  notify();
}

/**
 * The panel: one row per file in the order they go up (or one summary line for a big drop), a line saying where they
 * go, and a header with the overall count. "Hide" folds it into a small bar that opens it again (it used to remove
 * the panel, and with it every way to see or cancel the running uploads). It goes away once nothing is left in it.
 */
function getPanel() {
  if (panel?.isConnected) return panel;
  const counter = h('span', { class: 'up-count' });
  const list = h('ul', {});
  const fold = h('button', { class: 'icon-btn up-fold', 'aria-label': t('Hide'), 'aria-expanded': 'true', onclick: () => setFolded(!panel.classList.contains('folded')) }, icon('down'));
  const cancelAll = h('button', { class: 'btn ghost small-btn', hidden: true, onclick: () => { for (const job of [...jobs]) job.cancel(); } }, t('Cancel all'));
  const pauseBtn = h('button', { class: 'btn small-btn up-pause-all', hidden: true, onclick: () => pauseAll(!pausedAll) });
  const showIn = h('button', { class: 'link-btn up-show', type: 'button', hidden: true, onclick: () => shownDest?.onShow?.() }, t('Show in folder'));
  panel = h('section', { class: 'upload-panel', 'aria-label': t('Uploads') },
    h('header', { onclick: (e) => { if (panel.classList.contains('folded') && !e.target.closest('button')) setFolded(false); } },
      h('div', { class: 'up-title' }, h('strong', {}, t('Uploads')), counter), h('div', { class: 'grow' }), pauseBtn, cancelAll, fold,
      h('button', { class: 'icon-btn', 'aria-label': t('Close'), onclick: () => { if (active) setFolded(true); else panel.remove(); notify(); } }, icon('x'))),
    list,
    h('footer', { class: 'up-foot' }, h('span', { class: 'grow' }, t('Keep this tab open until uploads finish.')), showIn));
  panel.updateCount = () => {
    const { total, sent } = transferState();
    if (!active || pausedAll) overall.reset();
    const left = active && !pausedAll ? timeLeft(total - sent, overall.add(sent)) : '';
    counter.textContent = !active ? t('Done')
      : pausedAll ? t('Paused · {done} of {all}', { done: count(totals.done), all: count(totals.all) })
      : left ? t('{done} of {all} · about {left} left', { done: count(totals.done), all: count(totals.all), left })
      : t('{done} of {all}', { done: count(totals.done), all: count(totals.all) });
    // "Show in folder" while the files go somewhere that is not on screen.
    showIn.hidden = !active || !shownDest?.onShow || !!shownDest.isOnScreen?.();
    cancelAll.hidden = !active;
    pauseBtn.hidden = !active;
    pauseBtn.replaceChildren(icon(pausedAll ? 'play' : 'pause'), pausedAll ? t('Resume all') : t('Pause all'));
    panel.classList.toggle('done-all', !active);
  };
  const setFolded = (folded) => {
    panel.classList.toggle('folded', folded);
    fold.setAttribute('aria-expanded', String(!folded));
    fold.setAttribute('aria-label', folded ? t('Show') : t('Hide'));
    fold.replaceChildren(icon(folded ? 'up' : 'down'));
    notify();
  };
  panel.setFolded = setFolded;
  // With the top bar's ring (signed in), the panel opens under it and "Hide" puts it away there.
  if (document.querySelector('.transfers-btn')) panel.classList.add('popover');
  document.body.append(panel);
  notify();
  return panel;
}

/** Collects File objects (with relative paths) from a drop event, walking dropped folders. Returns [{ file, path }]. */
export async function filesFromDrop(dataTransfer) {
  const out = [];
  const entries = [...dataTransfer.items].map((i) => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
  if (!entries.length) return [...dataTransfer.files].map((file) => ({ file, path: [] }));
  const walk = async (entry, path) => {
    if (entry.isFile) {
      out.push({ file: await new Promise((res, rej) => entry.file(res, rej)), path });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      let batch;
      let any = false;
      do {
        batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        for (const e of batch) { any = true; await walk(e, [...path, entry.name]); }
      } while (batch.length);
      // An empty folder is created too (it used to be left out).
      if (!any) out.push({ folder: true, path: [...path, entry.name] });
    }
  };
  for (const e of entries) await walk(e, []);
  return out;
}

/**
 * Names as the server stores them (NFC). A Mac hands out file and folder names in decomposed form ("Cafe" + a
 * combining accent): compared as they came, a folder dropped a second time was not found among the existing ones, so
 * no question was asked and every file in it failed with "already exists".
 */
const nfc = (name) => name.normalize('NFC');

export function filesFromInput(input) {
  return [...input.files].map((file) => ({
    file,
    path: file.webkitRelativePath ? file.webkitRelativePath.split('/').slice(0, -1) : [],
  }));
}

/**
 * Before anything is sent: items whose name is already taken in the destination folder (a file or a dropped folder
 * at the top). One question for all of them: replace (the old file is kept under Versions; a folder is merged), keep
 * both (the new one gets "name (2)"), or skip them. Returns 'replace' | 'keep' | 'skip', or null to cancel.
 */
async function askConflicts(items, existing) {
  const taken = new Map(existing.map((c) => [c.name, c]));
  const names = [...new Set(items.map((it) => it.path[0] ?? it.name).filter((n) => n && taken.has(n)))];
  if (!names.length) return 'replace';
  const list = h('ul', { class: 'plain-list conflict-list' }, names.slice(0, 6).map((n) => h('li', {}, icon(taken.get(n).isDir ? 'folder' : 'file'), h('span', { class: 'grow', dir: 'auto' }, shownName(n)))),
    names.length > 6 && h('li', { class: 'muted' }, t('and {n} more', { n: names.length - 6 })));
  return modal({
    title: names.length === 1 ? t('"{name}" already exists', { name: shownName(names[0]) }) : t('{n} items already exist', { n: names.length }),
    body: h('div', {}, h('p', {}, t('What should happen to the items that are already in this folder?')), list,
      h('p', { class: 'muted small' }, t('Replaced files keep their old content under Versions. Folders with the same name are merged.'))),
    buttons: [
      { label: t('Cancel'), value: null },
      { label: t('Skip them'), value: 'skip' },
      { label: t('Keep both'), value: 'keep' },
      { label: t('Replace'), value: 'replace', primary: true },
    ],
  });
}

/** "Folder (2)", the first one not in `names`. For folders: the number goes at the end ("Photos 2024.06 (2)"). */
function freeName(name, names) {
  if (!names.has(name)) return name;
  for (let i = 2; ; i++) if (!names.has(`${name} (${i})`)) return `${name} (${i})`;
}

/** Runs fn over list, at most n at a time. */
async function each(list, n, fn) {
  let next = 0;
  const worker = async () => { while (next < list.length) await fn(list[next++]); };
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, worker));
}

const keyOf = (path) => path.join('/');

/**
 * The dropped folder tree, created level by level, several folders at a time. Existing folders are merged (each one
 * listed once); folders made here are known to be empty and are not listed. Returns the folder ids by path, and the
 * error of each folder that could not be made (a file in the way…), which then belongs to every file inside it.
 */
async function makeFolders(paths, target, topListing, stopped) {
  const ids = new Map([['', target.parentId]]);
  const errors = new Map();
  const fresh = new Set();
  const listings = new Map();
  if (topListing) listings.set(target.parentId, Promise.resolve(topListing));
  const listing = (id) => {
    if (!listings.has(id)) listings.set(id, target.listChildren(id));
    return listings.get(id);
  };
  const levels = [];
  for (const path of paths.values()) (levels[path.length - 1] ??= []).push(path);
  for (const level of levels) {
    if (!level || stopped()) continue;
    await each(level, FOLDERS_AT_ONCE, async (path) => {
      if (stopped()) return;
      const key = keyOf(path);
      const parentKey = keyOf(path.slice(0, -1));
      if (errors.has(parentKey)) return void errors.set(key, errors.get(parentKey));
      const parent = ids.get(parentKey);
      const name = path[path.length - 1];
      try {
        let id;
        if (!fresh.has(parent)) {
          const found = (await listing(parent)).find((c) => c.name === name);
          // A file has the folder's name: the server would refuse the folder; say so for the files that go in it (it
          // used to fail with "Cannot read properties of undefined").
          if (found && !found.isDir) throw new ApiError(409, t('A file named "{name}" is in the way', { name: shownName(name) }));
          id = found?.id;
        }
        if (!id) {
          try {
            id = (await target.mkdir(parent, name)).id;
            fresh.add(id);
          } catch (e) {
            if (e.status !== 409) throw e;
            const again = (await target.listChildren(parent)).find((c) => c.isDir && c.name === name);
            if (!again) throw e;
            id = again.id;
          }
        }
        ids.set(key, id);
      } catch (e) {
        errors.set(key, e);
      }
    });
  }
  return { ids, errors };
}

/** POST of a Blob with upload progress, abortable through req.xhr; req.sent turns true once every byte is out. */
function xhrPost(url, blob, req, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    req.xhr = xhr;
    xhr.open('POST', url);
    xhr.setRequestHeader('X-Cloudy-Request', '1');
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => {
      onProgress(e.loaded);
      // Every byte is out: from now on the server may store all of it, so a cancel must not call the batch back (its
      // files would be sent again). Noted at once, not only when upload.onload fires a moment later.
      if (e.loaded >= blob.size && !req.sent) { req.sent = true; req.onSent?.(); }
    };
    xhr.upload.onload = () => { onProgress(blob.size); if (!req.sent) { req.sent = true; req.onSent?.(); } };
    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* not json */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new ApiError(xhr.status, (data && data.error) || xhr.statusText, data));
    };
    xhr.onerror = () => reject(new ApiError(0, 'Network error'));
    xhr.onabort = () => reject(new ApiError(-1, 'Cancelled'));
    xhr.send(blob);
  });
}

const encoder = new TextEncoder();

/** A random id for a batch. crypto.randomUUID exists only on HTTPS pages (and localhost); a plain-HTTP LAN address has
 * crypto.getRandomValues only. */
function batchId() {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Small files in the order they go up, packed into batches: at most `limits.files` files and `limits.bytes` bytes
 * each, and a manifest the server takes.
 */
function packBatches(rows, limits) {
  const batches = [];
  let cur = [];
  let bytes = 0;
  let manifest = 0;
  for (const row of rows) {
    const size = row.file.size;
    // parentId, size, keepBoth and the JSON around them fit in 80 bytes.
    const entry = encoder.encode(JSON.stringify(row.name)).length + 80;
    if (cur.length && (cur.length >= limits.files || bytes + size > limits.bytes || manifest + entry > MANIFEST_MAX)) {
      batches.push(cur);
      cur = [];
      bytes = 0;
      manifest = 0;
    }
    cur.push(row);
    bytes += size;
    manifest += entry;
  }
  if (cur.length) batches.push(cur);
  return batches;
}

/**
 * target = {
 *   parentId,
 *   startUrl: '/api/uploads' | '/api/public/<token>/uploads',
 *   batch: { url: '/api/uploads/batch', files, bytes } when the server takes many small files in one request,
 *   listChildren(id) -> [{id,name,isDir}],
 *   mkdir(parentId, name) -> {id},
 *   askConflicts: false for public links (their uploads never replace anything)
 * }
 * info = { dest: {id, name}, isOnScreen(), onShow() }: where the files go, for the panel and the closing message.
 */
export async function uploadAll(items, target, onFinished, info = {}) {
  if (!items.length) return;
  // From here on every name is in the server's form: `name` for a file, `path` for the folders above it.
  items = items.map((it) => ({ ...it, path: it.path.map(nfc), name: it.file ? nfc(it.file.name) : undefined }));
  // Same names: ask once (signed-in uploads only; public-link visitors' files are always renamed by the server).
  // A retried file goes up the way its first try was asked to (no second question).
  let onConflict = info.retry?.onConflict ?? 'replace';
  let existing = null;
  if (target.askConflicts !== false && !info.retry) {
    // Without the folder's list nobody can say which names are taken: stop rather than replace files unasked (a busy
    // server or a dropped connection here used to mean "replace" without the question).
    try { existing = await target.listChildren(target.parentId); } catch (err) {
      toast(t('Nothing was uploaded: the folder could not be read ({error}). Try again.', { error: err?.message ?? err }), 'error');
      return;
    }
    const choice = await askConflicts(items, existing ?? []);
    if (!choice) return;
    onConflict = choice;
    const names = new Set((existing ?? []).map((c) => c.name));
    if (choice === 'skip') items = items.filter((it) => !names.has(it.path[0] ?? it.name));
    if (choice === 'keep') {
      // Dropped folders whose name is taken go into a new "Folder (2)"; files get renamed by the server.
      const renameTop = new Map();
      for (const it of items) {
        const top = it.path[0];
        if (top !== undefined && names.has(top) && !renameTop.has(top)) {
          const fresh = freeName(top, names);
          names.add(fresh);
          renameTop.set(top, fresh);
        }
      }
      items = items.map((it) => (it.path.length && renameTop.has(it.path[0]) ? { ...it, path: [renameTop.get(it.path[0]), ...it.path.slice(1)] } : it));
    }
    if (!items.length) return;
  }
  const p = getPanel();
  const ul = p.querySelector('ul');
  if (info.dest && info.onShow) shownDest = info;
  const gen = generation;

  // Keep both: only the top level asked; files inside a dropped folder that is merged are replaced as usual.
  const uploads = items.filter((it) => !it.folder).map((it) => ({
    file: it.file, name: it.name, path: it.path, keepBoth: onConflict === 'keep' && it.path.length === 0,
    state: 'queued', sent: 0, parentId: undefined, batch: null, cancelled: false, current: null,
  }));
  const summary = uploads.length > SUMMARY_FROM;
  const job = {
    cancelled: false,
    done: 0, failures: 0, cancelledCount: 0,
    total: uploads.reduce((a, r) => a + r.file.size, 0), finishedBytes: 0, sending: 0,
    draw: () => {},
    cancel: () => {
      job.cancelled = true;
      for (const row of uploads) cancelRow(row);
    },
  };
  jobs.add(job);

  if (info.dest) ul.append(h('li', { class: 'up-dest' }, icon('folder'), h('span', { dir: 'auto' }, t('To {folder}', { folder: shownName(info.dest.name) }))));

  // ---- rows: one per file for a small drop; for a big one a summary, and rows only for files that failed
  let anchor = null; // failed files of a big drop are listed under its summary
  let failedRows = 0;
  let moreFailed = null;
  if (summary) {
    const line = h('span', { class: 'up-name' });
    const sizes = h('span', { class: 'muted' });
    const bar = h('progress', { max: 1, value: 0, 'aria-label': t('Uploading {n} files', { n: count(uploads.length) }) });
    const stop = h('button', { class: 'icon-btn up-cancel', 'aria-label': t('Cancel these uploads'), onclick: () => job.cancel() }, icon('x'));
    const summaryLi = h('li', { class: 'up-summary' }, line, sizes, stop, bar);
    ul.append(summaryLi);
    anchor = summaryLi;
    job.draw = () => {
      const settled = job.done + job.failures + job.cancelledCount;
      const sent = Math.min(job.total, job.finishedBytes + job.sending);
      const over = settled === uploads.length;
      line.textContent = over
        ? t('{done} of {all} files uploaded', { done: count(job.done), all: count(uploads.length) })
        : t('{done} of {all} files', { done: count(settled), all: count(uploads.length) });
      sizes.textContent = over
        ? (job.failures ? t('{n} failed', { n: count(job.failures) }) : job.cancelledCount ? t('Cancelled') : t('Done'))
        : `${formatSize(sent)} / ${formatSize(job.total)}`;
      bar.value = job.total ? sent / job.total : (uploads.length ? settled / uploads.length : 1);
      if (over) {
        stop.remove();
        if (!job.failures) summaryLi.classList.add('done');
      }
    };
    job.draw();
  } else {
    for (const row of uploads) {
      const { file, path, name } = row;
      row.bar = h('progress', { max: 100, value: 0 });
      row.status = h('span', { class: 'muted' }, formatSize(file.size));
      row.cancelBtn = h('button', { class: 'icon-btn up-cancel', 'aria-label': t('Cancel upload of {name}', { name: shownName(name) }), onclick: () => cancelRow(row) }, icon('x'));
      // Pause for a file sent on its own (small files go up packed together, too fast to pause one by one).
      row.pauseBtn = target.batch && file.size <= target.batch.bytes ? null : h('button', { class: 'icon-btn up-pause', onclick: () => pauseRow(row, !row.paused) });
      row.bar.setAttribute('aria-label', shownName(name));
      row.rate = rateMeter();
      row.li = h('li', { class: 'up-row' }, fileIcon({ name, mime: file.type }),
        h('div', { class: 'up-main' }, h('div', { class: 'up-name', title: shownName([...path, name].join('/')), dir: 'auto' }, shownName(name)), row.bar, row.status),
        row.pauseBtn, row.cancelBtn);
      drawPause(row);
      ul.append(row.li);
    }
  }

  /** How much of a file is out: the row's bar, and the summary's byte count. */
  const sentTo = (row, n) => {
    job.sending += n - row.sent;
    row.sent = n;
    notify();
    if (row.li && row.state !== 'settled') {
      row.bar.value = row.file.size ? (n / row.file.size) * 100 : 0;
      const size = row.file.size;
      const rate = row.rate.add(n);
      const left = n < size ? timeLeft(size - n, rate) : '';
      row.status.textContent = left
        ? t('{sent} of {size} · {speed}/s · {left} left', { sent: formatSize(n), size: formatSize(size), speed: formatSize(rate), left })
        : t('{sent} of {size}', { sent: formatSize(n), size: formatSize(size) });
    }
    if (summary) paint();
  };
  for (const row of uploads) {
    row.sentTo = (n) => sentTo(row, n);
    row.note = (text) => { if (row.status) row.status.textContent = text; };
    row.redraw = () => drawPause(row);
  }

  let foldersFailed = 0; // empty dropped folders that could not be made
  /** A line for something that failed and has no row of its own: at most FAILED_ROWS of them, then a count. */
  const listFailed = (name, message) => {
    const add = (li) => { if (anchor) anchor.after(li); else ul.append(li); anchor = li; };
    if (failedRows < FAILED_ROWS) {
      failedRows++;
      add(h('li', { class: 'failed' }, h('div', { class: 'up-name', title: shownName(name), dir: 'auto' }, shownName(name)), h('span', { class: 'up-why' }, t(message))));
    } else {
      if (!moreFailed) add((moreFailed = h('li', { class: 'failed up-more' })));
      moreFailed.textContent = t('and {n} more failed', { n: count(job.failures + foldersFailed - failedRows) });
    }
  };

  const settle = (row, outcome, message) => {
    if (row.state === 'settled') return;
    job.sending -= row.sent;
    row.sent = 0;
    row.state = 'settled';
    job.finishedBytes += row.file.size;
    if (outcome === 'done') job.done++;
    else if (outcome === 'cancelled') job.cancelledCount++;
    else job.failures++;
    active--;
    totals.done++;
    if (row.li) {
      if (outcome === 'done') {
        row.bar.value = 100;
        row.status.replaceChildren(icon('check'), h('span', {}, t('Uploaded · {size}', { size: formatSize(row.file.size) })));
        row.li.classList.add('done');
      } else if (outcome === 'cancelled') {
        row.li.classList.add('cancelled');
        row.status.textContent = t('Cancelled');
      } else {
        row.li.classList.add('failed');
        row.status.replaceChildren(icon('alert'), h('span', {}, t(message)));
        // Retry sends this one file again, to the same place, as its first try was asked to go.
        if (row.file) row.li.append(h('button', { class: 'btn small-btn up-retry', type: 'button', onclick: () => {
          row.li.remove();
          uploadAll([{ file: row.file, path: row.path }], target, onFinished, { ...info, retry: { onConflict } });
        } }, icon('retry'), t('Retry')));
      }
      row.cancelBtn.remove();
      row.pauseBtn?.remove();
    } else if (outcome === 'failed') {
      listFailed([...row.path, row.name].join('/'), message);
    }
    paint();
  };

  /** A file's pause button and status line, after a pause or resume (its own or "Pause all"). */
  function drawPause(row) {
    if (!row.pauseBtn) return;
    const held = isPaused(row);
    row.pauseBtn.replaceChildren(icon(row.paused ? 'play' : 'pause'));
    row.pauseBtn.setAttribute('aria-label', row.paused ? t('Resume upload of {name}', { name: shownName(row.name) }) : t('Pause upload of {name}', { name: shownName(row.name) }));
    row.pauseBtn.disabled = pausedAll; // "Resume all" first
    row.li.classList.toggle('paused', held);
    if (held) row.rate?.reset();
    if (held) row.status.textContent = row.sent ? t('Paused · {sent} of {size}', { sent: formatSize(row.sent), size: formatSize(row.file.size) }) : t('Paused');
    else if (row.state === 'queued') row.status.textContent = formatSize(row.file.size);
  }
  /** Holds a running file: its chunk stops now, and it goes on from what the server has once resumed. */
  function hold(row) {
    if (row.state === 'sending' && !row.batch) row.current?._xhr?.abort();
  }
  function pauseRow(row, on) {
    if (row.state === 'settled') return;
    row.paused = on;
    if (on) hold(row);
    drawPause(row);
    wake();
  }
  job.holdAll = () => { for (const row of uploads) if (row.state === 'sending') hold(row); };
  const drawJob = job.draw;
  job.draw = () => { drawJob(); if (!summary) for (const row of uploads) if (row.state !== 'settled') drawPause(row); };

  /** Cancel one file. A file whose batch is already sent cannot be taken back: it gets the batch's answer. */
  function cancelRow(row) {
    if (row.state === 'settled' || row.batch?.sent) return;
    row.cancelled = true;
    if (row.state === 'queued') settle(row, 'cancelled');
    else if (row.batch) row.batch.xhr?.abort();
    else row.current?._xhr?.abort();
    wake(); // a paused file stops waiting and ends
  }

  active += uploads.length;
  totals.all += uploads.length;
  p.updateCount();

  // ---- folders first: the whole dropped tree, level by level (empty dropped folders included)
  const paths = new Map();
  for (const it of items) {
    for (let i = 1; i <= it.path.length; i++) {
      const sub = it.path.slice(0, i);
      paths.set(keyOf(sub), sub);
    }
  }
  const folders = paths.size
    ? await makeFolders(paths, target, existing, () => job.cancelled)
    : { ids: new Map([['', target.parentId]]), errors: new Map() };
  // An empty folder that was refused has no file to say so for it.
  for (const it of items) {
    const refused = it.folder && folders.errors.get(keyOf(it.path));
    if (!refused) continue;
    foldersFailed++;
    listFailed(it.path.join('/'), refused.message);
  }
  const ready = [];
  for (const row of uploads) {
    if (row.state === 'settled') continue;
    const key = keyOf(row.path);
    if (job.cancelled) settle(row, 'cancelled');
    else if (folders.errors.has(key)) settle(row, 'failed', folders.errors.get(key).message);
    else {
      row.parentId = folders.ids.get(key);
      ready.push(row);
    }
  }

  // ---- files: small ones in batches (two requests at a time), the others on their own beside them
  const batching = () => !!target.batch && !batchMissing;
  const batchQueue = [];
  const singleQueue = [];
  if (batching()) {
    batchQueue.push(...packBatches(ready.filter((r) => r.file.size <= target.batch.bytes), target.batch));
    singleQueue.push(...ready.filter((r) => r.file.size > target.batch.bytes));
  } else {
    singleQueue.push(...ready);
  }
  let runningBatches = 0;
  let runningSingles = 0;
  let finish;
  const finished = new Promise((resolve) => { finish = resolve; });

  const sendBatch = async (rows) => {
    const entries = rows.map((r) => ({ parentId: r.parentId, name: r.name, size: r.file.size, ...(r.keepBoth ? { keepBoth: true } : {}) }));
    // The batch's id: an answer lost on the way back is asked for again with the same batch, and a server that stored
    // it already answers with what it stored (sending the files one by one instead made a second copy of each).
    const head = `${JSON.stringify({ batch: batchId(), files: entries })}\n`;
    const starts = [];
    let at = encoder.encode(head).length;
    for (const r of rows) { starts.push(at); at += r.file.size; }
    const req = { xhr: null, sent: false };
    // Once every byte is out the files cannot be called back: their cancel buttons go.
    req.onSent = () => rows.forEach((r) => r.cancelBtn?.remove());
    for (const r of rows) { r.state = 'sending'; r.batch = req; }
    rows[0].li?.scrollIntoView({ block: 'nearest' });
    try {
      const body = new Blob([head, ...rows.map((r) => r.file)]);
      let answer;
      for (let attempt = 0; ; attempt++) {
        try {
          answer = await xhrPost(target.batch.url, body, req,
            (loaded) => rows.forEach((r, i) => r.sentTo(Math.max(0, Math.min(r.file.size, loaded - starts[i])))));
          break;
        } catch (e) {
          // No answer, or a busy or failing server: the same batch again, twice, before the files go one by one.
          const again = e.status === 0 || e.status === 429 || (e.status >= 500 && e.status !== 507);
          if (!again || attempt >= 2) throw e;
          await waitUnless(1000 * 2 ** attempt, () => rows.some((r) => r.cancelled));
          if (rows.some((r) => r.cancelled)) throw new ApiError(-1, 'Cancelled');
          // req.sent stays as it was: once a try got every byte out, the server may hold the batch, and the files must
          // not be called back (the next try with the same id only fetches that answer).
        }
      }
      const results = answer?.results;
      if (!Array.isArray(results) || results.length !== rows.length) throw new ApiError(500, 'Unexpected answer from the server');
      results.forEach((res, i) => (res?.node ? settle(rows[i], 'done') : settle(rows[i], 'failed', res?.error || 'Upload failed')));
    } catch (e) {
      const left = [];
      for (const r of rows) {
        r.batch = null;
        if (r.state === 'settled') continue;
        r.sentTo(0);
        r.state = 'queued';
        // ("Cancel all" pressed while the batch could not be called back any more: it failed, so its files end here.)
        if (job.cancelled || (e.status === -1 && r.cancelled)) settle(r, 'cancelled');
        else {
          left.push(r);
          // The files go again: they can be cancelled again (the button went when every byte was out).
          if (r.cancelBtn && !r.cancelBtn.isConnected) r.li.append(r.cancelBtn);
        }
      }
      if (!left.length) return;
      // Cancelled files are out; the others of that batch go again together.
      if (e.status === -1) return void batchQueue.unshift(left);
      // An older server (404), or a failure of the whole request (no answer, busy, full…): each file is tried on its
      // own, which retries and resumes, so nothing is lost and a refusal is reported for the file it concerns.
      if (e.status === 404) batchMissing = true;
      singleQueue.unshift(...left);
    }
  };

  const sendSingle = async (row) => {
    row.state = 'sending';
    row.li?.scrollIntoView({ block: 'nearest' });
    try {
      await uploadOne(row, target.startUrl, row.parentId, target.listChildren, row.keepBoth ? 'rename' : undefined);
      settle(row, 'done');
    } catch (e) {
      settle(row, row.cancelled ? 'cancelled' : 'failed', e.message);
    }
  };

  const pump = () => {
    if (pausedAll) {
      // Nothing new starts (wake() pumps again), but a job whose last files ended meanwhile still finishes.
      const waiting = batchQueue.some((rows) => rows.some((r) => r.state === 'queued')) || singleQueue.some((r) => r.state === 'queued');
      if (!runningBatches && !runningSingles && !waiting) finish();
      return;
    }
    while (runningBatches < BATCHES_AT_ONCE && batchQueue.length) {
      const rows = batchQueue.shift().filter((r) => r.state === 'queued');
      if (!rows.length) continue;
      if (!batching()) { singleQueue.push(...rows); continue; }
      runningBatches++;
      // A batch that fails in a way sendBatch did not expect still never strands its files: they go one by one.
      sendBatch(rows)
        .catch(() => { for (const r of rows) if (r.state !== 'settled') { r.state = 'queued'; r.batch = null; singleQueue.push(r); } })
        .finally(() => { runningBatches--; pump(); });
    }
    const most = batching() ? SINGLES_BESIDE_BATCHES : SINGLES_ALONE;
    const held = [];
    while (runningSingles < most && singleQueue.length) {
      const row = singleQueue.shift();
      if (row.state !== 'queued') continue;
      if (row.paused) { held.push(row); continue; } // a paused file waits in line, and the next one goes
      runningSingles++;
      sendSingle(row).finally(() => { runningSingles--; pump(); });
    }
    singleQueue.unshift(...held);
    if (!runningBatches && !runningSingles && !batchQueue.length && !singleQueue.length) finish();
  };
  job.pump = pump;
  pump();
  await finished;
  job.pump = null;

  jobs.delete(job);
  job.draw();
  if (panel?.isConnected) panel.updateCount();
  if (!active) { totals = { done: 0, all: 0 }; pausedAll = false; }
  notify();
  if (gen !== generation) return; // stopped at sign-out
  // Cancelled uploads are what the user asked for, not failures.
  const failures = job.failures + foldersFailed;
  const uploaded = job.done;
  if (failures) toast(t('{n} upload(s) failed', { n: failures }), 'error');
  else if (uploaded) {
    toast(info.dest ? t('Uploaded {n} file(s) to {folder}', { n: uploaded, folder: shownName(info.dest.name) }) : t('Uploaded {n} file(s)', { n: uploaded }), 'info',
      info.dest && info.onShow && !info.isOnScreen?.() ? { label: t('Show'), onclick: info.onShow } : undefined);
  }
  if (onFinished) onFinished();
  // Finished rows go after a while; the panel goes with its last row (failed ones stay until closed).
  if (!active) {
    setTimeout(() => {
      if (active || !panel) return;
      panel.querySelectorAll('li.done, li.cancelled, li.up-dest').forEach((li) => li.remove());
      if (!panel.querySelector('li')) panel.remove();
      else panel.updateCount();
      notify();
    }, 4000);
  }
}

/**
 * After the upload went away on the server: is the file in its folder with its full size (that is, stored)? It must
 * also have changed since the upload started: with Replace, the old file of that name and size would match too.
 * (The server sets the time when it stores the file; `started` is this browser's clock, so a little slack for
 * clocks that differ. A file wrongly taken for not stored is only reported as failed and can be tried again.)
 */
const CLOCK_SLACK = 30_000;
async function storedAlready(session, row, parentId, listChildren, started) {
  const name = session.name ?? row.name;
  const fresh = (c) => !(Date.parse(c.mtime) < started - CLOCK_SLACK);
  return !!(await listChildren?.(parentId).then((list) => list.some((c) => c.name === name && !c.isDir && c.size === row.file.size && fresh(c)), () => false));
}

async function uploadOne(row, startUrl, parentId, listChildren, onConflict) {
  const { file } = row;
  const started = Date.now();
  const session = await api('POST', startUrl, { parentId, name: row.name, size: file.size, ...(onConflict ? { onConflict } : {}) });
  let offset = 0;
  let errors = 0;
  for (;;) {
    if (isPaused(row) && !row.cancelled) {
      row.redraw?.();
      await whilePaused(row);
      // Where to go on from: what the server has (a stopped chunk may have left part of itself there).
      if (!row.cancelled) {
        try {
          offset = (await api('GET', `/api/uploads/${session.id}`)).received;
        } catch (e) {
          // Gone: the stopped chunk may have been the last one, and the server finishes an upload by removing it.
          // Done only when the file is there with its size; any other 404 ends the upload (no stale offset).
          if (e.status === 404) {
            if (await storedAlready(session, row, parentId, listChildren, started)) return null;
            throw e;
          }
        }
      }
    }
    if (row.cancelled) {
      await api('DELETE', `/api/uploads/${session.id}`).catch(() => {});
      throw new ApiError(-1, 'Cancelled');
    }
    const chunk = file.slice(offset, offset + session.chunkSize);
    row.current = chunk;
    let r;
    try {
      r = await xhrPut(`/api/uploads/${session.id}`, chunk, { 'Upload-Offset': String(offset) }, (loaded) => row.sentTo(offset + loaded));
    } catch (e) {
      if (row.cancelled || (e.status === -1 && isPaused(row))) continue;
      // Final answers from Cloudy end the upload (a deleted folder, a full quota, a name taken by a folder…); only a
      // lost answer, a proxy's 502–504, "Offset mismatch" and "Chunk already in progress" are tried again.
      const resumable = e.status === 409 && /Offset mismatch|Chunk already in progress/.test(e.message);
      const final = e.status === 507 || (e.status >= 400 && e.status < 500 && e.status !== 408 && !resumable);
      if (final || ++errors > 6) throw e;
      const noAnswer = [0, 408, 502, 503, 504].includes(e.status);
      row.note(t('Retrying…'));
      await waitUnless(1000 * 2 ** errors, () => row.cancelled);
      if (row.cancelled) continue;
      // Still offline? That is one more failed attempt, not the end of the upload.
      try {
        offset = (await api('GET', `/api/uploads/${session.id}`)).received;
      } catch (e2) {
        // The answer to the last chunk was lost and the upload is gone: the server finishes an upload by removing
        // it, so the file may well be stored. It counts as done only when it is there with its size (a failure
        // that also removes the upload, such as a deleted folder, is not reported as done).
        if (e2.status === 404 && noAnswer && offset + chunk.size >= file.size && await storedAlready(session, row, parentId, listChildren, started)) return null;
        if (e2.status === 507 || (e2.status >= 400 && e2.status < 500 && e2.status !== 408)) throw e2;
      }
      continue;
    }
    errors = 0;
    offset = r.received;
    if (r.done) return r.node;
  }
}

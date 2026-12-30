// Browser tests of the web app (Playwright, Chromium), run in CI against the running container:
//   cd tests/web && npm ci && npx playwright install --with-deps chromium && node run.mjs http://localhost:8080 admin <password>
// BROWSER=firefox or BROWSER=webkit (Safari's engine) runs them in that browser; files are then dropped by the page itself.
// They drive the real pages the way people use them: upload by button and by dropping files, dropping onto a folder,
// moving with Undo, the Move dialog, selection, sorting, list/grid, the editor, sharing, the trash, right-to-left,
// and Administration (confirming with the administrator's password, the limits).
import * as playwright from 'playwright';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';

/** A plain RGB PNG that browsers decode (a picture to upload as a profile picture). */
function solidPng(width, height, [r, g, b]) {
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8); // 8 bits per channel, RGB, no interlace
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [r, g, b]).flat())]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}

const [BASE, ADMIN, ADMIN_PW] = process.argv.slice(2);
if (!ADMIN_PW) { console.error('usage: node run.mjs <base url> <admin> <password>'); process.exit(2); }
const H = { 'X-Cloudy-Request': '1', 'Content-Type': 'application/json' };
let passed = 0;
let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + JSON.stringify(detail).slice(0, 400)}`);
  ok ? passed++ : failed++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const cookies = new Map();
async function cookieOf(user, password) {
  if (!cookies.has(user)) {
    const r = await fetch(`${BASE}/api/login`, { method: 'POST', headers: H, body: JSON.stringify({ user, password }) });
    cookies.set(user, r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '));
  }
  return cookies.get(user);
}

async function apiSession(user, password) {
  const r = await fetch(`${BASE}/api/login`, { method: 'POST', headers: H, body: JSON.stringify({ user, password }) });
  if (r.status !== 200) throw new Error(`login ${user}: ${r.status}`);
  const cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  return async (method, p, body) => {
    const res = await fetch(BASE + p, { method, headers: { ...H, cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    try { return { status: res.status, body: JSON.parse(text) }; } catch { return { status: res.status, body: text }; }
  };
}

// A user of its own, with a few folders and files.
const USER = `web${Date.now().toString(36)}`;
const PW = 'web-test-pass-123';
const admin = await apiSession(ADMIN, ADMIN_PW);
await admin('POST', '/api/admin/users', { id: USER, password: PW, displayName: 'Web Test' });
const api = await apiSession(USER, PW);
const me = (await api('GET', '/api/me')).body;
const mk = async (parent, name) => (await api('POST', `/api/nodes/${parent}/folders`, { name })).body;
const put = async (parent, name, content) => (await api('POST', `/api/nodes/${parent}/files`, { name, content })).body;
const invoices = await mk(me.rootId, 'Invoices');
const work = await mk(me.rootId, 'Work');
await mk(me.rootId, 'Photos');
for (const n of [1, 2, 10, 11]) await put(invoices.id, `Invoice ${n}.txt`, 'x'.repeat(n));
await put(me.rootId, 'notes.md', '# Notes\n');
await put(me.rootId, 'big.txt', 'x'.repeat(5000));

// Files to drop from "the computer".
const dir = mkdtempSync(path.join(tmpdir(), 'cloudy-web-'));
writeFileSync(path.join(dir, 'receipt.txt'), 'receipt');
writeFileSync(path.join(dir, 'notes.md'), '# Other notes\n');
writeFileSync(path.join(dir, 'later.txt'), 'later');
mkdirSync(path.join(dir, 'Trip'));
writeFileSync(path.join(dir, 'Trip', 'day1.txt'), 'day one');

const engine = process.env.BROWSER || 'chromium';
const browser = await playwright[engine].launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const cdp = engine === 'chromium' ? await context.newCDPSession(page) : null;
const drag = (type, x, y, files) => cdp.send('Input.dispatchDragEvent', { type, x, y, data: { items: [], files, dragOperationsMask: 1 } });
/** Drags files from the computer to (x, y): enter, two moves (the second gives the element its dragover), drop. */
const dropFiles = async (files, x, y, before) => {
  if (!cdp) return dropInPage(files, x, y, before);
  await drag('dragEnter', x, y, files);
  await drag('dragOver', x, y, files);
  await drag('dragOver', x + 1, y, files);
  await sleep(150);
  if (before) await before();
  await drag('drop', x + 1, y, files);
};
/** The same for browsers without Chrome's drag commands: the events are made in the page. A folder is a picked one. */
const dropInPage = async (files, x, y, before) => {
  if (files.some((f) => statSync(f).isDirectory())) return page.locator('input[type=file][webkitdirectory]').first().setInputFiles(files[0]);
  const list = files.map((f) => ({ name: path.basename(f), data: readFileSync(f).toString('base64') }));
  const fire = (types) => page.evaluate(({ list, x, y, types }) => {
    const dt = new DataTransfer();
    DataTransferItem.prototype.webkitGetAsEntry = () => null; // a file made here is on no disk: Safari cannot open its entry
    for (const f of list) dt.items.add(new File([Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0))], f.name));
    for (const type of types) document.elementFromPoint(x, y).dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, dataTransfer: dt }));
  }, { list, x, y, types });
  await fire(['dragenter', 'dragover', 'dragover']);
  await sleep(150);
  if (before) await before();
  await fire(['drop']);
};
const children = async (id) => (await api('GET', `/api/nodes/${id}`)).body.children;
const center = async (locator) => {
  let b = null;
  for (let i = 0; i < 20 && !(b = await locator.boundingBox()); i++) await sleep(50); // a live update may just be replacing the row
  return { x: b.x + Math.min(b.width / 2, 300), y: b.y + b.height / 2 };
};
const toasts = () => page.locator('.toasts .toast').allTextContents();
/** Stores bytes as a file through the upload API (the JSON file endpoint takes text only). */
const upload = async (parent, name, bytes) => {
  const start = (await api('POST', '/api/uploads', { parentId: parent, name, size: bytes.length })).body;
  const cookie = await cookieOf(USER, PW);
  const r = await fetch(`${BASE}/api/uploads/${start.id}`, { method: 'PUT', headers: { 'X-Cloudy-Request': '1', 'Content-Type': 'application/octet-stream', 'Upload-Offset': '0', cookie }, body: bytes });
  return r.json();
};

console.log('== sign in');
await page.goto(`${BASE}/`);
await page.fill('input[name=username]', USER);
await page.fill('input[name=password]', PW);
await page.click('button[type=submit]');
await page.waitForSelector('.home-view');
check('signed in on Home', (await page.title()) === 'Home – Cloudy', await page.title());
check('Home shows the top folders under Quick access', (await page.locator('.quick-card', { hasText: 'Invoices' }).count()) === 1);
check('Home lists recent files under a day heading', (await page.locator('.home-view .file-row').count()) >= 1 && (await page.locator('.home-view tr.group-row').count()) >= 1);
await page.locator('.sidebar a[data-view="files"]').click();
await page.waitForSelector('.home-view', { state: 'detached' });
await page.waitForSelector('.file-row');
check('signed in, files listed', (await page.locator('.file-row').count()) >= 5);
check('tab title names the view', (await page.title()) === 'My files – Cloudy', await page.title());

console.log('== drop files from the computer');
{
  const row = page.locator('.file-row', { hasText: 'Invoices' });
  const p = await center(row);
  let strip = '';
  await dropFiles([path.join(dir, 'receipt.txt')], p.x, p.y, async () => { strip = await page.locator('#drop-strip').innerText(); });
  check('strip names the folder under the pointer', /Invoices/.test(strip), strip);
  await page.waitForSelector('.upload-panel li.done', { timeout: 15000 });
  await sleep(300);
  check('file dropped on a folder row lands in that folder', (await children(invoices.id)).some((c) => c.name === 'receipt.txt'));
  check('message names the destination and offers Show', (await toasts()).some((t) => /Invoices/.test(t) && /Show/.test(t)), await toasts());
}
{
  const side = await page.locator('.sidebar').boundingBox();
  await dropFiles([path.join(dir, 'Trip')], side.x + side.width / 2, side.y + side.height - 150);
  await page.waitForSelector('.upload-panel li.done', { timeout: 15000 });
  await sleep(500);
  const top = await children(me.rootId);
  const trip = top.find((c) => c.name === 'Trip');
  check('a folder dropped beside the list goes into the folder on screen', !!trip && (await children(trip.id)).some((c) => c.name === 'day1.txt'));
  check('the strip is gone after the drop (top bar uncovered)', !(await page.locator('#drop-strip').isVisible()));
}
if (cdp) {
  // A drag that leaves the window or is cancelled: no more dragover events, the strip goes away by itself.
  const p = await center(page.locator('.file-row', { hasText: 'big.txt' }));
  await drag('dragEnter', p.x, p.y, [path.join(dir, 'receipt.txt')]);
  await drag('dragOver', p.x, p.y, [path.join(dir, 'receipt.txt')]);
  await sleep(200);
  const shown = await page.locator('#drop-strip').isVisible();
  await drag('dragCancel', p.x, p.y, [path.join(dir, 'receipt.txt')]);
  await sleep(1300);
  check('a cancelled drag shows the strip, then hides it', shown && !(await page.locator('#drop-strip').isVisible()));
}

console.log('== same name: asked once');
{
  const list = await page.locator('.file-row', { hasText: 'big.txt' });
  const p = await center(list);
  await dropFiles([path.join(dir, 'notes.md')], p.x, p.y);
  const dlg = page.locator('dialog[open]');
  await dlg.waitFor({ timeout: 5000 });
  check('conflict question appears', /already exist/i.test(await dlg.innerText()), await dlg.innerText());
  const size = page.viewportSize();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const cut = await dlg.evaluate((d) => { const o = d.getBoundingClientRect(); return [...d.querySelectorAll('footer button')].filter((b) => { const r = b.getBoundingClientRect(); return r.left < o.left || r.right > o.right || r.bottom > o.bottom; }).map((b) => b.textContent); });
    check(`all its buttons are there at ${width} pixels`, cut.length === 0, cut);
  }
  await page.setViewportSize(size);
  await page.getByRole('button', { name: 'Keep both' }).click();
  await page.waitForSelector('.upload-panel li.done', { timeout: 15000 });
  await sleep(500);
  const names = (await children(me.rootId)).map((c) => c.name);
  check('keep both: "notes (2).md" next to the old one', names.includes('notes.md') && names.includes('notes (2).md'), names);
}

console.log('== move by dragging rows, with Undo');
{
  await page.goto(`${BASE}/files`); await page.waitForSelector('.file-row');
  const src = await center(page.locator('.file-row', { hasText: 'big.txt' }));
  const dst = await center(page.locator('.file-row', { hasText: 'Work' }));
  await page.mouse.move(src.x, src.y); await page.mouse.down();
  await page.mouse.move(src.x + 10, src.y - 10, { steps: 3 }); await page.mouse.move(dst.x, dst.y, { steps: 10 }); await page.mouse.up();
  await page.waitForFunction(() => [...document.querySelectorAll('.toasts .toast')].some((x) => /Moved/.test(x.textContent)), null, { timeout: 5000 });
  check('move message names the folder', (await toasts()).some((t) => /Work/.test(t) && /Undo/.test(t)), await toasts());
  check('moved', (await children(work.id)).some((c) => c.name === 'big.txt'));
  await page.locator('.toast-action', { hasText: 'Undo' }).click();
  await sleep(800);
  check('Undo puts it back', (await children(me.rootId)).some((c) => c.name === 'big.txt'));
}

console.log('== Move or copy dialog');
{
  await page.goto(`${BASE}/files/${invoices.id}`); await page.waitForSelector('.file-row');
  await page.locator('.file-row', { hasText: 'Invoice 1.txt' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move or copy' }).click();
  await page.waitForSelector('dialog[open] .picker-list');
  const crumbs = await page.locator('dialog[open] nav.breadcrumb').innerText();
  check('path is readable and starts in the item\'s folder', !/object/i.test(crumbs) && /Invoices\s*$/.test(crumbs.trim()), crumbs);
  await page.keyboard.press('Escape');
}

console.log('== sorting and natural order');
{
  const names = await page.locator('.file-row .name').allTextContents();
  check('names in natural order (2 before 10)', names.indexOf('Invoice 2.txt') < names.indexOf('Invoice 10.txt'), names);
  await page.locator('th .th-sort', { hasText: 'Size' }).click();
  await sleep(300);
  const bySize = await page.locator('.file-row .name').allTextContents();
  check('sort by size from the column heading: largest first', bySize[0] === 'Invoice 11.txt', bySize);
  await page.locator('th .th-sort', { hasText: 'Size' }).click();
  await sleep(300);
  const smallFirst = await page.locator('.file-row .name').allTextContents();
  check('a second click turns the order round', smallFirst[0] === 'Invoice 1.txt', smallFirst);
  await page.locator('th .th-sort', { hasText: 'Name' }).click();
}

console.log('== list and grid');
{
  await page.getByRole('button', { name: 'Grid' }).click();
  await page.waitForSelector('.tile');
  await page.reload(); await page.waitForSelector('.tile');
  check('grid is remembered after a reload', (await page.locator('.tile').count()) > 0);
  // A tile's checkbox and ⋯ are there without the pointer on the tile (they used to appear on hover only).
  await page.mouse.move(5, 5);
  await sleep(200);
  const plain = await page.evaluate(() => {
    const seen = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return s.opacity === '1' && s.visibility === 'visible' && s.display !== 'none' && r.width > 0 && r.height > 0; };
    const box = document.querySelector('.tile .tile-pick input[type=checkbox]');
    const r = box?.getBoundingClientRect();
    return {
      controls: [...document.querySelectorAll('.tile .tile-pick, .tile .tile-more')].map(seen),
      onTop: !!box && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === box,
    };
  });
  check('a tile shows its checkbox and ⋯ without hovering', plain.controls.length >= 2 && plain.controls.every(Boolean) && plain.onTop, plain);
  await page.getByRole('button', { name: 'List' }).click();
  await page.waitForSelector('table .file-row');
}

console.log('== Back with a dialog open');
{
  // Into a folder by a click (so Back stays inside the app), a dialog opened there, then Back.
  await page.goto(`${BASE}/files`); await page.waitForSelector('.file-row');
  await page.locator('.file-row', { hasText: 'Invoices' }).locator('.name').click();
  await page.waitForSelector('.file-row:has-text("Invoice 1.txt")');
  await page.locator('.file-row', { hasText: 'Invoice 1.txt' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page.waitForSelector('dialog.modal[open]');
  await page.goBack();
  await page.waitForSelector('.file-row:has-text("Work")', { timeout: 5000 }).catch(() => {});
  check('Back with a dialog open closes it and shows the page before',
    (await page.locator('dialog[open]').count()) === 0 && !new URL(page.url()).pathname.endsWith(`/${invoices.id}`) && (await page.locator('.file-row', { hasText: 'Work' }).count()) === 1,
    { dialogs: await page.locator('dialog[open]').count(), url: page.url() });
}

console.log('== selection bar');
{
  await page.goto(`${BASE}/files`); await page.waitForSelector('.file-row');
  await page.locator('.file-row').first().locator('input[type=checkbox]').check();
  await page.evaluate(() => window.scrollTo(0, 400));
  const hit = await page.evaluate(() => { const b = document.querySelector('.selection-bar').getBoundingClientRect(); return document.elementFromPoint(b.left + 60, b.top + b.height / 2)?.closest('.selection-bar') ? 'bar' : 'hidden'; });
  check('selection bar stays reachable', hit === 'bar', hit);
  check('no "false" in the bar', !/false/.test(await page.locator('.selection-bar').innerText()));
  await page.keyboard.press('Escape');
  check('Escape clears the selection', await page.locator('.selection-bar').isHidden());
  // Shift-click on a checkbox ticks the range, and every box in it shows its tick (the clicked one used to stay empty).
  const boxes = page.locator('.file-row input[type=checkbox]');
  await boxes.nth(0).check();
  await boxes.nth(2).click({ modifiers: ['Shift'] });
  const ticked = await page.evaluate(() => [...document.querySelectorAll('.file-row')].slice(0, 3).map((r) => r.querySelector('input[type=checkbox]').checked && r.classList.contains('selected')));
  const said = await page.locator('.selection-bar').innerText();
  check('Shift-click on a checkbox ticks the range, the clicked box included', ticked.length === 3 && ticked.every(Boolean) && /3 selected/.test(said), { ticked, said });
  // "Select all" pressed by keyboard: the focus stays in the bar (the bar used to be rebuilt under it).
  await page.locator('.selection-bar button', { hasText: 'Select all' }).focus();
  await page.keyboard.press('Enter');
  const kept = await page.evaluate(() => ({ inBar: !!document.activeElement?.closest('.selection-bar'), all: [...document.querySelectorAll('.file-row input[type=checkbox]')].every((b) => b.checked) }));
  check('Select all by keyboard ticks everything and keeps the focus in the bar', kept.inBar && kept.all, kept);
  await page.locator('.file-row').first().focus();
  await page.keyboard.press('Escape');
}

console.log('== editor');
{
  await page.goto(`${BASE}/files`); await page.waitForSelector('.file-row');
  await page.locator('.file-row', { hasText: 'notes.md' }).first().click();
  await page.waitForSelector('.text-editor');
  await page.locator('.text-editor').press('End'); await page.keyboard.type(' edited here');
  await page.getByRole('button', { name: 'Save' }).click(); await sleep(500);
  const visible = await page.evaluate(() => { const t = document.querySelector('dialog[open] .toast'); if (!t) return false; const r = t.getBoundingClientRect(); return !!document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('.toast'); });
  check('the save message is visible over the editor', visible);
  // Someone else saves meanwhile: the next save asks instead of overwriting.
  const note = (await children(me.rootId)).find((c) => c.name === 'notes.md');
  await fetch(`${BASE}/api/nodes/${note.id}/content`, { method: 'PUT', headers: { 'X-Cloudy-Request': '1', 'Content-Type': 'application/octet-stream', cookie: await cookieOf(USER, PW) }, body: 'their text' });
  await page.locator('.text-editor').press('End'); await page.keyboard.type(' and more');
  await page.getByRole('button', { name: 'Save' }).click();
  const asked = await page.locator('dialog.modal[open]').filter({ hasText: 'changed' }).waitFor({ timeout: 5000 }).then(() => true, () => false);
  check('saving over a newer version asks first', asked);
  if (asked) await page.locator('dialog.modal[open]').getByRole('button', { name: 'Cancel' }).click();
  // Back closes the viewer and asks about the unsaved text.
  await page.goBack();
  const discard = await page.locator('dialog.modal[open]').filter({ hasText: 'Discard' }).waitFor({ timeout: 5000 }).then(() => true, () => false);
  check('Back with unsaved text asks before closing the editor', discard);
  if (discard) await page.locator('dialog.modal[open]').getByRole('button', { name: 'Discard' }).click();
  await sleep(300);
  check('after Back the folder is still on screen', (await page.locator('dialog.viewer[open]').count()) === 0 && (await page.locator('.file-row').count()) > 0);
}

console.log('== trash');
{
  const a = await put(me.rootId, 'taken.txt', 'first');
  await api('DELETE', `/api/nodes/${a.id}`);
  await put(me.rootId, 'taken.txt', 'second');
  await page.goto(`${BASE}/trash`); await page.waitForSelector('.file-row');
  await page.locator('.file-row', { hasText: 'taken.txt' }).getByRole('button', { name: 'Restore' }).click();
  await sleep(600);
  check('restore with a taken name comes back as "taken (2).txt"', (await toasts()).some((t) => /taken \(2\)\.txt/.test(t)), await toasts());
}

console.log('== keyboard, Back, shared folders');
{
  await page.goto(`${BASE}/files`); await page.waitForSelector('.file-row');
  // One Tab stop for the whole list: the current row, its checkbox and its ⋯ button (it was three per row).
  const stops = await page.evaluate(() => [...document.querySelectorAll('.file-table tbody *')].filter((el) => el.tabIndex >= 0 && !el.disabled).length);
  check('the list is one Tab stop (a row, its checkbox and ⋯)', stops === 3, stops);
  await page.locator('.file-row').first().focus();
  await page.keyboard.press('ArrowDown');
  const moved = await page.evaluate(() => document.activeElement === document.querySelectorAll('.file-row')[1] && document.activeElement.tabIndex === 0);
  check('arrow keys move the Tab stop along', moved);
  await page.keyboard.press('Shift+F10');
  check('Shift+F10 opens the row\'s actions', await page.locator('.menu').isVisible().catch(() => false));
  await page.keyboard.press('Escape');

  // Back returns to where the folder was scrolled to.
  const many = await mk(me.rootId, 'Many');
  for (let i = 0; i < 60; i++) await mk(many.id, `folder ${String(i).padStart(2, '0')}`);
  await page.goto(`${BASE}/files/${many.id}`); await page.waitForSelector('.file-row');
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await sleep(200);
  const before = await page.evaluate(() => window.scrollY);
  await page.locator('.file-row', { hasText: 'folder 59' }).locator('.name').click();
  await page.waitForURL((u) => !u.pathname.endsWith(`/${many.id}`)); await sleep(400);
  await page.goBack(); await page.waitForSelector('.file-row', { hasText: 'folder 00' }); await sleep(400);
  const after = await page.evaluate(() => window.scrollY);
  check('Back puts the folder back where it was scrolled to', before > 300 && Math.abs(after - before) < 40, { before, after });

  // A folder shared with you: the sidebar marks "Shared with you", the path leads back there.
  const adminRoot = (await admin('GET', '/api/me')).body.rootId;
  const secret = (await admin('POST', `/api/nodes/${adminRoot}/folders`, { name: `Secret ${USER}` })).body;
  const team = (await admin('POST', `/api/nodes/${secret.id}/folders`, { name: `Team ${USER}` })).body;
  await admin('POST', `/api/nodes/${team.id}/files`, { name: `inside ${USER}.txt`, content: 'x' });
  await admin('POST', `/api/nodes/${team.id}/shares`, { type: 'user', shareWith: USER, canEdit: true });
  // Search: what was shared starts at "/", never under the owner's own folders (it showed "/Secret …").
  const found = (await api('GET', `/api/search?q=${encodeURIComponent(USER)}`)).body;
  const sroot = found.find((f) => f.id === team.id);
  const sin = found.find((f) => f.name === `inside ${USER}.txt`);
  check('search: a shared folder is at "/", its owner\'s folders stay out of sight', sroot?.path === '/' && sroot?.parentVisible === false && !found.some((f) => f.id === secret.id), sroot);
  check('search: inside a shared folder the path starts there', sin?.path === `/Team ${USER}` && sin?.parentVisible === true, sin);
  await page.goto(`${BASE}/files/${team.id}`); await page.waitForSelector('.files-view');
  const marked = await page.locator('.sidebar a.active').getAttribute('data-view');
  check('inside a shared folder the sidebar marks "Shared with you"', marked === 'shared-in', marked);
  // Taking the share away while it is open: the page says so instead of going quietly.
  await page.goto(`${BASE}/shared-in`); await page.waitForSelector('.file-row');
  await page.locator('.file-row', { hasText: `Team ${USER}` }).click({ button: 'right' });
  const entries = await page.getByRole('menuitem').allTextContents();
  check('"Show in folder" is not offered for an item shared on its own', entries.length > 0 && !entries.some((x) => /Show in folder/.test(x)), entries);
  await page.keyboard.press('Escape');
  await page.goto(`${BASE}/files/${team.id}`); await page.waitForSelector('.files-view');
  const shares = (await admin('GET', `/api/nodes/${team.id}/shares`)).body;
  check('the owner\'s share list names the person', shares.some((s) => s.shareWithName === 'Web Test'), shares);
  await admin('DELETE', `/api/shares/${shares[0].id}`);
  await page.waitForFunction(() => location.pathname !== document.body.dataset.x && !/\/files\/\d+$/.test(location.pathname) || document.querySelector('.toasts .toast'), null, { timeout: 8000 }).catch(() => {});
  await sleep(500);
  check('a folder no longer shared is closed, and the page says so', (await toasts()).some((t) => /no longer available/.test(t)), await toasts());
  await admin('DELETE', `/api/nodes/${secret.id}`);
}

console.log('== favorites of several files at once');
{
  await page.goto(`${BASE}/files/${invoices.id}`); await page.waitForSelector('.file-row');
  const tick = (name) => page.locator('.file-row').filter({ has: page.getByText(name, { exact: true }) }).locator('input[type=checkbox]').check();
  const add = page.locator('.selection-bar').getByRole('button', { name: 'Add to favorites' });
  const remove = page.locator('.selection-bar').getByRole('button', { name: 'Remove from favorites' });
  const starred = async () => (await api('GET', '/api/favorites')).body.filter((f) => /^Invoice [12]\.txt$/.test(f.name)).length;
  await tick('Invoice 1.txt'); await tick('Invoice 2.txt');
  check('files without a star offer only "Add to favorites"', await add.isVisible() && !(await remove.isVisible()));
  await add.click(); await sleep(1000);
  check('both get their star', (await starred()) === 2, await starred());
  await page.goto(`${BASE}/files/${invoices.id}`); await page.waitForSelector('.file-row');
  await tick('Invoice 1.txt'); await tick('Invoice 2.txt');
  check('files with a star offer only "Remove from favorites"', await remove.isVisible() && !(await add.isVisible()));
  await remove.click(); await sleep(1000);
  check('both lose it again', (await starred()) === 0, await starred());
}

console.log('== an upload that ends keeps a selection');
{
  await page.goto(`${BASE}/files/${invoices.id}`); await page.waitForSelector('.file-row');
  await page.locator('.file-row', { hasText: 'Invoice 1.txt' }).locator('input[type=checkbox]').check();
  const side = await page.locator('.sidebar').boundingBox();
  await dropFiles([path.join(dir, 'later.txt')], side.x + side.width / 2, side.y + side.height - 150);
  await page.waitForSelector('.upload-panel li.done', { timeout: 15000 });
  await sleep(1200);
  const kept = await page.locator('.file-row', { hasText: 'Invoice 1.txt' }).locator('input[type=checkbox]').isChecked();
  check('the selection survives the upload', kept && await page.locator('.selection-bar').isVisible());
  await page.keyboard.press('Escape');
  await page.locator('.file-row', { hasText: 'Invoice 10.txt' }).focus();
  await page.keyboard.press('Escape');
  const shown = await page.waitForSelector('.file-row:has-text("later.txt")', { timeout: 6000 }).then(() => true, () => false);
  check('the new file shows once the selection is cleared', shown);
}

console.log('== findings of the 1.19 review');
{
  // Thumbnails load in the grid (only where the server makes them: in the container, not on a dev machine).
  if (me.thumbnails) {
    const pics = await mk(me.rootId, 'Pics');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR42mP4z8AARIQRAwMDABh7Afd6XqzQAAAAAElFTkSuQmCC', 'base64');
    await upload(pics.id, 'tiny.png', png);
    await page.goto(`${BASE}/files/${pics.id}`); await page.waitForSelector('.file-row');
    await page.locator('.seg button', { hasText: '' }).nth(1).click(); // grid
    const loaded = await page.waitForFunction(() => [...document.querySelectorAll('.tile-art img')].some((i) => i.naturalWidth > 0 && !i.classList.contains('pending')), null, { timeout: 8000 }).then(() => true, () => false);
    check('grid tiles show the thumbnail', loaded);
    await page.locator('.seg button').nth(0).click(); // back to the list for the rest
  } else console.log('  (no thumbnails on this server: the grid picture check runs in the container)');

  // A picture the browser cannot decode is not reported as deleted.
  await put(me.rootId, 'broken.png', 'this is not a picture');
  await page.goto(`${BASE}/files`); await page.waitForSelector('.file-row');
  await page.locator('.file-row', { hasText: 'broken.png' }).locator('.name').click();
  const msg = await page.waitForSelector('dialog.viewer .no-preview', { timeout: 8000 }).then((e) => e.innerText(), () => '');
  check('a picture that cannot be shown says so (not "no longer available")', /cannot be shown/.test(msg) && !/no longer available/.test(msg), msg);
  await page.keyboard.press('Escape'); await sleep(300);

  // Selecting text by dragging out of the editor does not close it.
  await page.locator('.file-row', { hasText: 'notes.md' }).first().locator('.name').click();
  const area = await page.waitForSelector('dialog.viewer textarea');
  check('a text file opens at its start', await area.evaluate((a) => a.value.length > 0 && a.selectionStart === 0 && a.scrollTop === 0));
  const box = await area.boundingBox();
  const stageBox = await page.locator('dialog.viewer .viewer-stage').boundingBox();
  // End the drag on the stage itself, beside or below the text area.
  const out = box.x - stageBox.x > 8 ? { x: stageBox.x + 4, y: box.y + 20 } : { x: box.x + 20, y: Math.min(stageBox.y + stageBox.height - 4, box.y + box.height + 6) };
  await page.mouse.move(box.x + 20, box.y + 10); await page.mouse.down();
  await page.mouse.move(out.x, out.y, { steps: 5 }); await page.mouse.up();
  await sleep(300);
  check('dragging a text selection out of the editor keeps it open', (await page.locator('dialog.viewer[open]').count()) === 1);
  // The viewer's bar: Share and Download, and ⋯ with the rest; Rename there closes the viewer and asks for the name.
  const bar = page.locator('dialog.viewer header');
  check('the viewer offers Share, Download and more', (await bar.getByRole('button', { name: 'Share' }).count()) === 1
    && (await bar.getByRole('link', { name: 'Download' }).count()) === 1 && (await bar.getByRole('button', { name: 'More actions' }).count()) === 1);
  await bar.getByRole('button', { name: 'More actions' }).click();
  const menuItems = await page.locator('dialog.viewer .menu [role=menuitem]').allInnerTexts();
  check('...whose menu sits above the viewer and leaves out what the bar has', menuItems.some((x) => /Rename/.test(x)) && !menuItems.some((x) => /^(View|Download|Share)$/.test(x.trim())), menuItems);
  await page.locator('dialog.viewer .menu [role=menuitem]', { hasText: 'Rename' }).click();
  const renameAsked = await page.waitForSelector('dialog.modal[open] input', { timeout: 5000 }).then(() => true, () => false);
  check('Rename from the viewer closes it and asks for the new name', renameAsked && (await page.locator('dialog.viewer[open]').count()) === 0);
  if (renameAsked) await page.keyboard.press('Escape');
  await sleep(300);
  await page.locator('.file-row', { hasText: 'notes.md' }).first().locator('.name').click();
  await page.waitForSelector('dialog.viewer textarea');
  await page.keyboard.press('Escape'); await sleep(300);
  if (await page.locator('dialog.modal[open]').count()) await page.locator('dialog.modal[open]').getByRole('button', { name: 'Discard' }).click();

  // Keyboard: Enter on a column heading keeps the focus there; the Delete key moves the file to the trash at once.
  await page.locator('.th-sort', { hasText: 'Size' }).focus();
  await page.keyboard.press('Enter'); await sleep(600);
  check('sorting by keyboard keeps the focus on the heading', await page.evaluate(() => document.activeElement?.dataset?.key === 'sort-size'));
  await page.locator('.th-sort', { hasText: 'Name' }).focus(); await page.keyboard.press('Enter'); await sleep(600);
  await page.locator('.file-row', { hasText: 'big.txt' }).focus();
  await page.keyboard.press('Delete');
  await sleep(800);
  check('the Delete key moves the file to the trash without a question',
    (await page.locator('dialog.modal[open]').count()) === 0 && !(await children(me.rootId)).some((c) => c.name === 'big.txt')
      && (await toasts()).some((t) => /moved to trash/.test(t)), await toasts());
  await page.keyboard.press('Escape'); // clear a selection the key may have left
  // The file menu's Delete does the same, and its toast offers the trash.
  await put(me.rootId, 'menu-del.txt', 'x');
  await page.reload(); await page.waitForSelector('.file-row:has-text("menu-del.txt")');
  await page.locator('.file-row', { hasText: 'menu-del.txt' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await sleep(800);
  check('Delete in the file menu moves it to the trash without a question',
    (await page.locator('dialog.modal[open]').count()) === 0 && !(await children(me.rootId)).some((c) => c.name === 'menu-del.txt')
      && (await page.locator('.toasts .toast', { hasText: 'menu-del.txt' }).getByRole('button', { name: 'Show' }).count()) === 1, await toasts());

  // A big folder: every row can be scrolled to, also after an action far down, which keeps the place.
  const big = await mk(me.rootId, 'Big');
  for (let i = 0; i < 650; i++) await put(big.id, `file ${String(i).padStart(4, '0')}.txt`, 'x');
  await page.goto(`${BASE}/files/${big.id}`); await page.waitForSelector('.file-row');
  await page.mouse.move(700, 500);
  const scrollAll = async () => { for (let i = 0; i < 60 && (await page.locator('.file-row').count()) < 650; i++) { await page.mouse.wheel(0, 5000); await sleep(120); } };
  await scrollAll();
  check('every row of a big folder can be scrolled to', (await page.locator('.file-row').count()) === 650, await page.locator('.file-row').count());
  const far = page.locator('.file-row', { hasText: 'file 0600.txt' });
  await far.scrollIntoViewIfNeeded();
  const y0 = await page.evaluate(() => window.scrollY);
  await far.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Add to favorites' }).click();
  await sleep(1000);
  const y1 = await page.evaluate(() => window.scrollY);
  check('an action far down a big folder keeps the place', y0 > 20000 && Math.abs(y1 - y0) < 60, { y0, y1 });
  await scrollAll();
  check('and the rest of it can still be scrolled to', (await page.locator('.file-row').count()) === 650, await page.locator('.file-row').count());

  // Tablets in portrait: settings fit beside the sidebar.
  await page.setViewportSize({ width: 800, height: 1000 });
  for (const where of ['/settings']) {
    await page.goto(BASE + where); await sleep(900);
    const w = await page.evaluate(() => document.documentElement.scrollWidth);
    check(`${where} fits an 800 px tablet`, w <= 800, w);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

console.log('== phone');
{
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BASE}/files/${invoices.id}`); await page.waitForSelector('.file-row');
  const meta = await page.locator('.file-row .row-meta').first();
  check('phones show the date under the name (the column is hidden)', await meta.isVisible() && (await meta.innerText()).length > 0, await meta.innerText().catch(() => ''));
  await page.setViewportSize({ width: 1440, height: 900 });
}

console.log('== account menu, administration');
{
  // A regular user: their name and username (which opens Settings), then Log out. Nothing about administration.
  await page.goto(`${BASE}/files`); await page.waitForSelector('.file-row');
  await page.locator('.avatar-btn').click();
  const items = await page.getByRole('menuitem').allTextContents();
  check('a regular user\'s menu: name and username, then Log out only',
    items.length === 2 && /Web Test/.test(items[0]) && items[0].includes(USER) && /Log out/.test(items[1]), items);
  await page.getByRole('menuitem').first().click();
  await page.waitForSelector('.settings-view');
  check('the name in the menu opens Settings', new URL(page.url()).pathname === '/settings');
  check('a regular user\'s sidebar has no Administration entry', (await page.locator('.sidebar a[href="/admin"]').count()) === 0);
  await page.goto(`${BASE}/admin`); await page.waitForSelector('.forbidden');
  check('a regular user typing /admin is told it is for administrators', await page.locator('.forbidden').isVisible() && (await page.locator('.admin-view').count()) === 0);
}

console.log('== profile picture');
{
  const png = path.join(dir, 'me.png');
  writeFileSync(png, solidPng(640, 480, [10, 85, 196])); // wider than tall: the middle square is kept
  await page.goto(`${BASE}/settings`); await page.waitForSelector('.avatar-editor');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Upload picture' }).click();
  await (await chooser).setFiles(png);
  await page.locator('dialog[open]').getByRole('button', { name: 'Save picture' }).click();
  const shown = await page.waitForFunction(() => document.querySelector('.avatar-btn img')?.naturalWidth > 0, null, { timeout: 8000 }).then(() => true, () => false);
  const saved = (await api('GET', '/api/me')).body.avatar;
  check('a new profile picture is saved and shows in the top bar', shown && typeof saved === 'string' && saved.length > 0, saved);
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.locator('dialog[open]').getByRole('button', { name: 'Remove', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.avatar-btn img'), null, { timeout: 8000 }).catch(() => {});
  check('removing it brings the initials back', (await api('GET', '/api/me')).body.avatar === null && (await page.locator('.avatar-btn img').count()) === 0);
}

console.log('== settings: account');
{
  await page.goto(`${BASE}/settings`); await page.waitForSelector('.profile-card');
  const uname = page.locator('.profile-card .locked-input input');
  check('Account shows the username, read-only', (await uname.inputValue()) === USER && await uname.evaluate((e) => e.readOnly));
  const save = page.getByRole('button', { name: 'Save changes' });
  check('...Save changes is off until something changes', await save.isDisabled());
  const nameField = page.locator('.profile-card label.field', { hasText: 'Name' }).first().locator('input');
  const before = await nameField.inputValue();
  await nameField.fill(before + ' X');
  check('...and on after an edit', await save.isEnabled());
  await save.click();
  await page.waitForFunction(() => [...document.querySelectorAll('.toasts .toast')].some((x) => /Profile saved/.test(x.textContent)), null, { timeout: 5000 }).catch(() => {});
  check('...saving stores the name', (await api('GET', '/api/me')).body.displayName === before + ' X');
  await api('PATCH', '/api/me', { displayName: before });
  // (The page is drawn again after saving: wait for it.)
  const del = page.locator('.delete-row').getByRole('button', { name: 'Delete account…' });
  check('Delete account is a plain row with its own button', await del.waitFor({ timeout: 5000 }).then(() => true, () => false));
}

console.log('== invitations');
{
  const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await adminCtx.request.post(`${BASE}/api/login`, { headers: H, data: { user: ADMIN, password: ADMIN_PW } });
  const ap = await adminCtx.newPage();
  ap.on('pageerror', (e) => errors.push(e.message));
  await ap.goto(`${BASE}/files`); await ap.waitForSelector('.files-view');
  await ap.locator('.avatar-btn').click();
  const items = await ap.getByRole('menuitem').allTextContents();
  check('an administrator\'s menu: name and Log out (Administration is in the sidebar)', items.length === 2 && !items.some((x) => /Administration/.test(x)), items);
  await ap.keyboard.press('Escape');
  await ap.locator('.files-nav a.side-admin').click();
  await ap.waitForSelector('.admin-overview');
  check('Administration opens on Overview, with its own sidebar instead of the files one',
    await ap.locator('.admin-nav').isVisible() && !(await ap.locator('.files-nav').isVisible()) && /Overview/.test(await ap.locator('.topbar-title').innerText()));
  await ap.locator('.admin-nav a[href="/admin/users"]').click();
  await ap.waitForSelector('.admin-users');
  const address = `new-${USER}@example.com`;
  await ap.getByRole('button', { name: 'Invite', exact: true }).click();
  await ap.locator('dialog[open] input[type=email]').fill(address);
  // No email set up on the test server (the e2e run sets it later): the dialog makes a link to send by hand.
  await ap.locator('dialog[open] footer button[type=submit]').click();
  const link = await ap.locator('dialog[open] .link-box input').inputValue().catch(() => '');
  check('inviting gives a one-time link to /invite#…', /\/invite#[\w-]+$/.test(link), link);
  await ap.locator('dialog[open]').getByRole('button', { name: 'Done' }).click();
  await ap.locator('.invites li', { hasText: address }).waitFor({ timeout: 5000 }).catch(() => {});
  check('the invitation is listed until it is used', await ap.locator('.invites li', { hasText: address }).isVisible());
  // The person opens the link in their own browser and picks a username and password.
  const guest = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const gp = await guest.newPage();
  gp.on('pageerror', (e) => errors.push(e.message));
  const target = BASE + new URL(link).pathname + new URL(link).hash; // the server may answer with its PUBLIC_URL
  await gp.goto(target); await gp.waitForSelector('.login-card input[autocomplete=username]');
  check('the address bar no longer shows the token', new URL(gp.url()).pathname === '/invite' && !new URL(gp.url()).hash, gp.url());
  const invited = `inv${USER}`.slice(0, 64);
  await gp.locator('input[autocomplete=username]').fill(invited);
  await gp.locator('input[autocomplete=new-password]').nth(0).fill('invited-pass-123');
  await gp.locator('input[autocomplete=new-password]').nth(1).fill('invited-pass-123');
  await gp.getByRole('button', { name: 'Create account' }).click();
  await gp.waitForSelector('.files-view', { timeout: 8000 }).catch(() => {});
  check('accepting creates the account and signs the person in', (await gp.locator('.files-view').count()) === 1);
  check('the invited person is not an administrator (no Administration in the sidebar)', (await gp.locator('.sidebar a[href="/admin"]').count()) === 0);
  const users = (await admin('GET', '/api/admin/users')).body;
  const made = users.find((u) => u.id === invited);
  check('their account has the invited address and no admin rights', made?.email === address && made?.isAdmin === false, made);
  // The link worked once.
  const again = await browser.newContext();
  const p2 = await again.newPage();
  await p2.goto(target); await p2.waitForSelector('.login-card');
  check('an invitation link works only once', (await p2.locator('.card-title').innerText()).includes('can'), await p2.locator('.card-title').innerText());
  await ap.reload(); await ap.waitForSelector('.admin-view');
  check('a used invitation leaves the list', (await ap.locator('.invites li', { hasText: address }).count()) === 0);

  console.log('== administration: confirm with your password');
  // A new password for someone (here the person just invited) is confirmed with the administrator's own password.
  await ap.getByRole('button', { name: `Actions for ${invited}`, exact: true }).click();
  await ap.getByRole('menuitem', { name: 'Edit…' }).click();
  await ap.locator('dialog[open] input[autocomplete=new-password]').fill('changed-pass-456');
  await ap.locator('dialog[open] footer button[type=submit]').click();
  const confirm = ap.locator('dialog[open]').filter({ has: ap.locator('input[autocomplete=current-password]') });
  const asked = await confirm.waitFor({ timeout: 5000 }).then(() => true, () => false);
  check('setting someone\'s password asks for the administrator\'s own password', asked);
  if (asked) {
    await confirm.locator('input[autocomplete=current-password]').fill('not-the-password');
    await confirm.locator('footer button[type=submit]').click();
    await ap.waitForFunction(() => [...document.querySelectorAll('dialog[open] .error')].some((e) => e.textContent.trim()), null, { timeout: 5000 }).catch(() => {});
    const refused = (await confirm.count()) === 1 ? (await confirm.locator('.error').innerText()).trim() : '';
    check('a wrong password is refused, and the question stays open', refused.length > 0, refused);
    await confirm.locator('input[autocomplete=current-password]').fill(ADMIN_PW);
    await confirm.locator('footer button[type=submit]').click();
    await ap.waitForFunction(() => !document.querySelector('dialog[open]'), null, { timeout: 8000 }).catch(() => {});
    const login = await fetch(`${BASE}/api/login`, { method: 'POST', headers: H, body: JSON.stringify({ user: invited, password: 'changed-pass-456' }) });
    check('with the right one the new password is set', login.status === 200 && (await ap.locator('dialog[open]').count()) === 0, login.status);
  }

  console.log('== administration: limits');
  {
    const before = (await admin('GET', '/api/admin/limits')).body;
    await ap.goto(`${BASE}/admin/limits`); await ap.waitForSelector('.admin-view input[name=trashDays]');
    const devices = ap.locator('input[name=deviceDays]');
    const reserve = ap.locator('input[name=diskReserveMb]');
    const there = (await devices.count()) === 1 && (await reserve.count()) === 1;
    check('Limits shows the days for unused devices and the free space to keep', there, before);
    if (there) {
      // A little more of each: lower numbers ask first (fewer days sign devices out).
      const want = { deviceDays: before.deviceDays ? before.deviceDays + 1 : 0, diskReserveMb: before.diskReserveMb + 1 };
      await devices.fill(String(want.deviceDays));
      await reserve.fill(String(want.diskReserveMb));
      await ap.locator('.admin-view form button[type=submit]').click();
      await ap.waitForFunction(() => [...document.querySelectorAll('.toasts .toast')].some((x) => /Limits saved/.test(x.textContent)), null, { timeout: 5000 }).catch(() => {});
      const after = (await admin('GET', '/api/admin/limits')).body;
      check('both are saved', after.deviceDays === want.deviceDays && after.diskReserveMb === want.diskReserveMb, after);
      await admin('PUT', '/api/admin/limits', before); // as it was
    }
  }
  console.log('== administration: email settings are confirmed with your password');
  {
    await ap.goto(`${BASE}/admin/email`); await ap.waitForSelector('.admin-view input[type=email]');
    const form = ap.locator('.admin-view form');
    await form.locator('label.field', { hasText: 'SMTP server' }).locator('input').fill('smtp.invalid');
    await form.locator('input[type=email]').fill('cloudy@example.com');
    await form.locator('button[type=submit]').click();
    const confirm = ap.locator('dialog[open]').filter({ has: ap.locator('input[autocomplete=current-password]') });
    const asked = await confirm.waitFor({ timeout: 5000 }).then(() => true, () => false);
    check('saving the email settings asks for the administrator\'s own password', asked);
    if (asked) {
      await confirm.locator('input[autocomplete=current-password]').fill(ADMIN_PW);
      await confirm.locator('footer button[type=submit]').click();
      await ap.waitForFunction(() => !document.querySelector('dialog[open]'), null, { timeout: 8000 }).catch(() => {});
      const saved = (await admin('GET', '/api/admin/mail')).body;
      check('with it, they are saved', saved?.host === 'smtp.invalid' && saved?.fromEmail === 'cloudy@example.com', saved);
    }
    await admin('PUT', '/api/admin/mail', { host: '', adminPassword: ADMIN_PW }); // email off again, as it was
  }
  console.log('== administration: deleting a user is confirmed with your password');
  {
    const listed = async () => (await admin('GET', '/api/admin/users')).body.some((u) => u.id === invited);
    await ap.goto(`${BASE}/admin/users`); await ap.waitForSelector('.admin-view table');
    await ap.getByRole('button', { name: `Actions for ${invited}`, exact: true }).click();
    await ap.getByRole('menuitem', { name: 'Delete…' }).click();
    const confirm = ap.locator('dialog[open]').filter({ has: ap.locator('input[autocomplete=current-password]') });
    const asked = await confirm.waitFor({ timeout: 5000 }).then(() => true, () => false);
    check('Delete asks for the administrator\'s own password, and says what goes', asked && /ALL their files/.test(await confirm.textContent().catch(() => '')));
    if (asked) {
      await confirm.locator('input[autocomplete=current-password]').fill('not-the-password');
      await confirm.locator('footer button[type=submit]').click();
      await ap.waitForFunction(() => /Wrong password/.test(document.querySelector('dialog[open] .error')?.textContent ?? ''), null, { timeout: 5000 }).catch(() => {});
      check('a wrong password is shown in the dialog and nothing is deleted',
        /Wrong password/.test(await confirm.locator('.error').textContent().catch(() => '')) && await listed());
      await confirm.locator('input[autocomplete=current-password]').fill(ADMIN_PW);
      await confirm.locator('footer button[type=submit]').click();
      await ap.waitForFunction(() => !document.querySelector('dialog[open]'), null, { timeout: 8000 }).catch(() => {});
      await ap.waitForFunction((name) => ![...document.querySelectorAll('.admin-view tbody tr')].some((r) => r.textContent.includes(name)), invited, { timeout: 5000 }).catch(() => {});
      check('with it, the user is deleted and leaves the list', !(await listed())
        && !(await ap.getByRole('button', { name: `Actions for ${invited}`, exact: true }).count()));
    }
  }
  console.log('== administration: every page');
  {
    const pages = ['', 'users', 'groups', 'storage', 'sharing', 'devices', 'security', 'email', 'jobs', 'backup', 'logs', 'updates', 'settings'];
    const failed = [];
    const before = errors.length;
    for (const k of pages) {
      await ap.goto(`${BASE}/admin/${k}`);
      const ok = await ap.waitForSelector(`.admin-${k || 'overview'}`, { timeout: 8000 }).then(() => true, () => false);
      const marked = await ap.locator(`.admin-nav a.active[data-view="admin/${k}"]`).count();
      if (!ok || !marked) failed.push(k || 'overview');
    }
    check('every Administration page opens, marked in its sidebar, without script errors', !failed.length && errors.length === before, { failed, errors: errors.slice(before) });
    await ap.goto(`${BASE}/admin/limits`); await ap.waitForSelector('.admin-settings');
    check('the old /admin/limits address opens Settings', new URL(ap.url()).pathname === '/admin/settings', ap.url());
    await ap.locator('.admin-nav a[data-view=back]').click(); await ap.waitForSelector('.files-view');
    check('"Back to files" shows the files sidebar again', await ap.locator('.files-nav').isVisible() && !(await ap.locator('.admin-nav').isVisible()));
  }

  console.log('== administration: a group gets another name');
  {
    const from = `team-${USER}`.slice(0, 40), to = `${from}.new`;
    await admin('POST', '/api/admin/groups', { id: from });
    await ap.goto(`${BASE}/admin/groups?group=${from}`); await ap.waitForSelector('.admin-groups .a-group-head');
    await ap.getByRole('button', { name: 'Rename…' }).click();
    const box = ap.locator('dialog[open] input');
    check('the dialog starts with the name it has', (await box.inputValue()) === from, await box.inputValue());
    await box.fill(to);
    await ap.locator('dialog[open]').getByRole('button', { name: 'Rename', exact: true }).click();
    const shown = await ap.waitForFunction((n) => document.querySelector('.a-group-head h2')?.textContent === n, to, { timeout: 5000 }).then(() => true, () => false);
    const names = (await admin('GET', '/api/admin/groups')).body.map((g) => g.id);
    check('the group is renamed and stays open', shown && names.includes(to) && !names.includes(from), names);
    await admin('DELETE', `/api/admin/groups/${to}`);
  }

  console.log('== administration: link rules');
  {
    const rules = (await admin('GET', '/api/admin/sharing')).body.policy;
    const root = (await admin('GET', '/api/me')).body.rootId;
    const name = `rules ${USER}.txt`;
    const file = (await admin('POST', `/api/nodes/${root}/files`, { name, content: 'x' })).body;
    const link = (await admin('POST', `/api/nodes/${file.id}/shares`, { type: 'link' })).body;
    const openShare = async () => {
      await ap.goto(`${BASE}/files`); await ap.waitForSelector('.files-view');
      await ap.getByRole('button', { name: `Actions for ${name}`, exact: true }).click();
      await ap.getByRole('menuitem', { name: 'Share' }).click();
      await ap.waitForSelector('dialog[open] .share-dialog .share-tabs');
      await ap.locator('#share-tab-link').click();
    };
    try {
      // Off: "Create link" goes, the existing link stops (404) and works again when links are back on.
      await ap.goto(`${BASE}/admin/sharing`); await ap.waitForSelector('.admin-sharing');
      await ap.getByRole('switch', { name: 'Allow public links' }).click();
      await ap.locator('dialog[open]').getByRole('button', { name: 'Turn off' }).click();
      await ap.waitForFunction(() => !document.querySelector('dialog[open]'), null, { timeout: 5000 }).catch(() => {});
      await ap.waitForTimeout(300);
      const off = (await admin('GET', '/api/admin/sharing')).body.policy.publicLinks === false;
      const stopped = (await fetch(`${BASE}/api/public/${link.token}`)).status;
      check('turning public links off (after asking) stops existing links', off && stopped === 404, { off, stopped });
      await openShare();
      check('the Share dialog then offers no link switch', (await ap.locator('dialog[open]').getByRole('switch', { name: 'Public link', exact: true }).count()) === 0
        && /turned off/.test(await ap.locator('dialog[open] .share-dialog').innerText()));
      await ap.keyboard.press('Escape');
      const made = (await admin('POST', `/api/nodes/${file.id}/shares`, { type: 'link' })).status;
      check('the server refuses new links too', made === 403, made);
      await admin('PUT', '/api/admin/sharing', { ...rules, publicLinks: true });
      check('links work again when turned back on', (await fetch(`${BASE}/api/public/${link.token}`)).status === 200);
      // A password and an expiry date required: the dialog asks for both before making the link.
      await admin('PUT', '/api/admin/sharing', { ...rules, publicLinks: true, requirePassword: true, maxExpiryDays: 30 });
      check('without a password the server refuses a new link', (await admin('POST', `/api/nodes/${file.id}/shares`, { type: 'link' })).status === 400);
      await openShare();
      const old = ap.locator('dialog[open] .link-block').first();
      const oldSwitch = old.getByRole('switch', { name: 'Password', exact: true });
      check('a link from before the rule shows that it has no password, with the field to set one',
        !(await oldSwitch.isChecked()) && await oldSwitch.isDisabled() && await old.getByLabel('Link password').isVisible());
      await ap.locator('dialog[open]').getByRole('button', { name: 'Add another link' }).click(); // the old link is still there
      const ask = ap.locator('dialog[open]').filter({ hasText: 'This server’s rules for links' });
      const asked = await ask.waitFor({ timeout: 5000 }).then(() => true, () => false);
      check('a new link asks for the password and the expiry date', asked && (await ask.locator('input[type=password]').count()) === 1 && (await ask.locator('input[type=date]').count()) === 1);
      if (asked) {
        await ask.locator('input[type=password]').fill('link-pass');
        await ask.locator('footer button[type=submit]').click();
        await ap.waitForFunction(() => document.querySelectorAll('dialog[open] .link-block').length >= 2, null, { timeout: 5000 }).catch(() => {});
        const shares = (await admin('GET', `/api/nodes/${file.id}/shares`)).body.filter((x) => x.type === 'link');
        const fresh = shares.find((x) => x.id !== link.id);
        const days = fresh?.expiresAt ? (new Date(fresh.expiresAt) - Date.now()) / 86400000 : 0;
        check('the link is made with a password and expires within 30 days', !!fresh?.hasPassword && days > 29 && days <= 31, fresh);
      }
      await ap.keyboard.press('Escape');
    } finally {
      await admin('PUT', '/api/admin/sharing', rules); // as it was
      await admin('DELETE', `/api/nodes/${file.id}`);
    }
  }

  await Promise.all([guest.close(), again.close(), adminCtx.close()]);
  await admin('DELETE', `/api/admin/users/${invited}`, { adminPassword: ADMIN_PW }); // if the dialog did not
}

console.log('== many small files: batches, folders, a refused file');
{
  // A folder of 300 small files over a few levels, plus an empty folder. In the destination the dropped folder already
  // exists (merged on "Replace") and holds a FOLDER named like one of the files: only that file is refused.
  const bulk = path.join(dir, 'Bulk');
  const want = new Map(); // relative path -> content
  for (let i = 0; i < 300; i++) {
    const rel = i % 5 === 0 ? ['a', 'b'] : i % 3 === 0 ? ['a'] : i % 7 === 0 ? ['c'] : [];
    mkdirSync(path.join(bulk, ...rel), { recursive: true });
    const content = `file ${i} `.repeat(1 + (i % 40));
    writeFileSync(path.join(bulk, ...rel, `f${i}.txt`), content);
    want.set([...rel, `f${i}.txt`].join('/'), content);
  }
  writeFileSync(path.join(bulk, 'clash.txt'), 'refused');
  mkdirSync(path.join(bulk, 'empty'));
  const dest = await mk(me.rootId, 'BulkDest');
  const there = await mk(dest.id, 'Bulk');
  await mk(there.id, 'clash.txt');

  const seen = { batch: 0, single: 0 };
  const count = (r) => {
    const u = new URL(r.url());
    if (r.method() === 'POST' && u.pathname === '/api/uploads/batch') seen.batch++;
    if (r.method() === 'POST' && u.pathname === '/api/uploads') seen.single++;
  };
  page.on('request', count);
  await page.goto(`${BASE}/files/${dest.id}`); await page.waitForSelector('.files-view');
  const side = await page.locator('.sidebar').boundingBox();
  await dropFiles([bulk], side.x + side.width / 2, side.y + side.height - 150);
  const dlg = page.locator('dialog[open]');
  await dlg.waitFor({ timeout: 5000 });
  await page.getByRole('button', { name: 'Replace' }).click();
  const summary = page.locator('.upload-panel li.up-summary');
  await summary.waitFor({ timeout: 10000 });
  const rows = await page.locator('.upload-panel li').count();
  check('a big drop shows one summary line, not a row per file', rows < 10, rows);
  await page.waitForFunction(() => /uploaded/.test(document.querySelector('.upload-panel li.up-summary')?.textContent ?? ''), null, { timeout: 60000 });
  const text = await page.locator('.upload-panel').innerText();
  check('the summary counts the uploaded files', /300 of 301 files uploaded/.test(text) && /1 failed/.test(text), text);
  check('the refused file is listed with its reason', /clash\.txt/.test(text) && /folder with that name exists/i.test(text), text);
  check('small files went up in batches (few requests, none on their own)', seen.batch >= 1 && seen.batch <= 3 && seen.single === 0, seen);
  // Every file on the server, with its bytes.
  const stored = new Map();
  const walk = async (id, rel) => {
    for (const c of await children(id)) {
      if (c.isDir) await walk(c.id, [...rel, c.name]);
      else stored.set([...rel, c.name].join('/'), c);
    }
  };
  await walk(there.id, []);
  const wrong = [...want].filter(([rel, content]) => stored.get(rel)?.size !== Buffer.byteLength(content));
  check('all 300 files are stored with their sizes', wrong.length === 0 && stored.size === 300, { wrong: wrong.slice(0, 5), stored: stored.size });
  const cookie = await cookieOf(USER, PW);
  let same = 0;
  for (const rel of ['f1.txt', 'a/b/f5.txt', 'a/f3.txt', 'c/f7.txt', 'f299.txt']) {
    const body = await (await fetch(`${BASE}/api/nodes/${stored.get(rel)?.id}/download`, { headers: { cookie } })).text();
    if (body === want.get(rel)) same++;
  }
  check('their content arrived unchanged', same === 5, same);
  // (A folder that was picked instead of dropped does not name its empty folders.)
  if (cdp) check('the empty folder is created too', (await children(there.id)).some((c) => c.isDir && c.name === 'empty'));
  page.off('request', count);
}
{
  // An older server without the batch route (404): every file goes up on its own, and nothing is lost.
  const old = path.join(dir, 'Older');
  mkdirSync(path.join(old, 'inner'), { recursive: true });
  for (let i = 0; i < 12; i++) writeFileSync(path.join(old, i % 2 ? 'inner' : '', `o${i}.txt`), `older ${i}`);
  const dest = await mk(me.rootId, 'OlderDest');
  const seen = { batch: 0, single: 0 };
  const count = (r) => {
    const u = new URL(r.url());
    if (r.method() === 'POST' && u.pathname === '/api/uploads/batch') seen.batch++;
    if (r.method() === 'POST' && u.pathname === '/api/uploads') seen.single++;
  };
  page.on('request', count);
  await page.route('**/api/uploads/batch', (r) => r.fulfill({ status: 404, json: { error: 'Not found' } }));
  await page.goto(`${BASE}/files/${dest.id}`); await page.waitForSelector('.files-view');
  const side = await page.locator('.sidebar').boundingBox();
  await dropFiles([old], side.x + side.width / 2, side.y + side.height - 150);
  await page.waitForFunction(() => document.querySelector('.upload-panel .up-count')?.textContent === 'Done', null, { timeout: 30000 });
  const top = (await children(dest.id)).find((c) => c.name === 'Older');
  const names = top ? [...(await children(top.id)).map((c) => c.name), ...(await children((await children(top.id)).find((c) => c.name === 'inner').id)).map((c) => c.name)] : [];
  check('without the batch route every file still arrives', names.filter((n) => /^o\d+\.txt$/.test(n)).length === 12, names);
  check('after a 404 the files went on their own (one batch tried)', seen.batch === 1 && seen.single === 12, seen);
  check('a small drop keeps a row per file', (await page.locator('.upload-panel li.done:not(.up-dest)').count()) === 12);
  await page.unroute('**/api/uploads/batch');
  page.off('request', count);
}
const dropFolder = async (name, n, prefix) => {
  const folder = path.join(dir, name);
  mkdirSync(folder);
  for (let i = 0; i < n; i++) writeFileSync(path.join(folder, `${prefix}${i}.txt`), `${prefix} ${i} ok`);
  const dest = await mk(me.rootId, `${name}Dest`);
  await page.goto(`${BASE}/files/${dest.id}`); await page.waitForSelector('.files-view');
  return { folder, dest };
};
const dropAndWait = async (folder) => {
  const side = await page.locator('.sidebar').boundingBox();
  await dropFiles([folder], side.x + side.width / 2, side.y + side.height - 150);
  await page.waitForFunction(() => document.querySelector('.upload-panel .up-count')?.textContent === 'Done', null, { timeout: 60000 });
};
const arrived = async (dest, name) => {
  const top = (await children(dest.id)).find((c) => c.name === name);
  return top ? await children(top.id) : [];
};
{
  // The server busy once (503): the same batch goes again and is stored, no file sent on its own.
  const { folder, dest } = await dropFolder('Busy', 8, 'b');
  let refused = 0;
  let singles = 0;
  const single = (r) => { if (r.url().endsWith('/api/uploads') && r.method() === 'POST') singles++; };
  page.on('request', single);
  await page.route('**/api/uploads/batch', (r) => (refused++ ? r.continue() : r.fulfill({ status: 503, json: { error: 'The server is busy' } })));
  await dropAndWait(folder);
  const got = (await arrived(dest, 'Busy')).filter((c) => c.size === 6).length;
  check('a batch the busy server refused once is sent again as a batch', got === 8 && refused === 2 && singles === 0, { got, refused, singles });
  check('no failures shown after that retry', (await page.locator('.upload-panel li.failed').count()) === 0);
  await page.unroute('**/api/uploads/batch');
  page.off('request', single);
}
{
  // Still refused after three tries: its files go one by one, and all arrive.
  const { folder, dest } = await dropFolder('Down', 6, 'd');
  let refused = 0;
  await page.route('**/api/uploads/batch', (r) => { refused++; return r.fulfill({ status: 503, json: { error: 'The server is busy' } }); });
  await dropAndWait(folder);
  const got = (await arrived(dest, 'Down')).filter((c) => c.size === 6).length;
  check('a batch refused three times is sent file by file', got === 6 && refused === 3, { got, refused });
  await page.unroute('**/api/uploads/batch');
}
{
  // The answer lost after the server stored the batch: asked again with the same batch id, the server answers with what
  // it stored. No file twice ("name (2)"), and no new versions.
  const { folder, dest } = await dropFolder('Lost', 5, 'l');
  let tries = 0;
  await page.route('**/api/uploads/batch', async (r) => {
    if (tries++) return r.continue();
    await r.fetch(); // the server stores it…
    await r.abort('connectionreset'); // …and the answer never arrives
  });
  await dropAndWait(folder);
  const list = await arrived(dest, 'Lost');
  const versions = await Promise.all(list.map(async (c) => (await api('GET', `/api/nodes/${c.id}/versions`)).body.length));
  check('a lost batch answer makes no copies and no versions', tries === 2 && list.length === 5 && versions.every((v) => v === 0)
    && (await page.locator('.upload-panel li.failed').count()) === 0, { tries, names: list.map((c) => c.name), versions });
  await page.unroute('**/api/uploads/batch');
}
{
  // Cancel all during a big drop: the panel says so, nothing keeps going, and the page is not stuck.
  const many = path.join(dir, 'Cancelled');
  mkdirSync(many);
  for (let i = 0; i < 400; i++) writeFileSync(path.join(many, `c${i}.txt`), 'x'.repeat(100));
  const dest = await mk(me.rootId, 'CancelDest');
  await page.goto(`${BASE}/files/${dest.id}`); await page.waitForSelector('.files-view');
  // Batches answer slowly here, so there is time to cancel.
  await page.route('**/api/uploads/batch', async (r) => { await sleep(1500); await r.continue().catch(() => {}); });
  const side = await page.locator('.sidebar').boundingBox();
  await dropFiles([many], side.x + side.width / 2, side.y + side.height - 150);
  await page.locator('.upload-panel li.up-summary').waitFor({ timeout: 10000 });
  await page.getByRole('button', { name: 'Cancel all' }).click();
  await page.waitForFunction(() => document.querySelector('.upload-panel .up-count')?.textContent === 'Done', null, { timeout: 20000 });
  const text = await page.locator('.upload-panel').innerText().catch(() => '');
  await sleep(2000); // a request the route was still holding would land now
  const folder = (await children(dest.id)).find((c) => c.name === 'Cancelled');
  const landed = folder ? (await children(folder.id)).length : 0;
  check('cancel all stops a big drop (nothing sent, nothing failed)', landed === 0 && /0 of 400 files uploaded/.test(text) && !/failed/.test(text), { landed, text });
  await page.unroute('**/api/uploads/batch');
  await page.goto(`${BASE}/files`); await page.waitForSelector('.file-row');
}

console.log('== pause and resume uploads');
{
  // A 20 MB file goes up in chunks; every chunk is held back 1.5 s here, so there is time to pause it.
  const big = path.join(dir, 'Big pause.bin');
  writeFileSync(big, Buffer.alloc(20 * 1024 * 1024, 7));
  const dest = await mk(me.rootId, 'PauseDest');
  await page.route(/\/api\/uploads\/[^/]+$/, async (r) => {
    if (r.request().method() === 'PUT') await sleep(1500);
    await r.continue().catch(() => {});
  });
  await page.goto(`${BASE}/files/${dest.id}`); await page.waitForSelector('.files-view');
  const side = await page.locator('.sidebar').boundingBox();
  await dropFiles([big], side.x + side.width / 2, side.y + side.height - 150);
  await page.waitForSelector('.upload-panel .up-pause-all:not([hidden])');
  check('a big file can be paused on its own', (await page.locator('.upload-panel li .up-pause').count()) === 1);
  await page.locator('.upload-panel .up-pause-all').click();
  check('Pause all marks the upload paused', /Paused/.test(await page.locator('.upload-panel .up-count').innerText())
    && (await page.locator('.upload-panel li.paused').count()) === 1);
  check('...and the ring says so', await page.waitForSelector('.transfers-btn.paused', { timeout: 2000 }).then(() => true, () => false));
  await sleep(2500);
  check('a paused upload does not finish', !(await children(dest.id)).some((c) => c.name === 'Big pause.bin'));
  await page.locator('.upload-panel .up-pause-all').click();
  await page.unroute(/\/api\/uploads\/[^/]+$/);
  await page.waitForFunction(() => document.querySelector('.upload-panel .up-count')?.textContent === 'Done', null, { timeout: 60000 });
  const stored = (await children(dest.id)).find((c) => c.name === 'Big pause.bin');
  check('after Resume all the whole file arrives', stored?.size === 20 * 1024 * 1024, stored);
}

console.log('== a failed upload can be tried again');
{
  // The server refuses the first try (as when it is full); Retry sends the same file to the same folder.
  const file = path.join(dir, 'Retry me.bin');
  writeFileSync(file, Buffer.alloc(12 * 1024 * 1024, 3));
  const dest = await mk(me.rootId, 'RetryDest');
  let refused = 0;
  await page.route(/\/api\/uploads$/, async (r) => {
    if (r.request().method() === 'POST' && !refused && /Retry me/.test(r.request().postData() || '')) {
      refused++;
      return r.fulfill({ status: 507, contentType: 'application/json', body: JSON.stringify({ error: 'Not enough space on the server' }) });
    }
    await r.continue().catch(() => {});
  });
  await page.goto(`${BASE}/files/${dest.id}`); await page.waitForSelector('.files-view');
  const side = await page.locator('.sidebar').boundingBox();
  await dropFiles([file], side.x + side.width / 2, side.y + side.height - 150);
  const row = page.locator('.upload-panel li.up-row.failed', { hasText: 'Retry me.bin' });
  await row.waitFor({ timeout: 15000 });
  check('a refused upload says why and offers Retry', /Not enough space on the server/.test(await row.innerText())
    && await row.getByRole('button', { name: 'Retry' }).isVisible());
  await row.getByRole('button', { name: 'Retry' }).click();
  await page.waitForSelector('.upload-panel li.up-row.done:has-text("Retry me.bin")', { timeout: 30000 });
  await page.unroute(/\/api\/uploads$/);
  const stored = (await children(dest.id)).filter((c) => c.name.startsWith('Retry me'));
  check('...Retry stores it once, in the same folder', stored.length === 1 && stored[0].size === 12 * 1024 * 1024, stored);
}

console.log('== photos and the New button');
{
  // A picture with the date it was taken in its EXIF block (2024-05-06), the rest of the bytes do not matter here.
  const tiff = Buffer.concat([Buffer.from('MM\0\x2a\0\0\0\x08\0\x01\x87\x69\0\x04\0\0\0\x01\0\0\0\x1a\0\0\0\0', 'latin1'),
    Buffer.from('\0\x01\x90\x03\0\x02\0\0\0\x14\0\0\0\x2c\0\0\0\0', 'latin1'), Buffer.from('2024:05:06 12:00:00\0', 'latin1')]);
  const app1 = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, (app1.length + 2) >> 8, (app1.length + 2) & 0xff]), app1, Buffer.from([0xff, 0xd9])]);
  await upload(me.rootId, 'May trip.jpg', jpg);
  await page.goto(`${BASE}/photos`); await page.waitForSelector('.photos-view');
  check('Photos lists pictures by day', (await page.locator('.photo').count()) >= 1 && (await page.locator('.photo-day-head').count()) >= 1);
  const may = page.locator('.photo-day', { hasText: '2024' });
  check('a picture is filed under the day it was taken (EXIF)', (await may.count()) === 1 && /May 6, 2024/.test(await may.locator('h2').innerText()), await may.locator('h2').allInnerTexts());
  check('the timeline has that year', (await page.locator('.photo-rail button.year', { hasText: '2024' }).count()) === 1);
  const box = await may.locator('.photo-check').first().evaluate((b) => getComputedStyle(b).backgroundColor);
  check('the box on a photo is solid, so the photo does not shine through', /^rgb\(/.test(box) || /[,/] ?1\)$/.test(box), box);
  await may.locator('.photo-day-head input').check();
  check('a day\'s checkbox selects its pictures', /1 selected/.test(await page.locator('.photos-view .selection-bar').innerText()));
  await page.locator('.photos-view .selection-bar button[aria-label="Clear selection"]').click();
  const openedSent = page.waitForRequest((r) => r.method() === 'POST' && /\/api\/nodes\/\d+\/opened$/.test(r.url()), { timeout: 5000 }).then(() => true, () => false);
  await may.locator('.photo-open').click();
  check('a picture opens in the viewer', await page.waitForSelector('dialog.viewer[open]', { timeout: 5000 }).then(() => true, () => false));
  check('...and the viewer reports it as opened', await openedSent);
  await page.keyboard.press('Escape'); await sleep(300);
  await page.goto(`${BASE}/recent`); await page.waitForSelector('.files-view .file-row');
  check('the file just opened is at the top of Recent', /May trip\.jpg/.test(await page.locator('.files-view .file-row').first().innerText()));
  // 2.12: a file opened on another device moves to the top of this Recent at once (live update, no reload).
  const second = (await api('GET', '/api/recent')).body[1];
  await api('POST', `/api/nodes/${second.id}/opened`);
  check('a file opened elsewhere moves to the top of an open Recent', await page.waitForFunction((name) => document.querySelector('.files-view .file-row')?.innerText.includes(name), second.name, { timeout: 5000 }).then(() => true, () => false), second.name);
  // 2.13: Remove from Recent and Clear Recent take files out of Recent only; Delete stays the one that trashes.
  await page.locator('.files-view .file-row', { hasText: second.name }).click({ button: 'right' });
  const recentMenu = await page.getByRole('menuitem').allTextContents();
  check('a Recent file\'s menu has Remove from Recent next to Delete', recentMenu.some((x) => x.includes('Remove from Recent')) && recentMenu.some((x) => x.includes('Delete')), recentMenu);
  await page.getByRole('menuitem', { name: 'Remove from Recent' }).click();
  check('Remove from Recent takes it out of the list', await page.waitForFunction((name) => ![...document.querySelectorAll('.files-view .file-row')].some((r) => r.innerText.includes(name)), second.name, { timeout: 5000 }).then(() => true, () => false));
  check('...and the file is still there, not in the trash', (await api('GET', `/api/nodes/${second.id}`)).status === 200
    && !(await api('GET', '/api/trash')).body.some((x) => x.id === second.id));
  await page.goto(`${BASE}/files/${me.rootId}`); await page.waitForSelector('.file-row');
  await page.locator('.file-row', { hasText: 'May trip.jpg' }).click({ button: 'right' });
  check('other lists have no Remove from Recent', !(await page.getByRole('menuitem').allTextContents()).some((x) => x.includes('Remove from Recent')));
  await page.keyboard.press('Escape');
  await page.goto(`${BASE}/recent`); await page.waitForSelector('.files-view .file-row');
  await page.locator('.files-view .toolbar button', { hasText: 'Clear Recent' }).click();
  await page.locator('dialog[open] button', { hasText: 'Clear Recent' }).click();
  check('Clear Recent empties the page', await page.waitForFunction(() => document.querySelectorAll('.files-view .file-row').length === 0, null, { timeout: 5000 }).then(() => true, () => false));
  check('...and every file is still there', (await api('GET', `/api/nodes/${second.id}`)).status === 200 && (await api('GET', '/api/recent')).body.length === 0);
  await page.goto(`${BASE}/photos`); await page.waitForSelector('.photos-view');
  await page.locator('.seg.text button', { hasText: 'Videos' }).click();
  await page.waitForFunction(() => document.querySelector('.seg.text button[aria-pressed="true"]')?.textContent === 'Videos');
  check('Videos shows no pictures', (await page.locator('.photo-day', { hasText: '2024' }).count()) === 0);
  await page.locator('.seg.text button', { hasText: 'All' }).click(); await sleep(500);

  // The sidebar's New: on a page that is not a folder it adds to My files.
  await page.locator('.side-new').click();
  const labels = await page.locator('.menu [role=menuitem]').allInnerTexts();
  check('New offers upload and create', ['Upload files', 'Upload folder', 'New folder', 'New text file'].every((l) => labels.some((x) => x.includes(l))), labels);
  await page.locator('.menu [role=menuitem]', { hasText: 'New folder' }).click();
  await page.locator('dialog[open] input').fill('From New');
  await page.locator('dialog[open] button', { hasText: 'Create' }).click(); await sleep(500);
  check('...a folder made there lands in My files', (await children(me.rootId)).some((c) => c.name === 'From New' && c.isDir));
}

console.log('== shared links');
{
  // Shared › Links lists public links with what they allow, a password and the end date; By you keeps people only.
  const kids = await children(me.rootId);
  const file = kids.find((c) => !c.isDir);
  const folder = kids.find((c) => c.isDir);
  const l1 = (await api('POST', `/api/nodes/${file.id}/shares`, { type: 'link', password: 'abcd', expiresAt: '2099-01-02' })).body;
  const l2 = (await api('POST', `/api/nodes/${folder.id}/shares`, { type: 'link', canEdit: true })).body;
  await page.goto(`${BASE}/shared-links`); await page.waitForSelector('.links-view');
  const rows = page.locator('.links-table tbody tr');
  check('Links lists every link', (await rows.count()) === 2, await rows.allInnerTexts());
  const fileRow = rows.filter({ hasText: file.name });
  check('...with its password and end date', /Password/.test(await fileRow.innerText()) && /2099/.test(await fileRow.innerText()), await fileRow.innerText());
  check('...and an upload link says so', /View and upload/.test(await rows.filter({ hasText: folder.name }).innerText()));
  check('the Shared tab stays marked', (await page.locator('.sidebar a[aria-current=page]', { hasText: 'Shared' }).count()) === 1);
  await page.locator('.links-view .filter input').fill(folder.name);
  check('the filter narrows the list', (await rows.filter({ visible: true }).count()) === 1);
  await page.locator('.links-view .filter input').fill('');
  await fileRow.locator('.col-actions button').click();
  await page.locator('.menu [role=menuitem]', { hasText: 'Delete link' }).click();
  await page.locator('dialog[open] button', { hasText: 'Delete link' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.links-table tbody tr').length === 1);
  check('Delete link removes it', !(await api('GET', '/api/shares/outgoing')).body.some((s) => s.id === l1.id));
  await page.goto(`${BASE}/shared-out`); await page.waitForSelector('.files-view');
  check('By you leaves links out', (await page.locator('.files-view .targets').allInnerTexts()).every((x) => !/link/i.test(x)));
  await api('DELETE', `/api/shares/${l2.id}`);
}

console.log('== share dialog');
{
  // One dialog, two tabs: People (add, change, remove) and Link (on/off, password, expiry); the footer sums up the link.
  const folder = (await api('POST', `/api/nodes/${me.rootId}/folders`, { name: `Share dialog ${USER}` })).body;
  const shares = async () => (await api('GET', `/api/nodes/${folder.id}/shares`)).body;
  const d = page.locator('dialog[open]');
  await page.goto(`${BASE}/files`); await page.waitForSelector('.files-view');
  await page.getByRole('button', { name: `Actions for ${folder.name}`, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Share' }).click();
  await page.waitForSelector('dialog[open] .share-tabs');
  check('Share opens on People, with you as the owner', (await page.locator('#share-tab-people').getAttribute('aria-selected')) === 'true'
    && /\(you\)/.test(await d.locator('.share-people li').first().innerText()) && /No public link/.test(await d.locator('.share-foot').innerText()));
  await d.getByLabel('Add people or groups').fill(ADMIN);
  await d.getByLabel('Permission for people you add').selectOption('edit');
  await d.getByRole('button', { name: 'Share', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('dialog[open] .share-people li').length === 2, null, { timeout: 5000 }).catch(() => {});
  let user = (await shares()).find((x) => x.type === 'user');
  check('adding a person shares it with them, as chosen', user?.shareWith === ADMIN && user.canEdit === true, user);
  await d.locator('.share-people li').nth(1).locator('select').selectOption('view');
  await sleep(400);
  check('their access can be changed', (await shares()).find((x) => x.type === 'user')?.canEdit === false);
  await d.locator('.share-people li').nth(1).locator('select').selectOption('remove');
  await page.waitForFunction(() => document.querySelectorAll('dialog[open] .share-people li').length === 1, null, { timeout: 5000 }).catch(() => {});
  check('...and removed', !(await shares()).some((x) => x.type === 'user'));
  await d.locator('.share-summary').click();
  check('the footer summary opens the Link tab', (await page.locator('#share-tab-link').getAttribute('aria-selected')) === 'true');
  await d.getByRole('switch', { name: 'Public link', exact: true }).click();
  await page.waitForSelector('dialog[open] .link-url code');
  let link = (await shares()).find((x) => x.type === 'link');
  check('the switch makes a link and shows its address', !!link && (await d.locator('.link-url code').innerText()).endsWith(link.url));
  await d.getByRole('switch', { name: 'Password', exact: true }).click();
  await d.getByLabel('Link password').fill('pass1234');
  await d.locator('.link-field').getByRole('button', { name: 'Save' }).click();
  await d.getByLabel('Password set').waitFor({ timeout: 5000 }).catch(() => {});
  await d.getByRole('switch', { name: 'Expires', exact: true }).click();
  await sleep(500);
  link = (await shares()).find((x) => x.type === 'link');
  const days = link?.expiresAt ? (new Date(link.expiresAt) - Date.now()) / 86400000 : 0;
  check('a password and an expiry (a week) are saved', !!link?.hasPassword && days > 6 && days < 8.1, link);
  await page.locator('#share-tab-people').click();
  const sum = await d.locator('.share-summary').innerText();
  check('the summary says so', /Link on/.test(sum) && /password/.test(sum) && /expires/.test(sum), sum);
  await page.locator('#share-tab-link').click();
  await d.getByRole('button', { name: 'Delete link' }).click();
  await page.locator('dialog[open]', { hasText: 'can no longer open it' }).getByRole('button', { name: 'Delete', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('dialog[open] .link-url'), null, { timeout: 5000 }).catch(() => {});
  check('Delete link turns it off', !(await shares()).some((x) => x.type === 'link'));
  await d.getByRole('button', { name: 'Done' }).click();
  check('Done closes the dialog', (await page.locator('dialog[open]').count()) === 0);
  await api('DELETE', `/api/nodes/${folder.id}`);
}

console.log('== public link pages');
{
  // The page a visitor sees: name, what it is, who shared it, the preview, Download; a password page; an expired page.
  const file = (await api('POST', `/api/nodes/${me.rootId}/files`, { name: `public ${USER}.txt`, content: 'hello from the link' })).body;
  const open = (await api('POST', `/api/nodes/${file.id}/shares`, { type: 'link' })).body;
  const locked = (await api('POST', `/api/nodes/${file.id}/shares`, { type: 'link', password: 'pass1234' })).body;
  const old = (await api('POST', `/api/nodes/${file.id}/shares`, { type: 'link' })).body;
  await api('PATCH', `/api/shares/${old.id}`, { expiresAt: '2000-01-02T12:00:00Z' });
  const visitor = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const vp = await visitor.newPage();
  vp.on('pageerror', (e) => errors.push(e.message));
  await vp.goto(BASE + open.url); await vp.waitForSelector('.public-head');
  const head = await vp.locator('.public-head').innerText();
  check('a file link shows its name, type and who shared it', head.includes(file.name) && /Text file/.test(head) && /shared by/.test(head), head);
  await vp.waitForFunction(() => /hello from the link/.test(document.querySelector('.public-text')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
  check('...the text itself, and Download', /hello from the link/.test(await vp.locator('.public-text').innerText()) && (await vp.getByRole('link', { name: 'Download' }).count()) === 1);
  await vp.goto(BASE + locked.url); await vp.waitForSelector('#link-password');
  check('a password link asks first, without the name', /needs a password/.test(await vp.locator('.public-state').innerText()) && !(await vp.locator('main').innerText()).includes(file.name));
  await vp.locator('#link-password').fill('wrong-one'); await vp.getByRole('button', { name: 'Open' }).click();
  await vp.locator('.field-error:not([hidden])').waitFor({ timeout: 5000 }).catch(() => {});
  check('a wrong password says so under the field', /Wrong password/.test(await vp.locator('.field-error').innerText()));
  await vp.locator('#link-password').fill('pass1234'); await vp.getByRole('button', { name: 'Open' }).click();
  check('the right one opens the file', await vp.waitForSelector('.public-head', { timeout: 5000 }).then(() => true, () => false));
  await vp.goto(BASE + old.url); await vp.waitForSelector('.public-state');
  const gone = await vp.locator('.public-state').innerText();
  check('an expired link says when it stopped', /has expired/.test(gone) && /2000/.test(gone), gone);
  await vp.goto(`${BASE}/s/not-a-real-link`); await vp.waitForSelector('.public-state');
  check('a wrong address says the link does not work', /doesn’t work any more/.test(await vp.locator('.public-state').innerText()));
  await visitor.close();
  await api('DELETE', `/api/nodes/${file.id}`);
}

console.log('== search filters, deleted files');
{
  // Search narrows its name matches by type in the page and marks the matched text; Location says where each is.
  const f = await mk(me.rootId, 'Zebra folder');
  await put(f.id, 'zebra notes.txt', 'z');
  await page.goto(`${BASE}/search?q=zebra`); await page.waitForSelector('.search-view .file-row');
  check('search finds the folder and the file', (await page.locator('.search-view .file-row').count()) === 2);
  check('...marks the matched text', (await page.locator('.search-view .file-row mark').first().innerText()).toLowerCase() === 'zebra');
  check('...and says where a file is', /My files \/ Zebra folder/.test(await page.locator('.search-view .file-row', { hasText: 'zebra notes' }).innerText()));
  await page.locator('.chip-btn', { hasText: 'Folders' }).click();
  check('the Folders chip leaves only folders', (await page.locator('.search-view .file-row').count()) === 1 && /1 result/.test(await page.locator('.search-view .count').innerText()));
  await page.locator('.chip-btn', { hasText: 'Images' }).click();
  check('...a type with no match says nothing matches, keeps the chips and offers Clear filters',
    /No results for “zebra”/.test(await page.locator('.search-empty').innerText()) && await page.locator('.search-filters').isVisible()
    && await page.getByRole('button', { name: 'Clear filters' }).isVisible());
  await page.getByRole('button', { name: 'Clear filters' }).click();
  check('...Clear filters brings both matches back', (await page.locator('.search-view .file-row').count()) === 2
    && (await page.locator('.chip-btn[aria-pressed="true"]').innerText()).trim() === 'All types');
  await page.goto(`${BASE}/search?q=zzqqnothing`); await page.waitForSelector('.search-empty');
  check('a search that finds nothing keeps the filters but has no Clear filters button',
    await page.locator('.search-filters').isVisible() && (await page.getByRole('button', { name: 'Clear filters' }).count()) === 0);
  await page.goto(`${BASE}/search?q=zebra`); await page.waitForSelector('.search-view .file-row');
  await page.locator('.search-view select').nth(1).selectOption('shared');
  check('Location "Shared with you" leaves out own files', (await page.locator('.search-view .file-row').count()) === 0);
  await page.locator('.search-view select').nth(1).selectOption('all');

  // Deleted files: what is left of each item's time, the folder it came from.
  await api('DELETE', `/api/nodes/${f.id}`);
  await page.goto(`${BASE}/trash`); await page.waitForSelector('.trash-table');
  const row = page.locator('.trash-table .file-row', { hasText: 'Zebra folder' });
  check('Deleted files says how many days are left', new RegExp(`${me.trashDays ?? 30} days`).test(await row.locator('.col-left').innerText()), await row.innerText());
  check('...and where it was', /From My files/.test(await row.innerText()));
  await row.getByRole('button', { name: 'Restore' }).click(); await sleep(500);
}

console.log('== settings: security');
{
  // Signed-in devices moved into Security: the old address opens it; Change password is a dialog.
  await page.goto(`${BASE}/settings/devices`); await page.waitForSelector('.sec-card');
  check('the old devices address opens Security', new URL(page.url()).pathname === '/settings/security' && /Signed-in devices/.test(await page.locator('.settings-view').innerText()));
  await page.getByRole('button', { name: 'Change password' }).click();
  const dlg = page.locator('dialog[open]');
  await dlg.locator('input').nth(0).fill(PW); await dlg.locator('input').nth(1).fill('new-pass-1234'); await dlg.locator('input').nth(2).fill('new-pass-12345');
  await dlg.getByRole('button', { name: 'Change password' }).click();
  check('two different new passwords are refused in the dialog', /do not match/.test(await dlg.innerText()));
  await dlg.getByRole('button', { name: 'Cancel' }).click();
}

console.log('== settings: about');
{
  // About Cloudy (the owner's About design): brand panel, Support / Project / Legal, licenses inside the app.
  await page.goto(`${BASE}/settings/about`); await page.waitForSelector('.about-panel');
  const about = await page.locator('.about').innerText();
  check('About shows the version without a build number', /Version \d+\.\d+\.\d+\n/.test(about + '\n'), about.slice(0, 80));
  check('...the developer and the three sections', /Developed by Fahed Alhammadi/.test(about) && ['Support', 'Project', 'Legal'].every((x) => about.includes(x)));
  check('...and only the copyright line at the bottom', /© \d{4} Fahed Alhammadi$/.test(about.trim()) && !/All rights reserved/.test(about));
  await page.locator('.about-version').click();
  check('tapping the version says it was copied', (await page.locator('.about-version').innerText()) === 'Copied');
  await page.getByRole('link', { name: /Software license/ }).click(); await page.waitForSelector('.about-text');
  check('Software license opens the MIT text inside the app', new URL(page.url()).pathname === '/settings/license' && /Permission is hereby granted/.test(await page.locator('.about-text').innerText()));
  await page.locator('.about-back').click(); await page.waitForSelector('.about-panel');
  await page.getByRole('link', { name: /Third-party licenses/ }).click(); await page.waitForSelector('.about-text');
  check('Third-party licenses lists the fonts and icons', /Inter/.test(await page.locator('.about-text').innerText()) && /Lucide/.test(await page.locator('.about-text').innerText()));
}

console.log('== the review of 2.15: viewer, one after the other');
{
  const f = await mk(me.rootId, 'Viewer turns');
  const a = await put(f.id, 'a.txt', 'text of A');
  const b = await put(f.id, 'b.txt', 'text of B');
  const editors = () => page.locator('dialog.viewer textarea');
  const contentOf = async (id) => (await fetch(`${BASE}/api/nodes/${id}/download`, { headers: { cookie: await cookieOf(USER, PW) } })).text();
  const isA = new RegExp(`/api/nodes/${a.id}/download`);
  const openA = async () => {
    await page.goto(`${BASE}/files/${f.id}`); await page.waitForSelector('.file-row');
    await page.locator('.file-row', { hasText: 'a.txt' }).locator('.name').click();
    await page.waitForSelector('dialog.viewer[open]');
  };
  // A, B and back to A while the first answer for A is still on its way: one editor, not two on top of each other.
  let asked = 0;
  await page.route(isA, async (r) => { if (!asked++) await sleep(1500); await r.continue().catch(() => {}); });
  await openA();
  await page.locator('dialog.viewer .next').click();
  await page.waitForFunction(() => document.querySelector('dialog.viewer textarea')?.value === 'text of B', null, { timeout: 5000 }).catch(() => {});
  await page.locator('dialog.viewer .next').click();
  await page.waitForFunction(() => document.querySelector('dialog.viewer textarea')?.value === 'text of A', null, { timeout: 5000 }).catch(() => {});
  await sleep(1800);
  check('A, B, A in the viewer ends with one editor', (await editors().count()) === 1 && (await page.locator('dialog.viewer header .btn.primary').count()) === 1 && asked >= 2, { editors: await editors().count(), asked });
  await page.unroute(isA);
  // A fails after the user has gone on to B and typed there: B stays.
  asked = 0;
  await page.route(isA, async (r) => { asked++; await sleep(1500); await r.fulfill({ status: 500, json: { error: 'late failure' } }).catch(() => {}); });
  await openA();
  await page.locator('dialog.viewer .next').click();
  await page.waitForSelector('dialog.viewer textarea');
  await editors().first().fill('typed in B');
  await sleep(1800);
  check('a late failure of A leaves B and what was typed in it', asked === 1 && (await editors().count()) === 1 && (await editors().first().inputValue()) === 'typed in B');
  await page.unroute(isA);
  await page.locator('dialog.viewer header .btn.primary').click(); await sleep(500);
  check('...and it can be saved', (await contentOf(b.id)) === 'typed in B', await contentOf(b.id));
  // B changed elsewhere before it is opened from here: its new text is shown, so saving it overwrites nothing unseen.
  await openA();
  await page.waitForSelector('dialog.viewer textarea');
  await fetch(`${BASE}/api/nodes/${b.id}/content`, { method: 'PUT', headers: { 'X-Cloudy-Request': '1', 'Content-Type': 'application/octet-stream', cookie: await cookieOf(USER, PW) }, body: 'newer B' });
  await page.locator('dialog.viewer .next').click();
  await page.waitForFunction(() => document.querySelector('dialog.viewer textarea')?.value === 'newer B', null, { timeout: 5000 }).catch(() => {});
  await editors().first().fill('newer B, edited');
  await page.locator('dialog.viewer header .btn.primary').click(); await sleep(700);
  check('saving goes by the version of the text on screen, not by the older list', (await page.locator('dialog.modal[open]').count()) === 0 && (await contentOf(b.id)) === 'newer B, edited', await contentOf(b.id));
  await page.goto(`${BASE}/files`); await page.waitForSelector('.file-row');
}

console.log('== the review of 2.15: file lists');
{
  // The list changes while the mouse button is down on a folder: the click still opens it, and the change comes after.
  const press = await mk(me.rootId, 'Press me');
  const inner = await mk(press.id, 'Open me');
  await page.goto(`${BASE}/files/${press.id}`); await page.waitForSelector('.file-row'); await sleep(500);
  const at = await center(page.locator('.file-row .name'));
  await page.mouse.move(at.x, at.y); await page.mouse.down();
  await put(press.id, 'came meanwhile.txt', 'x'); await sleep(1500);
  const waited = (await page.locator('.file-row').count()) === 1;
  await page.mouse.up();
  const opened = await page.waitForURL((u) => u.pathname.endsWith(`/${inner.id}`), { timeout: 3000 }).then(() => true, () => false);
  check('a click is not lost when the list changes under it', waited && opened, { waited, opened });
  await page.goto(`${BASE}/files/${press.id}`); await page.waitForSelector('.file-row'); await sleep(500);
  await page.mouse.move(at.x, 5); await page.mouse.down();
  await put(press.id, 'second.txt', 'x'); await sleep(1000); await page.mouse.up();
  check('...and the change shows after it', await page.waitForSelector('.file-row:has-text("second.txt")', { timeout: 5000 }).then(() => true, () => false));

  // Someone types in "Filter this folder" while the folder changes: text, cursor and the narrowed list stay.
  const f = await mk(me.rootId, 'Filter me');
  for (let i = 0; i < 12; i++) await put(f.id, `${i % 2 ? 'apple' : 'pear'} ${i}.txt`, 'x');
  await page.goto(`${BASE}/files/${f.id}`); await page.waitForSelector('.file-row');
  const box = page.locator('.files-view .filter input');
  await box.click(); await page.keyboard.type('apple');
  await put(f.id, 'apple new.txt', 'x');
  const came = await page.waitForFunction(() => [...document.querySelectorAll('.file-row')].some((r) => /apple new/.test(r.textContent)), null, { timeout: 8000 }).then(() => true, () => false);
  await page.keyboard.type(' n');
  const state = await page.evaluate(() => ({ text: document.querySelector('.files-view .filter input')?.value, rows: [...document.querySelectorAll('.file-row .name')].map((n) => n.textContent) }));
  check('a live update keeps the filter\'s text and focus', came && state.text === 'apple n' && state.rows.length === 1 && state.rows[0] === 'apple new.txt', state);
  await page.locator('.sidebar a[data-view="files"]').click(); await page.waitForSelector('.file-row:has-text("Invoices")');
  await page.goBack(); await page.waitForSelector('.file-row:has-text("pear")').catch(() => {});
  check('...but a folder opened again starts without a filter', (await box.inputValue()) === '' && (await page.locator('.file-row').count()) === 13);

  // Several files that fail: one message, not one per file.
  await page.route(/\/api\/nodes\/\d+$/, (r) => (r.request().method() === 'DELETE' ? r.fulfill({ status: 500, json: { error: 'It broke' } }) : r.continue()));
  for (const n of [0, 1, 2]) await page.locator('.file-row').nth(n).locator('input[type=checkbox]').check();
  await page.locator('.selection-bar').getByRole('button', { name: 'Delete' }).click();
  await page.waitForSelector('.toast.error'); await sleep(500);
  const failedToasts = await page.locator('.toast.error').allInnerTexts();
  check('three files that cannot be deleted give one message', failedToasts.length === 1 && /3 of 3/.test(failedToasts[0]) && /It broke/.test(failedToasts[0]), failedToasts);
  await page.unroute(/\/api\/nodes\/\d+$/);

  // The details panel shows the file's icon when there is no picture of it.
  await put(f.id, 'zz drawing.svg', 'not a picture at all');
  await page.goto(`${BASE}/files/${f.id}`); await page.waitForSelector('.file-row');
  await page.locator('.details-btn').click();
  await page.locator('.file-row', { hasText: 'zz drawing.svg' }).focus();
  const icon = await page.waitForSelector('.details-preview > .icon', { timeout: 5000 }).then(() => true, () => false);
  check('Details shows the icon of a picture that cannot be shown', icon && (await page.locator('.details-preview > img').count()) === 0 && /zz drawing/.test(await page.locator('.details-name').innerText()));
  await page.locator('.details-btn').click();

  // Links opens a text file as everywhere else: to edit.
  const doc = await put(f.id, 'linked.txt', 'linked text');
  const link = (await api('POST', `/api/nodes/${doc.id}/shares`, { type: 'link' })).body;
  await page.goto(`${BASE}/shared-links`); await page.waitForSelector('.links-view');
  await page.locator('.links-table .link-name', { hasText: 'linked.txt' }).click();
  check('a text file opened from Links can be edited', await page.waitForSelector('dialog.viewer textarea', { timeout: 5000 }).then(() => true, () => false));
  await page.keyboard.press('Escape'); await sleep(300);
  await api('DELETE', `/api/shares/${link.id}`);

  // Suggestions in Share: a slow answer to what was typed first does not replace the newer one.
  await page.route('**/api/sharees?*', async (r) => {
    const q = new URL(r.request().url()).searchParams.get('q');
    if (q === 'a') await sleep(1500);
    await r.fulfill({ json: { users: [{ id: `found-${q}`, displayName: q }], groups: [] } }).catch(() => {});
  });
  await page.goto(`${BASE}/files/${f.id}`); await page.waitForSelector('.file-row');
  await page.locator('.file-row', { hasText: 'linked.txt' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Share' }).click();
  await page.waitForSelector('dialog[open] .share-tabs');
  const who = page.locator('dialog[open]').getByLabel('Add people or groups');
  await who.fill('a'); await sleep(400); await who.fill('ab'); await sleep(2000);
  const offered = await page.evaluate(() => [...document.querySelectorAll('#sharee-options option')].map((o) => o.value));
  check('late share suggestions are dropped', offered.length === 1 && offered[0] === 'found-ab', offered);
  await page.unroute('**/api/sharees?*');
  await page.keyboard.press('Escape');
}
{
  // A browser that refuses the page its storage: folders open all the same.
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(() => { for (const k of ['getItem', 'setItem']) Storage.prototype[k] = () => { throw new DOMException('no storage', 'SecurityError'); }; });
  await ctx.request.post(`${BASE}/api/login`, { headers: H, data: { user: USER, password: PW } });
  const p = await ctx.newPage();
  await p.goto(`${BASE}/files`);
  check('a folder opens without browser storage', await p.waitForSelector('.file-row', { timeout: 8000 }).then(() => true, () => false));
  await ctx.close();
}

console.log('== the review of 2.15: photos');
{
  // Invented pages: 200 pictures of this year, then 2019, then older ones without an end.
  const now = new Date();
  const thisYear = now.getFullYear();
  const day = (y, m, d) => new Date(y, m, d, 12).toISOString();
  const item = (id, at) => ({ id, name: `p${id}.jpg`, isDir: false, mime: 'image/jpeg', size: 10, etag: `e${id}`, mtime: at, at, owner: USER, parentId: me.rootId });
  const pages = [
    Array.from({ length: 200 }, (_, i) => item(900000 + i, day(thisYear, 0, 1))),
    [...Array.from({ length: 5 }, (_, i) => item(901000 + i, day(thisYear, 0, 1))), ...Array.from({ length: 195 }, (_, i) => item(901005 + i, day(2019, 6, 28 - Math.floor(i / 10))))],
  ];
  let more = 0;
  let broken = false;
  await page.route(/\/api\/photos\?/, (r) => {
    const after = new URL(r.request().url()).searchParams.get('after');
    if (!after) return r.fulfill({ json: { items: pages[0], next: '1', pending: 0, months: [{ month: `${thisYear}-01`, count: 205 }, { month: '2019-07', count: 195 }, { month: '2001-01', count: 9000 }] } });
    more++;
    if (broken) return r.fulfill({ status: 500, json: { error: 'photos are broken' } });
    const n = Number(after);
    return r.fulfill({ json: { items: pages[n] ?? Array.from({ length: 200 }, (_, i) => item(910000 + n * 1000 + i, day(2001, 0, 20))), next: String(n + 1) } });
  });
  await page.goto(`${BASE}/photos`); await page.waitForSelector('.photo'); await sleep(500);
  const before = more;
  const firstDay = page.locator('.photo-day-head input').first();
  await firstDay.check();
  const whole = await firstDay.evaluate((b) => b.checked && !b.indeterminate);
  await page.locator('.photo-rail button.year', { hasText: '2019' }).click();
  const there = await page.waitForFunction(() => { const s = document.querySelector('.photo-day[data-month="2019-07"]'); return !!s && Math.abs(s.getBoundingClientRect().top) < 400; }, null, { timeout: 8000 }).then(() => true, () => false);
  await sleep(700);
  check('a year on the timeline is reached without loading everything', there && before === 0 && more >= 1 && more <= 4, { there, before, more });
  const part = await firstDay.evaluate((b) => !b.checked && b.indeterminate);
  check('a day ticked as a whole is only partly ticked once more of it has loaded', whole && part, { whole, part });
  broken = true; more = 0;
  await page.goto(`${BASE}/photos`); await page.waitForSelector('.photo');
  await page.locator('.photo-rail button.year', { hasText: '2019' }).click();
  await page.waitForSelector('.toast.error', { timeout: 5000 }).catch(() => {}); await sleep(1000);
  check('when loading fails the jump stops, with one message', more === 1 && (await page.locator('.toast.error').count()) === 1, { more, toasts: await page.locator('.toast.error').count() });
  await page.unroute(/\/api\/photos\?/);
}

console.log('== the review of 2.15: uploads');
{
  const dest = await mk(me.rootId, 'Upload turns');
  const show = async () => { await page.goto(`${BASE}/files/${dest.id}`); await page.waitForSelector('.files-view'); };
  const drop = async (file) => { const side = await page.locator('.sidebar').boundingBox(); await dropFiles([file], side.x + side.width / 2, side.y + side.height - 150); };
  const big = path.join(dir, 'Turns.bin');
  writeFileSync(big, Buffer.alloc(12 * 1024 * 1024, 5));
  const CHUNK = /\/api\/uploads\/[^/]+$/;

  // Cancel while an upload waits before it tries again: it ends at once.
  let tries = 0;
  await page.route(CHUNK, (r) => (r.request().method() === 'PUT' ? (tries++, r.fulfill({ status: 503, json: { error: 'The server is busy' } })) : r.continue()));
  await show(); await drop(big);
  for (let i = 0; i < 100 && tries < 3; i++) await sleep(150);
  await sleep(500); // the third wait takes 8 seconds
  const t0 = Date.now();
  await page.locator('.upload-panel li.up-row .up-cancel').click();
  const ended = await page.waitForSelector('.upload-panel li.up-row.cancelled', { timeout: 7000 }).then(() => Date.now() - t0, () => -1);
  check('Cancel ends an upload that waits before a retry at once', tries === 3 && ended >= 0 && ended < 2500, { tries, ended });
  await page.unroute(CHUNK);

  // The refusal itself got lost on the way: asked again the server still says why, and the upload ends.
  await page.route(CHUNK, (r) => (r.request().method() === 'PUT' ? r.abort() : r.request().method() === 'GET' ? r.fulfill({ status: 507, json: { error: 'Storage quota exceeded' } }) : r.continue()));
  await show(); await drop(big);
  const why = await page.waitForSelector('.upload-panel li.failed', { timeout: 12000 }).then((l) => l.innerText(), () => '');
  check('a full quota whose answer was lost is said, without trying on and on', /quota/i.test(why), why);
  await page.unroute(CHUNK);

  // A batch that fails after every byte was out: its files go one by one, and can be cancelled again.
  const small = path.join(dir, 'Turns small.txt');
  writeFileSync(small, 'small');
  let refused = 0;
  await page.route('**/api/uploads/batch', (r) => { refused++; return r.fulfill({ status: 503, json: { error: 'The server is busy' } }); });
  await page.route(/\/api\/uploads$/, async (r) => { await sleep(4000); await r.continue().catch(() => {}); });
  await show();
  // (A request answered here never reports its bytes as sent, as a real one does.)
  await page.evaluate(() => { const { send } = XMLHttpRequest.prototype; XMLHttpRequest.prototype.send = function (body) { send.call(this, body); setTimeout(() => this.upload.onload?.(), 50); }; });
  await drop(small);
  await page.waitForFunction(() => document.querySelector('.upload-panel li.up-row') && !document.querySelector('.upload-panel li.up-row .up-cancel'), null, { timeout: 5000 }).catch(() => {});
  const without = await page.locator('.upload-panel li.up-row .up-cancel').count();
  for (let i = 0; i < 100 && refused < 3; i++) await sleep(100);
  const back = await page.waitForSelector('.upload-panel li.up-row .up-cancel', { timeout: 2000 }).then(() => true, () => false);
  check('the cancel button comes back when a batch fails', without === 0 && back, { without, back, refused });
  await page.unroute('**/api/uploads/batch'); await page.unroute(/\/api\/uploads$/);
  await page.waitForFunction(() => document.querySelector('.upload-panel .up-count')?.textContent === 'Done', null, { timeout: 15000 }).catch(() => {});

  if (cdp) {
    // An empty folder that cannot be made (a file has its name) is said, also when everything else went well.
    const tree = path.join(dir, 'Tree');
    mkdirSync(path.join(tree, 'taken'), { recursive: true });
    writeFileSync(path.join(tree, 'fine.txt'), 'fine');
    const top = await mk(dest.id, 'Tree');
    await put(top.id, 'taken', 'a file with the name of the folder');
    await show(); await drop(tree);
    await page.locator('dialog[open]').getByRole('button', { name: 'Replace' }).click();
    const line = page.locator('.upload-panel li.failed', { hasText: 'taken' });
    await line.waitFor({ timeout: 8000 }).catch(() => {});
    check('an empty folder that is refused is listed with the reason', (await line.count()) === 1 && /in the way/.test(await line.innerText()), await page.locator('.upload-panel').innerText().catch(() => ''));
  }

  // The session ends during an upload: the sign-in page, as after any other request.
  await page.route(CHUNK, (r) => (r.request().method() === 'PUT' ? r.fulfill({ status: 401, json: { error: 'Not signed in' } }) : r.continue()));
  await show(); await drop(big);
  if (await page.locator('dialog[open]').waitFor({ timeout: 1000 }).then(() => true, () => false)) await page.getByRole('button', { name: 'Replace' }).click();
  check('a session that ends during an upload leads to the sign-in page', await page.waitForSelector('.login-card', { timeout: 8000 }).then(() => true, () => false)
    && /session has expired/.test(await page.locator('.login-card').innerText()));
  await page.unroute(CHUNK);
  await page.goto(`${BASE}/files`); await page.waitForSelector('.file-row');
}

console.log('== the review of 2.15: sign-in page, settings, public page');
{
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  await p.goto(`${BASE}/`); await p.waitForSelector('.login-card');
  await p.evaluate(() => sessionStorage.setItem('cloudy-notice', 'deleted'));
  await p.reload(); await p.waitForSelector('.login-card');
  const notice = p.locator('.login-card p[role=alert]');
  const asNotice = await notice.getAttribute('class');
  await p.route('**/api/login', (r) => r.fulfill({ status: 401, json: { error: 'Wrong username or password' } })); // (no real wrong guess: the limiter)
  await p.fill('input[name=username]', 'x'); await p.fill('input[name=password]', 'y');
  await p.locator('button[type=submit]').click();
  await p.waitForFunction(() => /Wrong/.test(document.querySelector('.login-card p[role=alert]')?.textContent ?? ''), null, { timeout: 5000 }).catch(() => {});
  check('an error after a notice on the sign-in page looks like an error', asNotice === 'notice' && (await notice.getAttribute('class')) === 'error', { asNotice, now: await notice.getAttribute('class') });
  await ctx.close();

  check('the public page says that it needs JavaScript', /<noscript>[^<]+<\/noscript>/.test(await (await fetch(`${BASE}/s/anything`)).text()));

  // A new picture leaves a name that is typed but not saved.
  await page.goto(`${BASE}/settings`); await page.waitForSelector('.profile-card');
  const name = page.locator('.profile-card label.field', { hasText: 'Name' }).first().locator('input');
  await name.fill('Typed, not saved');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Upload picture' }).click();
  await (await chooser).setFiles(path.join(dir, 'me.png'));
  await page.locator('dialog[open]').getByRole('button', { name: 'Save picture' }).click();
  const shown = await page.waitForFunction(() => document.querySelector('.avatar-btn img')?.naturalWidth > 0 && document.querySelector('.avatar-editor .avatar img')?.naturalWidth > 0, null, { timeout: 8000 }).then(() => true, () => false);
  check('saving a picture keeps what is typed in the form', shown && (await name.inputValue()) === 'Typed, not saved' && await page.getByRole('button', { name: 'Save changes' }).isEnabled(), { shown, name: await name.inputValue() });
  await api('DELETE', '/api/me/avatar');

  await fetch(`${BASE}/api/auth/token`, { method: 'POST', headers: H, body: JSON.stringify({ user: USER, password: PW, deviceName: 'Test iPhone' }) });
  await page.goto(`${BASE}/settings/security`); await page.waitForSelector('.sec-card');
  const phone = page.locator('.sec-row', { hasText: 'iPhone' });
  check('a phone in the device list has a phone\'s icon', (await phone.locator('.sec-tile svg rect').getAttribute('height')) === '20');
}

if (cdp) {
  console.log('== the review of 2.15: sign in again with a passkey');
  // Chromium's virtual authenticator. (Passkeys need a name, not an IP address: run against http://localhost:…)
  const other = `pk${USER}`;
  await admin('POST', '/api/admin/users', { id: other, password: PW });
  const withPasskey = async (user) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.request.post(`${BASE}/api/login`, { headers: H, data: { user, password: PW } });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(e.message));
    const c = await ctx.newCDPSession(p);
    await c.send('WebAuthn.enable');
    const { authenticatorId } = await c.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
    await p.goto(`${BASE}/settings/security`); await p.waitForSelector('.sec-card');
    await p.getByRole('button', { name: 'Add a passkey' }).click();
    await p.locator('dialog[open] input[type=password]').fill(PW);
    await p.locator('dialog[open]').getByRole('button', { name: 'Continue' }).click();
    await p.waitForFunction(() => !document.querySelector('dialog[open]'), null, { timeout: 8000 }).catch(() => {});
    const { credentials } = await c.send('WebAuthn.getCredentials', { authenticatorId });
    return { ctx, p, c, authenticatorId, credentials };
  };
  const mine = await withPasskey(USER);
  const theirs = await withPasskey(other);
  check('both accounts have a passkey', mine.credentials.length === 1 && theirs.credentials.length === 1);
  const note = await put(me.rootId, 'again.txt', 'before');
  const { ctx, p, c, authenticatorId } = mine;
  const dlg = p.locator('dialog.modal[open]');
  const save = p.locator('dialog.viewer header .btn.primary');
  await p.goto(`${BASE}/files`); await p.waitForSelector('.file-row');
  await p.locator('.file-row', { hasText: 'again.txt' }).locator('.name').click();
  await p.waitForSelector('dialog.viewer textarea');
  await p.locator('dialog.viewer textarea').fill('typed before the session ended');
  await ctx.clearCookies();
  await save.click();
  await dlg.waitFor({ timeout: 5000 }).catch(() => {});
  const button = dlg.getByRole('button', { name: 'Sign in with a passkey' });
  const offered = (await button.count()) === 1;
  check('signing in again offers a passkey', offered);
  if (offered) {
    // Someone else's passkey first: that session is ended again, and the dialog says so.
    await c.send('WebAuthn.clearCredentials', { authenticatorId });
    await c.send('WebAuthn.addCredential', { authenticatorId, credential: theirs.credentials[0] });
    await button.click();
    await p.waitForFunction(() => document.querySelector('dialog.modal[open] .error')?.textContent, null, { timeout: 5000 }).catch(() => {});
    const said = await dlg.locator('.error').innerText().catch(() => '');
    const state = await p.evaluate(() => fetch('/api/me').then((r) => r.status));
    check('the passkey of another account is refused and signed out again', /another account/.test(said) && state === 401, { said, state });
    await c.send('WebAuthn.clearCredentials', { authenticatorId });
    await c.send('WebAuthn.addCredential', { authenticatorId, credential: mine.credentials[0] });
    await button.click();
    await p.waitForFunction(() => !document.querySelector('dialog.modal[open]'), null, { timeout: 5000 }).catch(() => {});
    check('one\'s own passkey signs in again, with the text still there', (await dlg.count()) === 0 && (await p.locator('dialog.viewer textarea').inputValue()) === 'typed before the session ended');
    await save.click(); await sleep(700);
    const stored = await (await fetch(`${BASE}/api/nodes/${note.id}/download`, { headers: { cookie: await cookieOf(USER, PW) } })).text();
    check('...and it can be saved', stored === 'typed before the session ended', stored);
  }
  await ctx.close(); await theirs.ctx.close();
  await admin('DELETE', `/api/admin/users/${other}`, { adminPassword: ADMIN_PW });
}

console.log('== the review of 2.15: administration');
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.request.post(`${BASE}/api/login`, { headers: H, data: { user: ADMIN, password: ADMIN_PW } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  const fail = (r) => r.fulfill({ status: 500, json: { error: 'It broke' } });

  await p.route('**/api/admin/updates/check', fail);
  await p.goto(`${BASE}/admin/updates`); await p.waitForSelector('.admin-updates');
  const now = p.getByRole('button', { name: 'Check now' });
  await now.click(); await p.waitForSelector('.toast.error');
  check('Check now can be pressed again after it failed', await now.isEnabled());

  // A rule that could not be saved: the choice goes back to what counts.
  await p.route('**/api/admin/sharing', (r) => (r.request().method() === 'PUT' ? fail(r) : r.continue()));
  await p.goto(`${BASE}/admin/sharing`); await p.waitForSelector('.admin-sharing');
  const longest = p.getByLabel('Longest expiry').first();
  const was = await longest.inputValue();
  await longest.selectOption(was === '30' ? '90' : '30');
  await p.waitForSelector('.toast.error'); await sleep(200);
  check('a choice that could not be saved goes back', (await longest.inputValue()) === was, await longest.inputValue());

  // The slow Overview answer comes when Users is open already.
  await p.route('**/api/admin/overview', async (r) => { await sleep(1500); await r.continue().catch(() => {}); });
  await p.goto(`${BASE}/admin/groups`); await p.waitForSelector('.admin-groups');
  await p.locator('.admin-nav a[data-view="admin/"]').click(); await sleep(200);
  await p.locator('.admin-nav a[href="/admin/users"]').click(); await p.waitForSelector('.admin-users');
  await sleep(2000);
  check('a late Overview does not put its title over another page', /^Users/.test(await p.title()) && (await p.locator('.topbar-title').innerText()).trim() === 'Users', await p.title());

  await p.getByRole('button', { name: `Actions for ${ADMIN}`, exact: true }).click();
  await p.getByRole('menuitem', { name: 'Edit…' }).click();
  const d = p.locator('dialog[open]');
  check('Administrator and Disabled are off limits for one\'s own account', await d.getByLabel('Administrator', { exact: true }).isDisabled() && await d.getByLabel('Disabled', { exact: true }).isDisabled());
  await p.keyboard.press('Escape');

  // Load more pressed twice in a row asks once.
  let pages = 0;
  const ev = (id) => ({ id, at: new Date().toISOString(), kind: 'signin', level: 'info', actor: ADMIN, actorName: ADMIN, subject: null, subjectName: null, detail: '', ip: '' });
  await p.route('**/api/admin/events?*', async (r) => {
    const before = new URL(r.request().url()).searchParams.get('before');
    if (!before) return r.fulfill({ json: { events: [ev(9), ev(8)], more: true } });
    pages++; await sleep(600);
    return r.fulfill({ json: { events: [ev(7), ev(6)], more: true } });
  });
  await p.goto(`${BASE}/admin/security`); await p.waitForSelector('.admin-security');
  await p.getByRole('button', { name: 'Load more' }).evaluate((b) => { b.click(); b.click(); });
  await sleep(1200);
  check('Load more pressed twice loads one page', pages === 1 && (await p.locator('.admin-security .table-wrap tbody tr').count()) === 4, { pages });

  // Save and send test: saved once with the password; the second test sends without asking again, and its result stays.
  let config = null;
  let tests = 0;
  await p.route('**/api/admin/mail', async (r) => {
    if (r.request().method() !== 'PUT') return r.fulfill({ json: config });
    const { adminPassword, password, ...rest } = r.request().postDataJSON();
    config = { ...rest, hasPassword: !!password };
    return r.fulfill({ status: 204, body: '' });
  });
  await p.route('**/api/admin/mail/test', async (r) => { tests++; await sleep(500); return r.fulfill({ status: 502, json: { error: 'Sending failed: no such server' } }); });
  await p.goto(`${BASE}/admin/email`); await p.waitForSelector('.admin-view input[type=email]');
  const form = p.locator('.admin-view form');
  await form.locator('label.field', { hasText: 'SMTP server' }).locator('input').fill('smtp.invalid');
  await form.locator('label.field', { hasText: 'Password' }).locator('input').fill('smtp-pass');
  await form.locator('input[type=email]').fill('cloudy@example.com');
  const test = form.getByRole('button', { name: 'Save and send test' });
  const to = async () => { await test.click(); await p.locator('dialog[open] input').fill('me@example.com'); await p.locator('dialog[open]').getByRole('button', { name: 'Send' }).click(); };
  await to();
  const ask = p.locator('dialog[open] input[autocomplete=current-password]');
  await ask.waitFor({ timeout: 5000 }); await ask.fill(ADMIN_PW);
  await p.locator('dialog[open]').getByRole('button', { name: 'Save' }).click();
  await p.waitForFunction(() => /Sending…/.test(document.querySelector('.admin-view form .row.end')?.textContent ?? ''), null, { timeout: 5000 }).catch(() => {});
  const locked = await test.isDisabled();
  const said = () => p.waitForFunction(() => /no such server/.test(document.querySelector('.admin-view form .row.end')?.textContent ?? ''), null, { timeout: 5000 }).then(() => true, () => false);
  const first = await said();
  check('Save and send test is locked while it works and says how it went', locked && first && await test.isEnabled(), { locked, first });
  await to(); await sleep(300);
  const askedAgain = (await ask.count()) > 0;
  await sleep(700);
  check('...a second test does not ask for the password again', !askedAgain && tests === 2 && await said(), { askedAgain, tests });
  await ctx.close();
}

console.log('== the look: solid menus and dialogs, one blurred bar, contrast');
{
  // The page as it is drawn, as pixels: the ground shows through the panels, so a computed colour alone says little.
  const look = async (p) => {
    const png = (await p.screenshot({ animations: 'disabled' })).toString('base64');
    return p.evaluate(async (data) => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'image/png' }));
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width; canvas.height = bitmap.height;
      const g = canvas.getContext('2d', { willReadFrequently: true });
      g.drawImage(bitmap, 0, 0);
      const at = (x, y) => [...g.getImageData(Math.round(x), Math.round(y), 1, 1).data].slice(0, 3);
      // A colour as it lands on `under` (it may be see-through).
      const rgb = (c, under) => { g.fillStyle = `rgb(${under.join(' ')})`; g.fillRect(0, 0, 1, 1); g.fillStyle = c; g.fillRect(0, 0, 1, 1); return at(0, 0); };
      const lum = (c) => { const [r, gr, b] = c.map((v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * gr + 0.0722 * b; };
      const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100; };
      const seen = (sel) => [...document.querySelectorAll(sel)].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 8 && r.top > 0 && r.bottom < innerHeight; });
      const out = { text: {}, lines: {} };
      // Text against the pixel beside it.
      for (const sel of ['.view-title', '.home-head h2', '.home-head a', '.file-row .name', '.file-row .col-date', '.file-row .place', '.quick-text small', '.file-row.selected .name', '.file-row.selected .col-date',
        '.file-table th.col-date', '.sidebar a span:not(.icon)', '.sidebar a.active span:not(.icon)', '.sidebar .usage span']) {
        const all = seen(sel).map((e) => { const r = e.getBoundingClientRect(); const under = at(r.left + (/^(TD|TH)$/.test(e.tagName) ? 4 : -3), r.top + r.height / 2); return ratio(rgb(getComputedStyle(e).color, under), under); });
        if (all.length) out.text[sel] = Math.min(...all);
      }
      // Outlines against both sides of them.
      for (const sel of ['.search', '.file-row input[type=checkbox]:not(:checked)', '.toolbar .filter', '.login-card input', '.settings-view input[type=email]']) {
        const all = seen(sel).map((e) => { const r = e.getBoundingClientRect(); const c = getComputedStyle(e).borderBottomColor; const x = r.left + r.width / 2;
          return Math.min(...[at(x, r.bottom + 2), at(x, r.bottom - 4)].map((side) => ratio(rgb(c, side), side))); });
        if (all.length) out.lines[sel] = Math.min(...all);
      }
      return out;
    }, png);
  };
  const alpha = (sel) => page.evaluate((q) => { const e = document.querySelector(q); if (!e) return 'missing'; const m = /rgba?\(([^)]*)\)/.exec(getComputedStyle(e).backgroundColor); const v = m ? m[1].split(/[ ,/]+/).filter(Boolean) : []; return v.length === 4 ? Number(v[3]) : v.length === 3 ? 1 : getComputedStyle(e).backgroundColor; }, sel);
  const themeColor = () => page.evaluate(() => document.querySelector('meta[name=theme-color]').content);
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto(`${BASE}/`); await page.waitForSelector('.home-view .file-row');
    await page.locator('.home-view .file-row input').first().check();
    await page.mouse.move(2, 2);
    await sleep(300);
    const home = await look(page);
    check(`${theme}: text on Home has a contrast of 4.5:1 or more`, Object.keys(home.text).length >= 10 && Object.values(home.text).every((v) => v >= 4.5), home.text);
    check(`${theme}: the outlines of the search field and the boxes have 3:1 or more`, Object.keys(home.lines).length >= 2 && Object.values(home.lines).every((v) => v >= 3), home.lines);
    await page.goto(`${BASE}/settings`); await page.waitForSelector('.settings-view input[type=email]'); await sleep(300);
    const fields = await look(page);
    check(`${theme}: ...and the fields in Settings`, fields.lines['.settings-view input[type=email]'] >= 3, fields.lines);
    check(`${theme}: the browser's own bar gets the colour of the page`, (await themeColor()) === (theme === 'dark' ? '#090E1C' : '#E8F0FC'), await themeColor());

    await page.goto(`${BASE}/files`); await page.waitForSelector('.file-row');
    await page.locator('.file-row .icon-btn').first().click();
    const menu = await alpha('.menu');
    await page.keyboard.press('Escape');
    await page.locator('.new-btn').click();
    await page.getByRole('menuitem', { name: 'New folder' }).click();
    await page.waitForSelector('dialog.modal[open]');
    const dialog = await alpha('dialog.modal[open]');
    await page.evaluate(async () => (await import('/js/ui.js')).toast('hello'));
    const toast = await alpha('dialog.modal[open] .toast');
    await page.keyboard.press('Escape');
    await page.waitForSelector('dialog.modal[open]', { state: 'detached' });
    check(`${theme}: menus, dialogs and messages are solid`, menu === 1 && dialog === 1 && toast === 1, { menu, dialog, toast });
  }
  await page.emulateMedia({ colorScheme: null });

  // The blur of the top bar makes it the frame of everything fixed inside it: what opens from it must not be inside.
  await page.setViewportSize({ width: 1440, height: 500 });
  await page.goto(`${BASE}/`); await page.waitForSelector('.home-view .file-row');
  await page.evaluate(() => window.scrollTo(0, 120)); await sleep(200);
  const spot = async (sel) => page.locator(sel).evaluate((e) => { const r = e.getBoundingClientRect(); return { top: r.top, right: r.right, bottom: r.bottom, left: r.left }; });
  await page.locator('.avatar-btn').click(); await sleep(300);
  const [button, account] = [await spot('.avatar-btn'), await spot('.menu')];
  const blurred = await page.evaluate(() => [...document.querySelectorAll('*')].filter((e) => { const s = getComputedStyle(e); return ![undefined, '', 'none'].includes(s.backdropFilter) || ![undefined, '', 'none'].includes(s.webkitBackdropFilter); }).map((e) => e.className));
  check('only the top bar is blurred', blurred.length === 1 && blurred[0] === 'topbar', blurred);
  check('the account menu opens right below its button, also on a scrolled page', Math.abs(account.top - button.bottom - 4) < 2 && Math.abs(account.right - button.right) < 2, { button, account });
  await page.keyboard.press('Escape');
  const bar = await spot('.topbar');
  check('the top bar floats at the top of a scrolled page', bar.top >= 8 && bar.top <= 16 && bar.bottom < 80, bar);
  // Rows of a long folder end below its toolbar: panels are see-through, so nothing else hides them.
  await page.setViewportSize({ width: 1440, height: 400 });
  await page.goto(`${BASE}/files`); await page.waitForSelector('.file-row'); await sleep(200);
  await page.evaluate(() => window.scrollTo(0, 200)); await sleep(200);
  const cover = await page.evaluate(() => {
    const t = document.querySelector('.files-view > .toolbar').getBoundingClientRect(); const s = getComputedStyle(document.querySelector('.files-view > .toolbar'), '::before');
    return { scrolled: window.scrollY, toolbar: t.bottom, top: s.top, position: s.position, height: parseFloat(s.height), trapped: document.querySelector('.files-view').getBoundingClientRect().top };
  });
  check('a folder\'s toolbar covers the rows that scroll under it', cover.scrolled > 50 && cover.position === 'fixed' && cover.top === '0px' && Math.abs(cover.height - cover.toolbar - 6) < 3, cover);
  const room = {};
  for (const width of [1440, 1281, 1280, 1101, 1000, 901, 900, 761, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`${BASE}/`); await page.waitForSelector('.home-view .file-row');
    room[width] = await page.locator('.home-view .file-row .name-cell').first().evaluate((e) => Math.round(e.getBoundingClientRect().width));
  }
  check('the names on Home have room at every window width', Object.values(room).every((w) => w >= 150), room);
  await page.locator('.menu-toggle').click(); await sleep(500);
  const drawer = { ...(await spot('.sidebar')), solid: await alpha('.sidebar') };
  check('...and the menu opens as a solid drawer inside the window', drawer.left >= 0 && drawer.bottom <= 801 && drawer.solid === 1, drawer);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1440, height: 900 });
}

console.log('== names that hide their ending');
{
  // "photo" + U+202E + "gpj.exe" is drawn as "photoexe.jpg". The mark is shown, the stored name stays as it is.
  const tricky = 'photo\u202Egpj.exe.txt', shown = 'photo\uFFFDgpj.exe.txt';
  const folder = await mk(me.rootId, 'Tricky \u2066names');
  const file = await put(folder.id, tricky, 'hello');
  check('the name is stored as it was given', (await children(folder.id))[0]?.name === tricky, (await children(folder.id)).map((c) => escape(c.name)));
  await page.goto(`${BASE}/files/${folder.id}`); await page.waitForSelector('.file-row');
  const row = page.locator('.file-row .name');
  check('a list shows the hidden character as a mark', (await row.textContent()) === shown && (await row.getAttribute('title')) === shown, escape(await row.textContent()));
  check('...and so does the path', (await page.locator('.crumb[aria-current=page]').textContent()) === 'Tricky \uFFFDnames');
  await row.click(); await page.waitForSelector('dialog.viewer .viewer-title strong');
  check('...and the viewer, while the download keeps the real name', (await page.locator('.viewer-title strong').textContent()) === shown && (await page.locator('dialog.viewer a[download]').first().getAttribute('download')) === tricky);
  await page.keyboard.press('Escape'); await page.waitForSelector('dialog.viewer', { state: 'detached' });
  const link = (await api('POST', `/api/nodes/${folder.id}/shares`, { type: 'link' })).body;
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(`${BASE}/s/${link.token}`); await visitor.waitForSelector('.file-row');
  check('...and the page of a public link', (await visitor.locator('.file-row .name').textContent()) === shown && (await visitor.locator('.public-head h1').textContent()) === 'Tricky \uFFFDnames'
    && !/[\u202A-\u202E\u2066-\u2069]/.test(await visitor.title()));
  await visitor.locator('.seg button').nth(1).click(); await visitor.waitForSelector('.file-tiles');
  check('tiles of a folder without folders: nothing but the tiles', await visitor.locator('.file-tiles').evaluate((t) => [...t.childNodes].every((n) => n.nodeType === 1)));
  await visitor.context().close();
  await api('DELETE', `/api/nodes/${folder.id}`);
}

console.log('== log out');
{
  // Logging out leaves the folder's address: the sign-in page is at "/", and signing in starts at the files.
  await page.goto(`${BASE}/files/${invoices.id}`); await page.waitForSelector('.file-row');
  await page.locator('.avatar-btn').click();
  await page.getByRole('menuitem', { name: 'Log out' }).click();
  await page.waitForSelector('.login-card');
  check('log out goes back to "/" (the folder\'s address does not stay)', new URL(page.url()).pathname === '/', page.url());
  await page.fill('input[name=username]', USER);
  await page.fill('input[name=password]', PW);
  await page.locator('button[type=submit]').click();
  await page.waitForSelector('.files-view');
  check('signing in again after log out opens the files', new URL(page.url()).pathname === '/' || new URL(page.url()).pathname === '/files', page.url());
}

check('no errors in the page', errors.length === 0, errors);
await browser.close();
await admin('DELETE', `/api/admin/users/${USER}`, { adminPassword: ADMIN_PW });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

// Files app: folder browser, special lists (recent, favorites, shares, search, trash) and dialogs.
import { get, post, patch, del, api } from './api.js';
import {
  h, icon, fileIcon, avatar, formatSize, formatDate, fullDate, toast, showError, modal, confirmDialog,
  promptDialog, showMenu, copyText, navigate, currentView, switchControl, shownName,
} from './ui.js';
import { openViewer, kindOf } from './viewer.js';
import { isOfficeFile, officePreviewUrl } from './office.js';
import { uploadAll, filesFromDrop, filesFromInput, watchTransfers, showTransfers } from './upload.js';
import { draggingFiles, setDropTarget } from './drop.js';
import { viewPrefs, SORTS, chooseSort, setView, setDescending, sortItems, tileArt } from './listprefs.js';
import { t, locale } from './i18n.js';

const nodeUrl = (node, inline) => `/api/nodes/${node.id}/download${inline ? '?inline' : ''}`;

export function userUploadTarget(parentId, me) {
  return {
    parentId,
    startUrl: '/api/uploads',
    // Many small files in one request (server 2.3+; older servers do not announce it).
    batch: me?.uploadBatch ? { url: '/api/uploads/batch', files: me.uploadBatch.files, bytes: me.uploadBatch.bytes } : null,
    listChildren: async (id) => (await get(`/api/nodes/${id}`)).children,
    mkdir: (id, name) => post(`/api/nodes/${id}/folders`, { name }),
  };
}

// ---------------------------------------------------------------- generic list

/** A selection bar's buttons are disabled while their requests run (one call per file, as in the apps). */
export const whileBusy = (bar, fn) => async (e) => {
  const buttons = [...bar.querySelectorAll('button')];
  buttons.forEach((b) => { b.disabled = true; });
  try { await fn(e); } finally { buttons.forEach((b) => { b.disabled = false; }); }
};

/**
 * `fn(item)` for each item, one after the other; resolves with the items it worked for. What failed is said once, in one
 * message (deleting 50 files of a folder that is gone used to show 50 of them).
 */
export async function forEachItem(items, fn) {
  const done = [];
  const reasons = new Set();
  for (const it of items) {
    try { await fn(it); done.push(it); } catch (e) { reasons.add(t(e?.message || String(e))); }
  }
  const failed = items.length - done.length;
  if (failed) {
    const why = [...reasons].slice(0, 3).join(' · ');
    toast(items.length === 1 ? why : t('{n} of {all} items failed: {error}', { n: failed, all: items.length, error: why }), 'error');
  }
  return done;
}

/** A thumbnail address for signed-in users; the version in it changes with the file, so browsers keep it for good. */
const thumbUrl = (item) => `/api/nodes/${item.id}/thumb?v=${encodeURIComponent(item.etag || item.mtime)}`;

// Rows are made in batches: a folder of 5,000 files used to build all 110,000 elements at once, and again on every
// live update. The first batch is drawn at once, the rest as the list scrolls towards it.
const FIRST_BATCH = 200;

// A heading between rows is as wide as the columns that are shown. On phones that is two, on small tablets three (the
// widths in app.css): one that spans more makes room for columns nobody sees, and the names shrank to nothing.
const [phone, tablet] = ['(max-width: 760px)', '(max-width: 900px)'].map((q) => window.matchMedia(q));
const headingSpan = () => (phone.matches ? 2 : tablet.matches ? 3 : 6);
for (const q of [phone, tablet]) q.addEventListener?.('change', () => document.querySelectorAll('.group-row th').forEach((th) => { th.colSpan = headingSpan(); }));

// Ctrl/⌘+F: the browser's find looks through the rows on the page, so a big folder draws the rest of its rows first.
let findAll = null;
document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') findAll?.(); });

// The sticky toolbar's height (--toolbar-h): the page's scroll padding keeps a focused row out from under it, and the
// selection bar sits below it, also when it takes two lines.
const toolbarSize = 'ResizeObserver' in window
  ? new ResizeObserver(([entry]) => document.documentElement.style.setProperty('--toolbar-h', `${Math.ceil(entry.target.offsetHeight)}px`))
  : null;
export function watchToolbar(el) {
  toolbarSize?.disconnect();
  toolbarSize?.observe(el);
}

/** Where the user is in a view: the scroll position and the focused row or control (data-key), or that row's place. */
export function placeOf(host) {
  const el = host.contains(document.activeElement) ? document.activeElement.closest('[data-key]') : null;
  const rows = el?.classList.contains('file-row') ? [...host.querySelectorAll('.file-row')] : [];
  return { y: window.scrollY, key: el?.dataset.key ?? null, index: rows.indexOf(el) };
}

/** Back to that place after the view was drawn again; when the focused row is gone, the one now in its place. */
export function restorePlace(host, { y, key, index }) {
  host.querySelector('.file-list')?.renderUntil?.(y + window.innerHeight);
  window.scrollTo(0, y);
  // (Not away from the filter box, which got its focus back already: see typedFilter.)
  if (!key || (host !== document.activeElement && host.contains(document.activeElement))) return;
  const rows = () => [...host.querySelectorAll('.file-row')];
  const el = host.querySelector(`[data-key="${CSS.escape(key)}"]`) ?? (index >= 0 ? rows().at(Math.min(index, rows().length - 1)) : null);
  el?.focus({ preventScroll: true });
}

async function keepPlace(host, draw) {
  const place = placeOf(host);
  await draw();
  // Only while this view is still the one on screen: drawn again after the user went on (an action that ended late),
  // it used to scroll the page that came after it to its own offset.
  if (host.isConnected) restorePlace(host, place);
}
const NEXT_BATCH = 400;

/**
 * What is in the filter box of the page on screen, read just before that page is drawn again (`refresh`: a live update or
 * an own action). Every change in the folder used to empty the box while someone was typing in it.
 */
function typedFilter(refresh) {
  const el = refresh ? document.querySelector('.files-view .filter input') : null;
  return el && { text: el.value, from: el.selectionStart, to: el.selectionEnd, focused: document.activeElement === el };
}
/** The focus and the cursor back into the new filter box, once it is on the page. */
function refocusFilter(input, was) {
  if (!was?.focused || !input?.isConnected) return;
  input.focus({ preventScroll: true });
  input.setSelectionRange(was.from, was.to);
}

/** A name with the part that matched a search marked (the first match only). */
function markName(stored, query) {
  const name = shownName(stored);
  const at = query ? name.toLocaleLowerCase().indexOf(query.toLocaleLowerCase()) : -1;
  if (at < 0) return name;
  return [name.slice(0, at), h('mark', {}, name.slice(at, at + query.length)), name.slice(at + query.length)];
}

/**
 * Renders a file list, as a table or as a grid of tiles.
 * opts: { items, me, canModify(item), onOpen(item), extraColumn?: {title, render(item)}, reload(), emptyText,
 *         view?: 'list'|'grid', sort?: {key, desc}, onSort?(key), folder?, uploadInto?, moveTargets? }
 */
function fileTable(opts) {
  const grid = opts.view === 'grid';
  const selected = new Set();
  const rows = new Map(); // id → { el, box, more }
  // One Tab stop for the whole list (it was three per row): the row in focus last, then its checkbox and ⋯ button.
  // The arrow keys move between rows; Tab goes on to that row's checkbox and ⋯ button, then out of the list.
  let current = null;
  const makeCurrent = (entry) => {
    if (!entry || current === entry) return;
    if (current) for (const el of [current.el, current.box, current.more]) el.tabIndex = -1;
    current = entry;
    for (const el of [entry.el, entry.box, entry.more]) el.tabIndex = 0;
  };
  const bar = h('div', { class: 'selection-bar', hidden: true });
  // "3 selected" for screen readers. It lives outside the bar, which is hidden while nothing is ticked: a message
  // that appears together with its region is not read out, and the first tick is exactly that moment.
  const said = h('span', { class: 'sr-only', role: 'status', 'aria-live': 'polite' });
  const allBox = h('input', { type: 'checkbox', 'aria-label': t('Select all') });
  let host;
  let anchor = null; // last item ticked by itself: Shift-click ticks everything from there

  const setSelected = (item, on) => {
    on ? selected.add(item.id) : selected.delete(item.id);
    const r = rows.get(item.id);
    if (r) { r.box.checked = on; r.el.classList.toggle('selected', on); }
  };
  const selectRange = (to) => {
    const from = opts.items.findIndex((i) => i.id === anchor?.id);
    const end = opts.items.findIndex((i) => i.id === to.id);
    if (from < 0 || end < 0) return setSelected(to, true);
    for (let i = Math.min(from, end); i <= Math.max(from, end); i++) setSelected(opts.items[i], true);
  };
  const clearSelection = () => {
    // The bar goes away: a keyboard user who pressed its ✕ continues on the list's row (focus used to fall to the page).
    const fromBar = bar.contains(document.activeElement);
    for (const id of [...selected]) setSelected({ id }, false);
    anchor = null;
    updateBar();
    if (fromBar) current?.el.focus({ preventScroll: true });
  };
  const menuFor = (item) => [
    { label: t('Select'), icon: 'check', onclick: () => { setSelected(item, true); anchor = item; updateBar(); } },
    '-',
    ...nodeActions(item, opts),
  ];

  const busy = (fn) => whileBusy(bar, fn);
  const chosen = () => opts.items.filter((i) => selected.has(i.id));
  // Straight to the trash, without a question (as in the apps): it can be restored from Deleted files, and only
  // deleting from there or emptying it asks. The toast says where the items went.
  // One deletion at a time: a held Delete key repeats, and each repeat sent every DELETE again ("Not found" toasts).
  let deleting = false;
  const deleteChosen = async () => {
    const list = chosen().filter((i) => opts.canModify(i));
    if (!list.length || deleting) return;
    // Items in someone else's folder go to the owner's trash: the person deleting them never sees them again.
    const others = list.some((i) => i.owner !== opts.me.id);
    let done = 0;
    deleting = true;
    try { done = (await forEachItem(list, (it) => del(`/api/nodes/${it.id}`))).length; } finally { deleting = false; }
    if (done && others) toast(t("{n} item(s) moved to the owner's trash", { n: done }));
    else if (done) toast(t('{n} item(s) moved to trash', { n: done }), 'info', { label: t('Show'), onclick: () => navigate('/trash') });
    opts.reload();
  };
  // The bar's buttons are made once and shown or hidden as the selection changes. (The bar used to be built anew on
  // every tick: "Select all" or ✕ pressed by keyboard was replaced under the focus, which fell back to the page.)
  const count = h('span', {});
  const allBtn = h('button', { class: 'btn ghost', onclick: () => { for (const it of opts.items) setSelected(it, true); updateBar(); } }, icon('check'), t('Select all'));
  const downloadBtn = h('button', { class: 'btn ghost', onclick: busy(() => downloadItems(chosen(), opts)) }, icon('download'), t('Download'));
  const favoriteBtn = h('button', { class: 'btn ghost', onclick: busy(async () => {
    await forEachItem(chosen().filter((i) => !i.favorite), (it) => post(`/api/nodes/${it.id}/favorite`));
    opts.reload();
  }) }, icon('star'), t('Add to favorites'));
  const unfavoriteBtn = h('button', { class: 'btn ghost', onclick: busy(async () => {
    await forEachItem(chosen().filter((i) => i.favorite), (it) => del(`/api/nodes/${it.id}/favorite`));
    opts.reload();
  }) }, icon('starOff'), t('Remove from favorites'));
  const moveBtn = h('button', { class: 'btn ghost', onclick: busy(() => moveCopy(chosen().filter((i) => opts.canModify(i)), opts)) }, icon('move'), t('Move or copy'));
  const deleteBtn = h('button', { class: 'btn ghost danger', onclick: busy(() => deleteChosen()) }, icon('trash'), t('Delete'));
  // Recent lists only: takes the files out of Recent and leaves them where they are (Delete is still beside it).
  const recentBtn = h('button', { class: 'btn ghost', onclick: busy(() => removeFromRecent(chosen(), opts)) }, icon('x'), t('Remove from Recent'));
  recentBtn.hidden = !opts.recent;
  bar.append(
    h('button', { class: 'icon-btn', 'aria-label': t('Clear selection'), title: t('Clear selection'), onclick: clearSelection }, icon('x')),
    count, allBtn, downloadBtn, favoriteBtn, unfavoriteBtn, moveBtn, recentBtn, deleteBtn);
  const updateBar = () => {
    const items = chosen();
    const editable = items.some((i) => opts.canModify(i));
    // A button about to go while it has the focus (Select all, once everything is ticked) hands it to Download.
    const focusLeaves = document.activeElement === allBtn && selected.size >= opts.items.length;
    bar.hidden = selected.size === 0;
    host?.classList.toggle('selecting', selected.size > 0);
    allBox.checked = selected.size > 0 && selected.size === opts.items.length;
    allBox.indeterminate = selected.size > 0 && selected.size < opts.items.length;
    count.textContent = t('{n} selected', { n: selected.size });
    said.textContent = selected.size ? count.textContent : '';
    allBtn.hidden = selected.size >= opts.items.length;
    favoriteBtn.hidden = !items.some((i) => !i.favorite);
    unfavoriteBtn.hidden = !items.some((i) => i.favorite);
    moveBtn.hidden = deleteBtn.hidden = !editable;
    if (focusLeaves && !bar.hidden) downloadBtn.focus();
  };
  allBox.addEventListener('change', () => {
    for (const it of opts.items) setSelected(it, allBox.checked);
    updateBar();
  });

  const makeRow = (item) => {
    // Shift-click ticks everything from the last ticked row to this one. The click itself is left to the browser and
    // the range is ticked in "change", which comes after it: cancelling the click (as this did) made the browser put
    // this box back to unticked, while its row was selected and counted.
    let ranged = false;
    const box = h('input', { type: 'checkbox', tabindex: -1, 'aria-label': t('Select {name}', { name: shownName(item.name) }), onclick: (e) => {
      e.stopPropagation();
      ranged = e.shiftKey && !!anchor;
    }, onchange: (e) => {
      if (ranged) { ranged = false; selectRange(item); }
      else {
        setSelected(item, e.target.checked);
        if (e.target.checked) anchor = item;
      }
      updateBar();
    } });
    const more = h('button', { class: 'icon-btn', tabindex: -1, 'aria-haspopup': 'menu', 'aria-label': t('Actions for {name}', { name: shownName(item.name) }), onclick: (e) => {
      e.stopPropagation();
      showMenu(e.currentTarget, menuFor(item));
    } }, icon('more'));
    // Long-press on touch screens opens the menu (iOS Safari has no contextmenu event; Android Chrome fires one
    // too, so a press shows the menu only once). Some browsers send a click when the finger lifts: it is swallowed
    // before the page's "click outside closes the menu" handler sees it.
    let pressTimer = null;
    let pressStart = null;
    let pressMenuShown = false;
    const pressMenu = (x, y) => {
      if (pressMenuShown) return;
      pressMenuShown = true;
      navigator.vibrate?.(10);
      showMenu({ x, y }, menuFor(item));
    };
    const takesUploads = item.isDir && !!opts.uploadInto;
    const attrs = {
      class: grid ? `file-row tile${item.isDir ? ' folder' : ''}` : 'file-row', tabindex: -1, 'data-key': `node-${item.id}`,
      role: grid ? 'listitem' : null,
      draggable: opts.canModify(item) ? 'true' : null,
      // Files dragged in from the computer land in the folder under the pointer (drop.js lights it up and names it).
      'data-folder-id': takesUploads ? item.id : null, 'data-folder-name': takesUploads ? item.name : null,
      onclick: (e) => {
        if (e.target.closest('a')) return; // a link in the row (search results: the location) goes where it points
        if (e.shiftKey && anchor) { selectRange(item); updateBar(); return; }
        if (e.metaKey || e.ctrlKey) { setSelected(item, !selected.has(item.id)); anchor = item; updateBar(); return; }
        if (selected.size > 0) { setSelected(item, !selected.has(item.id)); anchor = item; updateBar(); return; }
        if (opts.detailsOpen?.() && !e.target.closest('.name, .tile-name')) return;
        opts.onOpen(item);
      },
      // Keys on the row's checkbox or ⋯ button belong to them. Enter opens (toggles while selecting), Space ticks,
      // arrows move between rows (and tiles), Delete moves the selection (or this item) to the trash, F2 renames.
      onkeydown: (e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          if (selected.size > 0 || e.key === ' ') { setSelected(item, !selected.has(item.id)); anchor = item; updateBar(); }
          else opts.onOpen(item);
        } else if (e.key === 'Delete' && opts.canModify(item)) {
          e.preventDefault();
          if (!selected.size) setSelected(item, true);
          updateBar();
          deleteChosen();
        } else if (e.key === 'F2' && opts.canModify(item)) {
          e.preventDefault();
          rename(item, opts.reload);
        } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
          e.preventDefault();
          showMenu(more, menuFor(item));
        } else if (['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
          const list = [...host.querySelectorAll('.file-row')];
          const i = list.indexOf(el);
          const rtl = document.documentElement.dir === 'rtl';
          let to = null;
          if (e.key === 'Home') to = list[0];
          else if (e.key === 'End') { renderAll(); to = [...host.querySelectorAll('.file-row')].at(-1); }
          else if (!grid && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) to = list[i + (e.key === 'ArrowDown' ? 1 : -1)];
          else if (grid) {
            const cols = Math.max(1, getComputedStyle(el.parentElement).gridTemplateColumns.split(' ').filter(Boolean).length);
            const step = e.key === 'ArrowDown' ? cols : e.key === 'ArrowUp' ? -cols : (e.key === 'ArrowRight') !== rtl ? 1 : -1;
            to = list[i + step];
          }
          if (!to && (e.key === 'ArrowDown' || e.key === 'ArrowRight')) { renderMore(); to = [...host.querySelectorAll('.file-row')][i + 1]; }
          if (to) { e.preventDefault(); to.focus(); }
        }
      },
      oncontextmenu: (e) => {
        e.preventDefault();
        clearTimeout(pressTimer);
        if (pressStart) pressMenu(e.clientX, e.clientY);
        else showMenu({ x: e.clientX, y: e.clientY }, menuFor(item));
      },
      onpointerdown: (e) => {
        if (e.pointerType !== 'touch') return;
        pressMenuShown = false;
        pressStart = { x: e.clientX, y: e.clientY };
        pressTimer = setTimeout(() => pressMenu(pressStart.x, pressStart.y), 500);
      },
      onpointermove: (e) => {
        if (pressStart && Math.hypot(e.clientX - pressStart.x, e.clientY - pressStart.y) > 10) { clearTimeout(pressTimer); pressStart = null; }
      },
      onpointerup: () => {
        clearTimeout(pressTimer);
        pressStart = null;
        if (!pressMenuShown) return;
        pressMenuShown = false;
        const swallow = (e) => { e.stopPropagation(); e.preventDefault(); };
        window.addEventListener('click', swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener('click', swallow, true), 500);
      },
      onpointercancel: () => { clearTimeout(pressTimer); pressStart = null; },
    };
    const badges = [item.favorite && icon('star', 'badge fav'), item.shared && icon('share', 'badge')];
    const el = grid && item.isDir
      ? h('div', attrs, fileIcon(item), h('span', { class: 'tile-name', title: shownName(item.name), dir: 'auto' }, markName(item.name, opts.mark)), badges,
          h('div', { class: 'tile-pick' }, box), h('div', { class: 'tile-more' }, more))
      : grid
      ? h('div', attrs, tileArt(item, opts.thumbUrl ?? (opts.me?.thumbnails ? thumbUrl : null)),
          h('div', { class: 'tile-name', title: shownName(item.name), dir: 'auto' }, markName(item.name, opts.mark)),
          h('div', { class: 'tile-meta' }, h('span', {}, formatSize(item.size)), h('span', { title: fullDate(item.mtime) }, formatDate(item.mtime)), badges),
          h('div', { class: 'tile-pick' }, box), h('div', { class: 'tile-more' }, more))
      : h('tr', attrs,
          h('td', { class: 'col-check' }, box),
          h('td', { class: 'col-name' }, h('div', { class: 'name-cell' }, fileIcon(item),
            h('div', { class: 'name-lines' }, h('span', { class: 'name', title: shownName(item.name), dir: 'auto' }, markName(item.name, opts.mark)),
              // Phones hide the Size, Modified (and Location / Shared by) columns: the same facts go under the name there.
              h('span', { class: 'row-meta', dir: 'auto' }, [opts.extraColumn && (opts.extraColumn.text?.(item) ?? opts.extraColumn.render(item).textContent), formatDate(item.mtime), formatSize(item.size)].filter(Boolean).join(' · '))),
            badges)),
          opts.extraColumn ? h('td', { class: 'col-extra' }, opts.extraColumn.render(item)) : null,
          h('td', { class: 'col-size' }, formatSize(item.size)),
          h('td', { class: 'col-date', title: fullDate(item.mtime) }, formatDate(item.mtime)),
          h('td', { class: 'col-actions' }, more));
    // Rows dragged onto a folder move there.
    el.addEventListener('dragstart', (e) => {
      const ids = selected.has(item.id) ? [...selected] : [item.id];
      e.dataTransfer.setData('application/x-cloudy', JSON.stringify(ids));
      e.dataTransfer.effectAllowed = 'move';
    });
    if (item.isDir && opts.moveTargets !== false) {
      el.addEventListener('dragover', (e) => {
        if (e.dataTransfer.types.includes('application/x-cloudy')) { e.preventDefault(); el.classList.add('drop-target'); }
      });
      el.addEventListener('dragleave', (e) => {
        if (!el.contains(e.relatedTarget) && !draggingFiles(e)) el.classList.remove('drop-target');
      });
      el.addEventListener('drop', async (e) => {
        const raw = e.dataTransfer.getData('application/x-cloudy');
        if (!raw) return; // files from the computer: drop.js takes them
        el.classList.remove('drop-target');
        e.preventDefault();
        e.stopPropagation();
        await moveByDrop(JSON.parse(raw), item, opts);
        opts.reload();
      });
    }
    if (selected.has(item.id)) { box.checked = true; el.classList.add('selected'); }
    const entry = { el, box, more, item };
    rows.set(item.id, entry);
    el.addEventListener('focusin', () => { makeCurrent(entry); opts.onCurrent?.(item, () => menuFor(item)); });
    // With the details panel open, a click shows the item there; its name (or a double-click) opens it.
    if (opts.detailsOpen) el.addEventListener('dblclick', (e) => { if (opts.detailsOpen() && !e.target.closest('input, button, a') && !selected.size) opts.onOpen(item); });
    return el;
  };

  if (!opts.items.length) {
    return h('div', {}, h('div', { class: 'empty' }, icon(opts.emptyIcon || 'folder'), h('p', {}, opts.emptyText || t('Nothing here yet')), opts.emptyAction || null));
  }

  // A column's heading sorts by it; a second click turns the order round.
  const th = (key, label, cls) => {
    const on = opts.sort?.key === key;
    return h('th', { class: cls, 'aria-sort': on ? (opts.sort.desc ? 'descending' : 'ascending') : null },
      opts.onSort ? h('button', { type: 'button', class: 'th-sort', 'data-key': `sort-${key}`, onclick: () => opts.onSort(key) }, label, icon(on ? (opts.sort.desc ? 'down' : 'up') : 'blank')) : label);
  };
  const dirs = h('div', { class: 'file-grid folders' });
  const docs = h('div', { class: 'file-grid' });
  const tbody = h('tbody');
  host = grid
    ? h('div', { class: 'file-tiles', role: 'list', 'aria-label': t('Files') }, dirs, docs)
    : h('table', { class: 'file-table' },
        h('thead', {}, h('tr', {},
          h('th', { class: 'col-check' }, allBox),
          th('name', t('Name'), 'col-name'),
          opts.extraColumn ? h('th', { class: 'col-extra' }, opts.extraColumn.title) : null,
          th('size', t('Size'), 'col-size'),
          th('mtime', t('Modified'), 'col-date'),
          h('th', { class: 'col-actions' }, h('span', { class: 'sr-only' }, t('Actions'))),
        )),
        tbody);

  let shown = 0;
  let lastGroup = null;
  const sentinel = h('div', { class: 'more-rows', 'aria-hidden': 'true' });
  const renderMore = (count = NEXT_BATCH) => {
    const next = opts.items.slice(shown, shown + count);
    for (const item of next) {
      const el = makeRow(item);
      // Optional headings between rows (Home: Today, Yesterday…); the rows keep their order.
      const group = !grid && opts.groupOf ? opts.groupOf(item) : null;
      if (group && group !== lastGroup) {
        lastGroup = group;
        tbody.append(h('tr', { class: 'group-row' }, h('th', { colspan: headingSpan(), scope: 'colgroup' }, group)));
      }
      if (!grid) tbody.append(el);
      else (item.isDir ? dirs : docs).append(el);
    }
    shown += next.length;
    dirs.hidden = !dirs.childElementCount;
    docs.hidden = !docs.childElementCount;
    if (shown >= opts.items.length) { observer?.disconnect(); sentinel.remove(); }
    // Watched afresh after each batch: a sentinel still within reach got no new notice, and the rest of a big
    // folder could not be scrolled to.
    else if (observer && sentinel.isConnected) { observer.unobserve(sentinel); observer.observe(sentinel); }
  };
  const renderAll = () => { if (shown < opts.items.length) renderMore(opts.items.length - shown); };
  const observer = opts.items.length > FIRST_BATCH && 'IntersectionObserver' in window
    ? new IntersectionObserver((entries) => { if (entries.some((x) => x.isIntersecting)) renderMore(); }, { rootMargin: '1200px 0px' })
    : null;
  renderMore(observer ? FIRST_BATCH : opts.items.length);
  if (observer && shown < opts.items.length) observer.observe(sentinel);
  makeCurrent(rows.get(opts.items[0].id));

  // Escape clears the selection; Ctrl/⌘+A selects everything in the list (while focus is in it).
  const wrap = h('div', { class: 'file-list', onkeydown: (e) => {
    if (e.key === 'Escape' && selected.size && !document.querySelector('dialog[open], .menu')) { e.preventDefault(); clearSelection(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && e.target.closest('.file-row')) {
      e.preventDefault();
      for (const it of opts.items) setSelected(it, true);
      updateBar();
    }
  } }, bar, said, host, shown < opts.items.length ? sentinel : null);
  wrap.clearSelection = clearSelection;
  wrap.hasSelection = () => selected.size > 0;
  /** Draws more rows until the page is `px` tall (or all are drawn): putting back a scroll position far down. */
  wrap.renderUntil = (px) => {
    while (shown < opts.items.length && document.documentElement.scrollHeight < px) renderMore();
  };
  findAll = () => { if (wrap.isConnected) renderAll(); };
  return wrap;
}

/** Moves the dragged ids into `dest` ({id, name}), says where they went and offers to take it back. */
async function moveByDrop(data, dest, opts) {
  // Drag data can come from another page dropped onto ours: only plain numeric ids (what our rows set) go into API paths.
  const ids = Array.isArray(data) ? data.filter((id) => Number.isSafeInteger(id) && id > 0) : [];
  const moved = (await forEachItem(ids.filter((id) => id !== dest.id), (id) => patch(`/api/nodes/${id}`, { parentId: dest.id })))
    .map((id) => ({ id, from: opts.items?.find((i) => i.id === id)?.parentId ?? opts.folder?.id }));
  if (!moved.length) return;
  toast(t('Moved {n} item(s) to {folder}', { n: moved.length, folder: shownName(dest.name) || t('My files') }), 'info', moved.every((m) => m.from) ? {
    label: t('Undo'),
    onclick: async () => {
      await forEachItem(moved, (m) => patch(`/api/nodes/${m.id}`, { parentId: m.from }));
      opts.reload();
    },
  } : undefined);
}

function triggerDownload(url, name) {
  const a = h('a', { href: url, download: name || '' });
  document.body.append(a);
  a.click();
  a.remove();
}

/**
 * Downloads the selection: one file as itself, one folder as its ZIP, several items as one ZIP (named after their
 * folder). Everything in a folder is simply that folder's ZIP.
 */
export async function downloadItems(items, opts) {
  if (!items.length) return;
  if (items.length === 1) return triggerDownload(nodeUrl(items[0], false), items[0].name + (items[0].isDir ? '.zip' : ''));
  if (opts.folder && items.length === opts.items.length) return triggerDownload(nodeUrl(opts.folder, false), '');
  try {
    const { url } = await post('/api/zip', { ids: items.map((i) => i.id) });
    triggerDownload(url, '');
  } catch (e) {
    showError(e);
  }
}

/**
 * "Remove from Recent": only the person's Recent changes, the files stay where they are (Delete is the one that moves
 * them to the trash). A file comes back to Recent when it is opened, added or changed again.
 */
async function removeFromRecent(items, opts) {
  const done = (await forEachItem(items, (it) => del(`/api/recent/${it.id}`))).length;
  if (done === 1 && items.length === 1) toast(t('"{name}" removed from Recent. The file is still in its folder.', { name: shownName(items[0].name) }));
  else if (done) toast(t('{n} files removed from Recent. They are still in their folders.', { n: done }));
  opts.reload();
}

/** "Clear Recent": everything leaves Recent, nothing else changes. */
async function clearRecent(reload) {
  if (!(await confirmDialog(t('Clear Recent?'), t('Your files stay where they are. Files you open, add or change later show up here again.'), t('Clear Recent')))) return;
  try {
    await del('/api/recent');
    toast(t('Recent cleared'));
  } catch (e) { showError(e); }
  reload();
}

function nodeActions(item, opts) {
  const { me } = opts;
  const isOwner = item.owner === me.id;
  return [
    { label: item.isDir ? t('Open') : t('View'), icon: item.isDir ? 'folder' : 'eye', onclick: () => opts.onOpen(item) },
    opts.showInFolder && item.parentId && { label: t('Show in folder'), icon: 'folder', onclick: async () => {
      // Someone else's item can be shared on its own: its folder is then not open to you (that ended in your Files).
      if (!isOwner) {
        const res = await fetch(`/api/nodes/${item.parentId}`, { method: 'HEAD', credentials: 'same-origin' }).catch((e) => e);
        if (res instanceof Error) return void showError(res);
        if (res.status === 404 || res.status === 403) return void toast(t('Its folder is not shared with you.'), 'error');
      }
      navigate(`/files/${item.parentId}`);
    } },
    { label: item.isDir ? t('Download as ZIP') : t('Download'), icon: 'download', onclick: () => triggerDownload(nodeUrl(item, false), item.name + (item.isDir ? '.zip' : '')) },
    opts.canModify(item) && { label: t('Rename'), icon: 'edit', onclick: () => rename(item, opts.reload) },
    opts.canModify(item) && { label: t('Move or copy'), icon: 'move', onclick: () => moveCopy([item], opts) },
    !opts.canModify(item) && { label: t('Copy to my files'), icon: 'copy', onclick: () => moveCopy([item], { ...opts, copyOnly: true }) },
    isOwner && { label: t('Share'), icon: 'share', onclick: () => shareDialog(item, opts.reload) },
    !item.isDir && (opts.canModify(item) || isOwner || item.canEdit) && { label: t('Versions'), icon: 'history', onclick: () => versionsDialog(item, opts) },
    { label: item.favorite ? t('Remove from favorites') : t('Add to favorites'), icon: 'star', onclick: async () => {
      await (item.favorite ? del : post)(`/api/nodes/${item.id}/favorite`).catch(showError);
      opts.reload();
    } },
    opts.recent && { label: t('Remove from Recent'), icon: 'x', onclick: () => removeFromRecent([item], opts) },
    item.shareId && item.shareType === 'user' && { label: t('Leave share'), icon: 'logout', danger: true, onclick: async () => {
      if (!(await confirmDialog(t('Leave share'), t('Remove "{name}" from your shared items?', { name: shownName(item.name) }), t('Leave'), true))) return;
      await del(`/api/shares/${item.shareId}`).catch(showError);
      opts.reload();
    } },
    opts.canModify(item) && '-',
    // Straight to the trash, without a question (see deleteChosen).
    opts.canModify(item) && { label: t('Delete'), icon: 'trash', danger: true, onclick: async () => {
      try {
        await del(`/api/nodes/${item.id}`);
        if (isOwner) toast(t('"{name}" moved to trash', { name: shownName(item.name) }), 'info', { label: t('Show'), onclick: () => navigate('/trash') });
        else toast(t('"{name}" moved to the owner\'s trash', { name: shownName(item.name) }));
        opts.reload();
      } catch (e) { showError(e); }
    } },
  ];
}

async function rename(item, reload) {
  // A refused name keeps the dialog open with the reason (it used to close, and what was typed was gone).
  const input = h('input', { type: 'text', required: true, value: item.name, 'aria-label': t('New name'), dir: 'auto' });
  const error = h('p', { class: 'error', role: 'alert' });
  const result = modal({
    title: t('Rename'),
    body: h('div', {}, h('label', { class: 'field' }, h('span', {}, t('New name')), input), error),
    buttons: [{ label: t('Cancel'), value: null }, { label: t('Rename'), value: 'ok', primary: true }],
    onSubmit: async () => {
      const name = input.value.trim();
      if (!name || name === item.name) return true;
      try {
        await patch(`/api/nodes/${item.id}`, { name });
        return true;
      } catch (e) {
        error.textContent = t(e.message);
        input.focus();
        return false;
      }
    },
  });
  const dot = item.name.lastIndexOf('.');
  if (!item.isDir && dot > 0) input.setSelectionRange(0, dot);
  if ((await result) === 'ok') reload();
}

// ---------------------------------------------------------------- dialogs

async function moveCopy(items, opts) {
  let current = opts.me.rootId;
  const list = h('ul', { class: 'picker-list' });
  const crumbs = h('nav', { class: 'breadcrumb small', 'aria-label': t('Folder path') });
  const go = (id) => load(id).catch(showError);
  const load = async (id) => {
    const data = await get(`/api/nodes/${id}`);
    current = id;
    const path = data.breadcrumb;
    const crumb = (c, i) => h('button', { type: 'button', class: 'crumb', dir: 'auto', 'aria-current': i === path.length - 1 ? 'location' : null, onclick: () => go(c.id) },
      c.id === opts.me.rootId ? t('My files') : shownName(c.name));
    crumbs.replaceChildren(...[
      // Inside a folder shared with you the path starts there: your own files stay one click away.
      path[0]?.id !== opts.me.rootId && h('button', { type: 'button', class: 'crumb', onclick: () => go(opts.me.rootId) }, t('My files')),
      path[0]?.id !== opts.me.rootId && h('span', { class: 'sep' }, icon('right')),
      ...path.flatMap((c, i) => [i ? h('span', { class: 'sep' }, icon('right')) : null, crumb(c, i)]),
    ].filter(Boolean));
    const dirs = data.children.filter((c) => c.isDir && !items.some((i) => i.id === c.id));
    list.replaceChildren(...(dirs.length ? dirs.map((d) => h('li', {},
      h('button', { type: 'button', onclick: () => go(d.id) }, icon('folder', 'ic-folder'), h('span', { class: 'grow' }, shownName(d.name)), icon('right', 'muted')))) : [h('li', { class: 'muted' }, t('No subfolders'))]));
  };
  // Start in the folder the items are in (falls back to your files when that folder is not visible to you).
  const startAt = items.every((i) => i.parentId === items[0].parentId) ? items[0].parentId : null;
  await (startAt ? load(startAt).catch(() => load(current)) : load(current));
  const buttons = [{ label: t('Cancel'), value: null }, { label: t('Copy here'), value: 'copy', primary: !!opts.copyOnly }];
  if (!opts.copyOnly) buttons.push({ label: t('Move here'), value: 'move', primary: true });
  const what = items.length === 1 ? `"${shownName(items[0].name)}"` : t('{n} items', { n: items.length });
  const title = opts.copyOnly ? t('Copy {what}', { what }) : t('Move or copy {what}', { what });
  const choice = await modal({ title, body: h('div', {}, crumbs, list), buttons });
  if (!choice) return;
  // Moving an item to the folder it is already in does nothing (it used to say "Moved").
  const todo = choice === 'move' ? items.filter((it) => it.parentId !== current) : items;
  if (!todo.length) return void toast(t('Already in this folder'));
  const done = await forEachItem(todo, (it) => (choice === 'move'
    ? patch(`/api/nodes/${it.id}`, { parentId: current })
    : post(`/api/nodes/${it.id}/copy`, { parentId: current })));
  // Only claim success for what worked (what failed has its own message).
  if (done.length) toast(choice === 'move' ? t('Moved') : t('Copied'), 'info', { label: t('Show'), onclick: () => navigate(`/files/${current}`) });
  opts.reload();
}

async function versionsDialog(item, opts) {
  const body = h('div', {});
  const load = async () => {
    const versions = await get(`/api/nodes/${item.id}/versions`);
    body.replaceChildren(
      h('p', { class: 'muted' }, t('Current version: {size}, {date}', { size: formatSize(item.size), date: fullDate(item.mtime) })),
      versions.length ? h('ul', { class: 'plain-list' }, versions.map((v) => h('li', {},
        icon('history'),
        h('span', { class: 'grow' }, fullDate(v.mtime), h('span', { class: 'muted' }, ` · ${formatSize(v.size)}`)),
        h('a', { class: 'btn ghost', href: `/api/nodes/${item.id}/versions/${v.id}/download`, download: item.name }, t('Download')),
        opts.canModify(item) || item.owner === opts.me.id ? h('button', { type: 'button', class: 'btn', onclick: async () => {
          try {
            Object.assign(item, await post(`/api/nodes/${item.id}/versions/${v.id}/restore`));
            toast(t('Version restored'));
            await load();
            opts.reload();
          } catch (e) { showError(e); }
        } }, t('Restore')) : null,
      ))) : h('p', {}, t('No older versions. A version is kept each time the file is overwritten.')),
    );
  };
  await load();
  await modal({ title: t('Versions of "{name}"', { name: shownName(item.name) }), body, wide: true });
}

/** The person a share is with, by name; with the user name too when they differ (two people can share a name). */
const personName = (s) => (s.shareWithName && s.shareWithName !== s.shareWith ? `${s.shareWithName} (${s.shareWith})` : s.shareWith);

/**
 * Share: one dialog with two tabs. People: add people and groups, each with Can view / Can edit / Remove.
 * Link: public links (on/off, view or view and upload for folders, password, expiry, a label; more than one link per
 * item is kept as before). Every change is saved as it is made. `tab` opens the Link tab straight away.
 */
export async function shareDialog(item, reload, { tab = 'people' } = {}) {
  // Who is sharing, the administrator's rules for links (read each time: they may have changed since the page was
  // opened) and whether email is set up (the "Email people" box). The server enforces the rules; this only keeps the
  // dialog from offering what it would refuse.
  const [me, options] = await Promise.all([get('/api/me').catch(() => null), get('/api/auth/options').catch(() => ({}))]);
  const rules = me?.sharing ?? {};
  const mailOn = !!options.passwordReset;
  let shares = [];
  const people = () => shares.filter((s) => s.type !== 'link');
  const links = () => shares.filter((s) => s.type === 'link');
  const dayOf = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const endOf = (day) => new Date(`${day}T23:59:59`).toISOString();
  const latestDay = rules.maxExpiryDays ? dayOf(Date.now() + rules.maxExpiryDays * 86400000) : null;

  // ---- tabs
  const panels = { people: h('div', { class: 'share-panel', role: 'tabpanel', 'aria-labelledby': 'share-tab-people' }),
    link: h('div', { class: 'share-panel', role: 'tabpanel', 'aria-labelledby': 'share-tab-link' }) };
  const foot = h('div', { class: 'share-foot' });
  const tabButton = (key, label) => h('button', { type: 'button', role: 'tab', id: `share-tab-${key}`, onclick: () => show(key),
    onkeydown: (e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); show(key === 'people' ? 'link' : 'people', true); } } }, label);
  const tabs = h('div', { class: 'share-tabs', role: 'tablist', 'aria-label': t('Share') }, tabButton('people', t('People')), tabButton('link', t('Link')));
  function show(key, focus = false) {
    tab = key;
    for (const b of tabs.querySelectorAll('[role=tab]')) {
      const on = b.id === `share-tab-${key}`;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    }
    panels.people.hidden = key !== 'people';
    panels.link.hidden = key !== 'link';
    drawFoot();
  }

  // ---- people
  const datalist = h('datalist', { id: 'sharee-options' });
  const input = h('input', { type: 'text', list: 'sharee-options', placeholder: t('Add people or groups'), autocomplete: 'off', 'aria-label': t('Add people or groups') });
  const newPerm = h('select', { 'aria-label': t('Permission for people you add') }, h('option', { value: 'view' }, t('Can view')), h('option', { value: 'edit' }, t('Can edit')));
  const notify = h('input', { type: 'checkbox', checked: true });
  let timer;
  let asked = 0; // answers to what was typed before are dropped (a slow one used to replace the newer list)
  let suggestions = { users: [], groups: [] };
  input.addEventListener('input', () => {
    clearTimeout(timer);
    const mine = ++asked;
    timer = setTimeout(async () => {
      const found = await get(`/api/sharees?q=${encodeURIComponent(input.value.replace(/^group:/, ''))}`).catch(() => null);
      if (!found || mine !== asked) return;
      suggestions = found;
      datalist.replaceChildren(
        ...found.users.map((u) => h('option', { value: u.id }, u.displayName)),
        ...found.groups.map((g) => h('option', { value: `group:${g.id}` }, t('Group {name}', { name: g.id }))),
      );
    }, 200);
  });
  let adding = false;
  const add = async () => {
    let v = input.value.trim();
    if (!v || adding) return;
    // "Anna Meier" or "ANNA" work too: the person whose name or username it is (it had to be the exact username).
    const lower = v.toLowerCase();
    const match = suggestions.users.find((u) => u.id.toLowerCase() === lower) ?? suggestions.users.find((u) => u.displayName?.toLowerCase() === lower);
    if (match && !v.startsWith('group:')) v = match.id;
    // A group can be picked by its name alone when no person has that name.
    if (!v.startsWith('group:') && !match && suggestions.groups.some((g) => g.id.toLowerCase() === lower)) v = `group:${suggestions.groups.find((g) => g.id.toLowerCase() === lower).id}`;
    const isGroup = v.startsWith('group:');
    adding = true;
    try {
      await post(`/api/nodes/${item.id}/shares`, { type: isGroup ? 'group' : 'user', shareWith: isGroup ? v.slice(6) : v, canEdit: newPerm.value === 'edit',
        ...(mailOn && !notify.checked ? { notify: false } : {}) });
      input.value = '';
      await refresh();
      input.focus();
    } catch (e) { showError(e); } finally { adding = false; }
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });

  const permSelect = (s) => {
    const sel = h('select', { 'aria-label': t('Access for {name}', { name: s.type === 'group' ? s.shareWith : personName(s) }) },
      h('option', { value: 'view', selected: !s.canEdit }, t('Can view')), h('option', { value: 'edit', selected: s.canEdit }, t('Can edit')),
      h('option', { value: 'remove' }, t('Remove')));
    sel.addEventListener('change', async () => {
      sel.disabled = true;
      try {
        if (sel.value === 'remove') { await del(`/api/shares/${s.id}`); await refresh(); return; }
        await patch(`/api/shares/${s.id}`, { canEdit: sel.value === 'edit' });
        s.canEdit = sel.value === 'edit';
      } catch (err) { sel.value = s.canEdit ? 'edit' : 'view'; showError(err); }
      sel.disabled = false;
    });
    return h('span', { class: 'share-perm' }, sel, icon('chevronDown'));
  };
  const personRow = (s) => h('li', {},
    s.type === 'group' ? h('span', { class: 'avatar sm group-avatar', 'aria-hidden': 'true' }, icon('users'))
      : avatar({ id: s.shareWith, displayName: s.shareWithName || s.shareWith, avatar: s.shareWithAvatar }, 'sm'),
    h('span', { class: 'who grow' }, h('strong', { dir: 'auto' }, s.type === 'group' ? s.shareWith : (s.shareWithName || s.shareWith)),
      h('small', { dir: 'auto' }, s.type === 'group' ? t('Group') : s.shareWith)),
    permSelect(s));
  const drawPeople = () => panels.people.replaceChildren(
    h('div', { class: 'share-add' },
      h('label', { class: 'share-input' }, icon('userPlus'), input, datalist),
      h('span', { class: 'share-perm' }, newPerm, icon('chevronDown')),
      h('button', { type: 'button', class: 'btn primary', onclick: add }, t('Share'))),
    h('h3', { class: 'share-sub' }, t('People with access')),
    h('ul', { class: 'share-people' },
      me && h('li', {}, avatar(me, 'sm'), h('span', { class: 'who grow' }, h('strong', { dir: 'auto' }, me.displayName || me.id, h('span', { class: 'muted' }, ` (${t('you')})`)), h('small', {}, me.id)),
        h('span', { class: 'muted share-owner' }, t('Owner'))),
      ...people().map(personRow)),
    ...[!people().length && h('p', { class: 'muted share-none' }, t('Not shared with anyone yet.')),
      mailOn && h('label', { class: 'check share-notify' }, notify, t('Email people when I add them'))].filter(Boolean));

  // ---- links
  const createLink = async (btn) => {
    const settings = await newLinkSettings(rules);
    if (!settings) return false;
    if (btn) btn.disabled = true;
    try { await post(`/api/nodes/${item.id}/shares`, { type: 'link', ...settings }); await refresh(); return true; }
    catch (err) { showError(err); return false; } finally { if (btn) btn.disabled = false; }
  };
  const removeLinks = async (list) => {
    const many = list.length > 1;
    if (!(await confirmDialog(many ? t('Turn the links off?') : t('Delete link'), many ? t('People who have these links can no longer open them.') : t('People who have this link can no longer open it.'), many ? t('Turn off') : t('Delete'), true))) return false;
    await forEachItem(list, (s) => del(`/api/shares/${s.id}`));
    await refresh();
    return true;
  };
  const optionRow = (title, help, control) => h('div', { class: 'share-opt' }, h('div', { class: 'grow' }, h('strong', {}, title), h('small', {}, help)), control);

  const linkBlock = (s, many) => {
    const url = location.origin + s.url;
    const block = h('section', { class: 'link-block', 'aria-label': s.label || t('Public link') });
    // What anyone with the link can do: view; folders can also take uploads (unless the administrator turned that off).
    const access = item.isDir
      ? (() => {
          const sel = h('select', { 'aria-label': t('Anyone with the link can') },
            h('option', { value: 'view', selected: !s.canEdit }, t('View')),
            h('option', { value: 'upload', selected: s.canEdit, disabled: rules.uploadLinks === false && !s.canEdit }, t('View and upload')));
          sel.addEventListener('change', async () => {
            sel.disabled = true;
            try { await patch(`/api/shares/${s.id}`, { canEdit: sel.value === 'upload' }); s.canEdit = sel.value === 'upload'; drawFoot(); }
            catch (err) { sel.value = s.canEdit ? 'upload' : 'view'; showError(err); }
            sel.disabled = false;
          });
          return h('span', { class: 'share-perm' }, sel, icon('chevronDown'));
        })()
      : h('span', { class: 'muted' }, t('View'));

    // Password: a switch, then the field. Set → dots and "Change".
    const pwBox = h('div', { class: 'link-field' });
    const drawPassword = (editing) => {
      if (!editing && s.hasPassword) {
        pwBox.replaceChildren(icon('lock'), h('span', { class: 'dots grow', 'aria-label': t('Password set') }, '••••••••••'),
          h('button', { type: 'button', class: 'link-btn', onclick: () => drawPassword(true) }, t('Change')));
        return;
      }
      const pw = h('input', { type: 'password', autocomplete: 'new-password', minlength: 4, placeholder: t('At least 4 characters'), 'aria-label': t('Link password') });
      const save = h('button', { type: 'button', class: 'link-btn', disabled: true, onclick: async () => {
        save.disabled = true;
        try { await patch(`/api/shares/${s.id}`, { password: pw.value }); s.hasPassword = true; markPassword(); toast(t('Password set')); drawPassword(false); drawFoot(); }
        catch (err) { showError(err); save.disabled = false; }
      } }, t('Save'));
      pw.addEventListener('input', () => { save.disabled = pw.value.length < 4; });
      pw.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (!save.disabled) save.click(); } });
      pwBox.replaceChildren(icon('lock'), pw, save);
      if (editing) pw.focus();
    };
    let pwOn = s.hasPassword;
    const pwSwitch = switchControl(s.hasPassword, t('Password'), async (on) => {
      if (on) { pwOn = true; pwBox.hidden = false; drawPassword(true); return; }
      if (s.hasPassword) {
        await patch(`/api/shares/${s.id}`, { password: null });
        s.hasPassword = false;
        toast(t('Password removed'));
        drawFoot();
      }
      pwOn = false;
      pwBox.hidden = true;
    });
    // The switch says whether the link has a password. Where one is required it cannot be used: a link from before that
    // rule shows as off, with the field to set one under it (it used to show as on without having any).
    const markPassword = () => { if (rules.requirePassword) Object.assign(pwSwitch.querySelector('input'), { checked: s.hasPassword, disabled: true }); };
    markPassword();
    drawPassword(false);
    pwBox.hidden = !pwOn && !rules.requirePassword;

    // Expiry: a switch, then the day (the link stops at the end of it, in this browser's time zone).
    const date = h('input', { type: 'date', value: s.expiresAt ? dayOf(s.expiresAt) : '', min: dayOf(Date.now()), max: latestDay, 'aria-label': t('Expiry date') });
    date.addEventListener('change', async () => {
      const v = date.value;
      if (!v || v < dayOf(Date.now()) || (latestDay && v > latestDay)) return;
      try { await patch(`/api/shares/${s.id}`, { expiresAt: endOf(v) }); s.expiresAt = endOf(v); toast(t('Expiry updated')); drawFoot(); } catch (err) { showError(err); }
    });
    date.addEventListener('blur', () => {
      if (date.value && (date.value < dayOf(Date.now()) || (latestDay && date.value > latestDay))) {
        toast(t('Choose a date from today on'), 'error');
        date.value = s.expiresAt ? dayOf(s.expiresAt) : '';
      }
    });
    const dateBox = h('label', { class: 'link-field', hidden: !s.expiresAt }, icon('calendar'), date);
    const expirySwitch = switchControl(!!s.expiresAt, t('Expires'), async (on) => {
      if (on) {
        const v = latestDay ?? dayOf(Date.now() + 7 * 86400000);
        await patch(`/api/shares/${s.id}`, { expiresAt: endOf(v) });
        s.expiresAt = endOf(v);
        date.value = v;
        dateBox.hidden = false;
      } else {
        await patch(`/api/shares/${s.id}`, { expiresAt: null });
        s.expiresAt = null;
        dateBox.hidden = true;
        toast(t('The link no longer expires'));
      }
      drawFoot();
    });
    if (rules.maxExpiryDays) expirySwitch.querySelector('input').disabled = !!s.expiresAt;

    const label = h('input', { type: 'text', value: s.label || '', maxlength: 100, placeholder: t('Label (who it is for)'), 'aria-label': t('Link label'), dir: 'auto', onchange: async (e) => {
      await patch(`/api/shares/${s.id}`, { label: e.target.value.trim() }).then(() => { s.label = e.target.value.trim(); toast(t('Label saved')); }, showError);
    } });

    block.append(...[
      many && h('div', { class: 'link-label' }, label,
        h('button', { type: 'button', class: 'btn ghost danger', onclick: () => removeLinks([s]) }, icon('trash'), t('Delete'))),
      h('div', { class: 'link-url' }, icon('globe'), h('code', { dir: 'ltr', title: url }, url),
        h('button', { type: 'button', class: 'btn primary', onclick: () => copyText(url) }, icon('copy'), t('Copy'))),
      optionRow(t('Anyone with the link can'), item.isDir ? t('Folder links can also allow uploads.') : t('Open and download it.'), access),
      optionRow(t('Password'), rules.requirePassword ? t('Required on this server.') : t('Ask for a password before opening.'), pwSwitch),
      pwBox,
      optionRow(t('Expires'), rules.maxExpiryDays ? t('Required on this server: within {n} days.', { n: rules.maxExpiryDays }) : t('The link stops working after this day.'), expirySwitch),
      dateBox,
      !many && optionRow(t('Label'), t('Only you see it, in your list of links.'), label)].filter(Boolean));
    return block;
  };

  const drawLinks = () => {
    const list = links();
    if (rules.publicLinks === false) {
      panels.link.replaceChildren(h('p', { class: 'notice' }, icon('lock'), t('Public links are turned off on this server.')));
      return;
    }
    const on = list.length > 0;
    const head = h('div', { class: 'link-head' }, h('span', { class: 'link-badge' }, icon('link')),
      h('div', { class: 'grow' }, h('strong', {}, on ? t('Public link is on') : t('Public link is off')),
        h('small', {}, t('Anyone with the link can open it without an account.'))),
      switchControl(on, t('Public link'), async (want) => (want ? createLink() : removeLinks(links()))));
    panels.link.replaceChildren(head, ...list.map((s) => linkBlock(s, list.length > 1)),
      ...[on && h('button', { type: 'button', class: 'btn ghost share-another', onclick: (e) => createLink(e.currentTarget) }, icon('plus'), t('Add another link'))].filter(Boolean));
  };

  // ---- footer: a summary of the link (People), or Delete link (Link), and Done.
  function drawFoot() {
    const list = links();
    const done = h('button', { type: 'button', class: 'btn primary', onclick: (e) => e.currentTarget.closest('dialog').close('') }, t('Done'));
    if (tab === 'people') {
      const s = list[0];
      const summary = !s ? t('No public link')
        : [list.length > 1 ? t('{n} links', { n: list.length }) : t('Link on'), s.canEdit && t('uploads'), s.hasPassword && t('password'),
          s.expiresAt && t('expires {date}', { date: new Date(s.expiresAt).toLocaleDateString(locale(), { month: 'short', day: 'numeric' }) })].filter(Boolean).join(' · ');
      foot.replaceChildren(...[h('button', { type: 'button', class: 'link-btn share-summary', onclick: () => show('link', true) }, icon('link'), summary), h('div', { class: 'grow' }),
        s && h('button', { type: 'button', class: 'btn', onclick: () => copyText(location.origin + s.url) }, icon('copy'), t('Copy link')), done].filter(Boolean));
    } else {
      foot.replaceChildren(...[list.length === 1 && h('button', { type: 'button', class: 'btn ghost danger', onclick: () => removeLinks(list) }, icon('trash'), t('Delete link')),
        h('div', { class: 'grow' }), done].filter(Boolean));
    }
  }

  async function refresh() {
    shares = await get(`/api/nodes/${item.id}/shares`);
    drawPeople();
    drawLinks();
    drawFoot();
  }
  await refresh();
  show(tab);
  const title = h('span', { class: 'share-title' }, fileIcon(item), h('span', {}, t('Share "{name}"', { name: shownName(item.name) })));
  await modal({ title, body: h('div', { class: 'share-dialog' }, tabs, panels.people, panels.link, foot), buttons: [] });
  reload?.();
}

/**
 * What a new link needs before it is made, when the administrator requires it: a password and/or an expiry date
 * (at most the longest allowed, which is also the suggestion). Null when cancelled; {} when nothing is needed.
 */
async function newLinkSettings(rules) {
  if (!rules.requirePassword && !rules.maxExpiryDays) return {};
  const day = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const pw = rules.requirePassword && h('input', { type: 'password', autocomplete: 'new-password', minlength: 4, required: true });
  const latest = rules.maxExpiryDays ? day(Date.now() + rules.maxExpiryDays * 86400000) : null;
  const expiry = latest && h('input', { type: 'date', required: true, value: latest, min: day(Date.now()), max: latest });
  const ok = await modal({
    title: t('New link'),
    body: h('div', { class: 'form-grid one' },
      h('p', { class: 'muted' }, t('This server’s rules for links:')),
      pw && h('label', { class: 'field' }, h('span', {}, t('Password (4 characters or more)')), pw),
      expiry && h('label', { class: 'field' }, h('span', {}, t('Expires (within {n} days)', { n: rules.maxExpiryDays })), expiry)),
    buttons: [{ label: t('Cancel'), value: null }, { label: t('Create link'), value: 'ok', primary: true }],
  });
  if (ok !== 'ok') return null;
  return { ...(pw ? { password: pw.value } : {}), ...(expiry ? { expiresAt: new Date(`${expiry.value}T23:59:59`).toISOString() } : {}) };
}

// ---------------------------------------------------------------- views

/** The person opened a file in the viewer: it goes to the top of their Recent. Best effort (an older server answers 404). */
export function noteOpened(node) {
  if (node && !node.isDir) post(`/api/nodes/${node.id}/opened`).catch(() => {});
}

function openItem(item, siblings, opts) {
  if (item.isDir) return void navigate(`/files/${item.id}`);
  const files = siblings.filter((s) => !s.isDir);
  openViewer(files, Math.max(0, files.findIndex((f) => f.id === item.id)), {
    url: nodeUrl,
    opened: noteOpened,
    preview: (node) => (isOfficeFile(node) ? officePreviewUrl(node) : null),
    canEdit: (node) => opts.canModify(node) || node.owner === opts.me.id || opts.editable || !!node.canEdit,
    onSaved: opts.reload,
    share: (node) => (node.owner === opts.me.id ? () => shareDialog(node, opts.reload) : null),
    // The ⋯ menu: the file's actions without those already in the header (View, Download, Share). Those that change
    // the folder (rename, move, delete, leave) close the viewer first.
    menu: (node) => nodeActions(node, opts).filter((a) => a && !['eye', 'download', 'share'].includes(a.icon))
      .map((a) => (a === '-' || !['edit', 'move', 'trash', 'logout', 'copy'].includes(a.icon) ? a : { ...a, leaves: true }))
      .filter((a, i, all) => !(a === '-' && (i === 0 || i === all.length - 1))),
  });
}

export async function renderFolder(main, id, ctx, { refresh = false } = {}) {
  // Whether the address is (still) folder `folderId`'s. This function finishes late when the server is slow, and its
  // reload runs after uploads and other actions: by then the user may be somewhere else.
  const isOpen = (folderId) => {
    const { view, arg } = currentView();
    return view === 'files' && String(/^\d+$/.test(arg) ? arg : ctx.me.rootId) === String(folderId); // as app.js reads the address
  };
  const data = await get(`/api/nodes/${id}`);
  if (!data.node.isDir) {
    // Not when the user has gone on meanwhile: the late answer used to pull them back, into this file's folder.
    if (isOpen(id)) navigate(`/files/${data.node.parentId ?? ctx.me.rootId}`, { replace: true });
    return;
  }
  const canEdit = data.perm !== 'read';
  // Redraws this folder if it is still the one open. Uploads finish late: by then the user may have opened another
  // view (nothing to do) or come back to this folder (a fresh render of the current route).
  const reload = () => {
    if (!isOpen(id)) return;
    // Own actions (favorite, rename, delete, sort, Undo…) keep the scroll position and the focus, as live updates do.
    if (main.isConnected) return keepPlace(main, () => renderFolder(main, id, ctx, { refresh: true })).catch(showError);
    ctx.rerender();
  };
  const look = viewPrefs();
  const items = sortItems(data.children, look);
  const isOwnRoot = data.node.id === ctx.me.rootId;
  const here = { id: data.node.id, name: isOwnRoot ? t('My files') : data.node.name };
  // Every upload says where it went; when that folder is not the one on screen, the message offers to show it.
  // An upload that ends while items are ticked waits until the selection is done with (redrawing wiped it).
  const afterUpload = () => (list?.isConnected && list.hasSelection?.() ? ctx.refreshWhenFree?.() : reload());
  const uploadTo = (dest, items) => uploadAll(items, userUploadTarget(dest.id, ctx.me), afterUpload, {
    dest,
    isOnScreen: () => isOpen(dest.id),
    onShow: () => navigate(`/files/${dest.id}`),
  });
  const opts = {
    items, me: ctx.me, reload, editable: canEdit, folder: data.node, view: look.view, sort: look,
    onSort: (key) => { chooseSort(look, key); reload(); },
    canModify: () => canEdit,
    onOpen: (item) => openItem(item, items, opts),
    uploadInto: canEdit ? (folder, list) => uploadTo({ id: folder.id, name: folder.name }, list) : null,
    emptyText: canEdit ? t('Drop files here or use the Upload button') : t('This folder is empty'),
  };
  if (canEdit) opts.emptyAction = h('button', { class: 'btn primary', type: 'button', onclick: () => fileInput.click() }, icon('upload'), t('Upload files'));

  const fileInput = h('input', { type: 'file', multiple: true, hidden: true, onchange: (e) => { uploadTo(here, filesFromInput(e.target)); e.target.value = ''; } });
  const dirInput = h('input', { type: 'file', multiple: true, webkitdirectory: true, hidden: true, onchange: (e) => { uploadTo(here, filesFromInput(e.target)); e.target.value = ''; } });

  // Path. Inside a folder shared with you it starts at that folder: "Shared with you" leads back to the list.
  const path = data.breadcrumb;
  const last = path.length - 1;
  const sharedPath = path[0]?.id !== ctx.me.rootId;
  // Someone else's folder: the sidebar shows where it came from. (Only for the folder the address is at: a render
  // that ended after the user clicked on used to mark "Shared with you" on the page that followed.)
  if (sharedPath && isOpen(id)) ctx.markNav?.('shared-in');
  const crumbs = h('nav', { class: 'breadcrumb', 'aria-label': t('Folder path') },
    sharedPath && [h('a', { class: 'crumb', href: '/shared-in' }, t('Shared with you')), h('span', { class: 'sep' }, icon('right'))],
    path.map((c, i) => {
      const name = c.id === ctx.me.rootId ? t('My files') : c.name;
      const a = h('a', { class: 'crumb', href: `/files/${c.id}`, dir: 'auto', 'aria-current': i === last ? 'page' : null }, shownName(name));
      // Rows dragged onto a parent folder in the path move there (the only way "up" without the dialog).
      if (canEdit && i !== last) {
        a.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('application/x-cloudy')) { e.preventDefault(); a.classList.add('drop-target'); } });
        a.addEventListener('dragleave', () => a.classList.remove('drop-target'));
        a.addEventListener('drop', async (e) => {
          a.classList.remove('drop-target');
          const raw = e.dataTransfer.getData('application/x-cloudy');
          if (!raw) return;
          e.preventDefault();
          await moveByDrop(JSON.parse(raw), { id: c.id, name }, opts);
          reload();
        });
      }
      return [i ? h('span', { class: 'sep' }, icon('right')) : null, a];
    }));

  const current = SORTS.find(([k]) => k === look.key);
  const sortBtn = items.length > 1 && h('button', { class: 'btn ghost sort-btn', 'data-key': 'sort-menu', 'aria-haspopup': 'menu', title: t('Sort'), 'aria-label': t('Sort: {by}', { by: t(current[1]) }), onclick: (e) => showMenu(e.currentTarget, [
    ...SORTS.map(([k, label]) => ({ label: t(label), icon: k === look.key ? 'check' : 'blank', onclick: () => { if (k !== look.key) { chooseSort(look, k); reload(); } } })),
    '-',
    { label: t(current[2]), icon: look.desc ? 'blank' : 'check', onclick: () => { setDescending(false); reload(); } },
    { label: t(current[3]), icon: look.desc ? 'check' : 'blank', onclick: () => { setDescending(true); reload(); } },
  ]) }, icon('sort'), h('span', { class: 'btn-label' }, t(current[1])));
  const viewBtn = (v, label, ic) => h('button', { type: 'button', 'data-key': `view-${v}`, 'aria-pressed': String(look.view === v), 'aria-label': label, title: label,
    onclick: () => { if (look.view !== v) { setView(v); reload(); } } }, icon(ic));
  const viewSwitch = items.length > 0 && h('div', { class: 'seg', role: 'group', 'aria-label': t('View') }, viewBtn('list', t('List'), 'list'), viewBtn('grid', t('Grid'), 'grid'));

  const newMenu = () => [
    { label: t('New folder'), icon: 'folderPlus', onclick: () => newFolder(id, reload) },
    { label: t('New text file'), icon: 'filePlus', onclick: () => newTextFile(id, reload) },
  ];
  const uploadMenu = () => [
    { label: t('Upload files'), icon: 'upload', onclick: () => fileInput.click() },
    { label: t('Upload folder'), icon: 'folder', onclick: () => dirInput.click() },
  ];
  const toolbar = h('div', { class: 'toolbar' }, crumbs, h('div', { class: 'grow' }), sortBtn, viewSwitch,
    canEdit && h('button', { class: 'btn new-btn', 'aria-haspopup': 'menu', onclick: (e) => showMenu(e.currentTarget, newMenu()) }, icon('plus'), h('span', { class: 'btn-label' }, t('New'))),
    canEdit && h('button', { class: 'btn primary upload-btn', 'aria-haspopup': 'menu', onclick: (e) => showMenu(e.currentTarget, uploadMenu()) }, icon('upload'), h('span', { class: 'btn-label' }, t('Upload'))),
    // Phones: one "+" for both menus, so the toolbar fits one line.
    canEdit && h('button', { class: 'btn primary add-btn', 'aria-haspopup': 'menu', 'aria-label': t('Add'), onclick: (e) => showMenu(e.currentTarget, [...uploadMenu(), '-', ...newMenu()]) }, icon('plus')),
    fileInput, dirInput,
  );

  // Details panel (remembered per browser): the item in focus, else this folder.
  const above = path.length > 1 ? (path[last - 1].id === ctx.me.rootId ? t('My files') : shownName(path[last - 1].name)) : (sharedPath ? t('Shared with you') : '—');
  const panel = detailsPanel(ctx, opts, data.node, here, above, reload);
  opts.detailsOpen = () => panelShown;
  opts.onCurrent = (item, menu) => { if (panelShown) panel.show(item, menu); };
  let panelShown = false;
  try { panelShown = localStorage.getItem('cloudy-details') === '1'; } catch { /* storage unavailable */ }
  const panelBtn = h('button', { class: 'icon-btn details-btn', type: 'button', 'aria-pressed': String(panelShown), 'aria-label': t('Details'), title: t('Details'),
    onclick: () => {
      panelShown = !panelShown;
      try { localStorage.setItem('cloudy-details', panelShown ? '1' : '0'); } catch { /* storage unavailable */ }
      panelBtn.setAttribute('aria-pressed', String(panelShown));
      body.classList.toggle('with-details', panelShown);
      if (panelShown) panel.show(null);
    } }, icon('panel'));
  toolbar.append(panelBtn);

  // "Filter this folder": narrows the list by name as you type (only in this folder; Search looks everywhere).
  const was = typedFilter(refresh);
  const listFor = (typed) => {
    const text = typed.trim().toLocaleLowerCase();
    if (!text) return fileTable(opts);
    // A narrowed list is not the whole folder: "all shown selected" must not download the folder's ZIP.
    return fileTable({ ...opts, items: items.filter((i) => i.name.toLocaleLowerCase().includes(text)), folder: null, emptyText: t('Nothing here matches "{text}"', { text: typed.trim() }), emptyAction: null });
  };
  let list = listFor(was?.text ?? '');
  // (A folder that got small meanwhile keeps the box while something is typed in it.)
  const filterInput = (items.length > 8 || !!was?.text) && h('input', { type: 'search', placeholder: t('Filter this folder'), 'aria-label': t('Filter this folder'), value: was?.text ?? '', oninput: (e) => {
    const next = listFor(e.target.value);
    list.replaceWith(next);
    list = next;
  } });
  const filter = filterInput && h('label', { class: 'filter' }, icon('search'), filterInput);
  if (filter) toolbar.insertBefore(filter, sortBtn || viewSwitch || toolbar.querySelector('.new-btn'));
  const body = h('div', { class: `files-body${panelShown ? ' with-details' : ''}` }, h('div', { class: 'files-main' }, list), panel.el);
  if (panelShown) panel.show(null);
  // The path shows the folder's name as the page title; screen readers get it as the page's heading too.
  const view = h('section', { class: 'files-view' }, h('h1', { class: 'sr-only', dir: 'auto' }, shownName(here.name)), toolbar,
    !canEdit && h('p', { class: 'notice' }, icon('lock'), t('Shared with you as read-only')), body);
  // Files dragged in from the computer (drop.js): this folder, or the folder under the pointer.
  main.replaceChildren(view);
  // Only the folder that is on screen takes the drops (a late redraw of the folder before must not take them over).
  if (view.isConnected) {
    refocusFilter(filterInput, was);
    addTarget = canEdit ? { view, menu: () => [...uploadMenu(), '-', ...newMenu()] } : null;
    setDropTarget({ root: view, here, readOnly: !canEdit, upload: uploadTo });
    watchToolbar(toolbar);
  }
}

/**
 * The details panel beside a folder's list: a preview, the main actions, where the item is, who owns it, when it
 * changed, who it is shared with, and its versions. Cloudy keeps no activity log, so there is none.
 */
const longDate = (v) => new Date(v).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' });

function detailsPanel(ctx, opts, folder, here, above, reload) {
  const el = h('aside', { class: 'details', 'aria-label': t('Details') });
  let seq = 0;
  const row = (label, value) => h('div', { class: 'details-row' }, h('dt', {}, label), h('dd', { dir: 'auto' }, value));
  const show = (item, menu) => {
    const it = item || folder;
    const isFolderItself = !item;
    const mine = it.owner === ctx.me.id;
    const n = ++seq;
    const picture = !it.isDir && /^image\//.test(it.mime || '') && it.size > 0 && (ctx.me.thumbnails || it.size <= 20 * 1024 * 1024);
    const preview = h('div', { class: 'details-preview' }, picture
      // No thumbnail (an SVG, a broken picture): the file's icon.
      ? h('img', { src: ctx.me.thumbnails ? thumbUrl(it) : nodeUrl(it, true), alt: '', onerror: (e) => e.currentTarget.replaceWith(fileIcon(it)) })
      : fileIcon(it));
    const favBtn = h('button', { class: 'details-action', type: 'button', 'aria-pressed': String(!!it.favorite), onclick: async () => {
      try {
        await (it.favorite ? del : post)(`/api/nodes/${it.id}/favorite`);
        it.favorite = !it.favorite;
        favBtn.setAttribute('aria-pressed', String(it.favorite));
        if (!isFolderItself) reload();
      } catch (e) { showError(e); }
    } }, icon('star'), h('span', {}, t('Favorite')));
    const actions = h('div', { class: 'details-actions' },
      mine && !(isFolderItself && it.id === ctx.me.rootId) && h('button', { class: 'details-action', type: 'button', onclick: () => shareDialog(it, reload) }, icon('share'), h('span', {}, t('Share'))),
      h('button', { class: 'details-action', type: 'button', onclick: () => triggerDownload(nodeUrl(it, false), it.name + (it.isDir ? '.zip' : '')) }, icon('download'), h('span', {}, t('Download'))),
      !(isFolderItself && it.id === ctx.me.rootId) && favBtn,
      menu && h('button', { class: 'details-action', type: 'button', 'aria-haspopup': 'menu', onclick: (e) => showMenu(e.currentTarget, menu()) }, icon('more'), h('span', {}, t('More'))));
    const sharing = h('span', { class: 'muted' }, mine ? '…' : t('Shared with you'));
    const facts = h('dl', { class: 'details-facts' },
      row(t('Location'), isFolderItself ? above : shownName(here.name)),
      row(t('Owner'), mine ? t('You') : (it.ownerName || it.owner)),
      row(t('Modified'), longDate(it.mtime)),
      row(t('Size'), it.isDir && isFolderItself ? `${formatSize(it.size)} · ${opts.items.length === 1 ? t('1 item') : t('{n} items', { n: opts.items.length })}` : formatSize(it.size)),
      row(t('Sharing'), sharing));
    const versions = h('div', { class: 'details-versions' });
    el.replaceChildren(
      h('div', { class: 'details-head' }, h('h2', {}, t('Details')),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': t('Close details'), onclick: () => document.querySelector('.details-btn')?.click() }, icon('x'))),
      preview,
      h('h3', { class: 'details-name', dir: 'auto' }, isFolderItself && it.id === ctx.me.rootId ? t('My files') : shownName(it.name)),
      h('p', { class: 'details-type muted' }, it.isDir ? t('Folder') : `${typeName(it)} · ${formatSize(it.size)}`),
      actions, facts, versions);
    if (mine && !(isFolderItself && it.id === ctx.me.rootId)) {
      get(`/api/nodes/${it.id}/shares`).then((list) => {
        if (n !== seq) return;
        const people = list.filter((x) => x.type !== 'link').length;
        const links = list.filter((x) => x.type === 'link').length;
        const parts = [people && (people === 1 ? t('1 person or group') : t('{n} people or groups', { n: people })), links && (links === 1 ? t('1 link') : t('{n} links', { n: links }))].filter(Boolean);
        sharing.replaceChildren(parts.length ? parts.join(' · ') : t('Not shared'), ' · ',
          h('button', { class: 'link-btn', type: 'button', onclick: () => shareDialog(it, reload) }, parts.length ? t('Manage…') : t('Share…')));
        sharing.classList.remove('muted');
      }).catch(() => { if (n === seq) sharing.textContent = ''; });
    }
    if (!it.isDir) {
      get(`/api/nodes/${it.id}/versions`).then((list) => {
        if (n !== seq) return;
        const canRestore = opts.canModify(it);
        versions.replaceChildren(h('h3', {}, t('Versions')), h('ol', { class: 'details-vlist' },
          h('li', { class: 'now' }, h('span', { class: 'dot', 'aria-hidden': 'true' }), h('span', { class: 'v-text' }, h('strong', {}, t('Current')), h('small', {}, `${longDate(it.mtime)} · ${formatSize(it.size)}`))),
          list.map((v) => h('li', {}, h('span', { class: 'dot', 'aria-hidden': 'true' }), h('span', { class: 'v-text' }, h('span', {}, longDate(v.mtime)), h('small', {}, formatSize(v.size))),
            canRestore && h('button', { class: 'link-btn', type: 'button', onclick: async () => {
              try { await post(`/api/nodes/${it.id}/versions/${v.id}/restore`); toast(t('Version restored')); reload(); } catch (e) { showError(e); }
            } }, t('Restore'))))),
        !list.length && h('p', { class: 'muted small' }, t('Older versions appear here when the file is replaced.')));
      }).catch(() => {});
    }
  };
  return { el, show };
}

/** "JPEG image", "PDF document"…: what kind of file, in a word or two. */
function typeName(item) {
  const ext = (/\.([^.]+)$/.exec(item.name)?.[1] || '').toUpperCase();
  const m = item.mime || '';
  if (m.startsWith('image/')) return t('{ext} image', { ext: ext || 'Image' });
  if (m.startsWith('video/')) return t('{ext} video', { ext: ext || 'Video' });
  if (m.startsWith('audio/')) return t('{ext} audio', { ext: ext || 'Audio' });
  if (m === 'application/pdf') return t('PDF document');
  return ext ? t('{ext} file', { ext }) : t('File');
}

async function newTextFile(parentId, reload) {
  const name = await promptDialog(t('New text file'), t('File name'), 'Notes.md', t('Create'), { selectBase: true });
  if (!name) return;
  // Without an extension it would be a file the editor does not open: it becomes a .txt file. The same rule in the
  // apps: an extension is 1 to 10 characters after the last dot, no spaces ("v1.2 notes" has none, "Notes." neither).
  const base = name.replace(/\.+$/, '');
  const fileName = /\.[^.\s]{1,10}$/.test(base) ? base : `${base}.txt`;
  try {
    const node = await post(`/api/nodes/${parentId}/files`, { name: fileName, content: '' });
    await reload();
    openViewer([node], 0, { url: nodeUrl, canEdit: true, onSaved: reload });
  } catch (e) { showError(e); }
}

// The sidebar's "New": what the folder on screen offers (when the user may add to it), else the same into My files.
let addTarget = null;
export function addMenu(ctx) {
  if (addTarget?.view.isConnected) return addTarget.menu();
  const root = ctx.me.rootId;
  const here = { id: root, name: t('My files') };
  const onRoot = () => currentView().view === 'files' && (!currentView().arg || String(currentView().arg) === String(root));
  const reload = () => { if (onRoot()) ctx.rerender(); };
  const pick = (folder) => {
    const input = h('input', { type: 'file', multiple: true, hidden: true, webkitdirectory: folder || null, onchange: () => {
      uploadAll(filesFromInput(input), userUploadTarget(root, ctx.me), reload, { dest: here, isOnScreen: onRoot, onShow: () => navigate(`/files/${root}`) });
      input.remove();
    }, oncancel: () => input.remove() });
    document.body.append(input);
    input.click();
  };
  return [
    { label: t('Upload files'), icon: 'upload', onclick: () => pick(false) },
    { label: t('Upload folder'), icon: 'folder', onclick: () => pick(true) },
    '-',
    { label: t('New folder'), icon: 'folderPlus', onclick: () => newFolder(root, reload) },
    { label: t('New text file'), icon: 'filePlus', onclick: () => newTextFile(root, reload) },
  ];
}

async function newFolder(parentId, reload) {
  // A name that is refused keeps the dialog open with the reason, instead of closing it and losing what was typed.
  const input = h('input', { type: 'text', required: true, value: t('New folder'), 'aria-label': t('Folder name') });
  const error = h('p', { class: 'error', role: 'alert' });
  const done = await modal({
    title: t('New folder'),
    body: h('div', {}, h('label', { class: 'field' }, h('span', {}, t('Folder name')), input), error),
    buttons: [{ label: t('Cancel'), value: null }, { label: t('Create'), value: 'ok', primary: true }],
    onSubmit: async () => {
      const name = input.value.trim();
      if (!name) return false;
      try {
        await post(`/api/nodes/${parentId}/folders`, { name });
        return true;
      } catch (e) {
        error.textContent = t(e.message);
        input.select();
        return false;
      }
    },
  });
  if (done) reload();
}

export function attachDropZone(el, onFiles) {
  let depth = 0;
  el.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault(); // these files are ours: the page-wide strip (drop.js) stays away
    depth++;
    el.classList.add('dragging');
  });
  el.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; el.classList.remove('dragging'); } });
  el.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
  el.addEventListener('drop', async (e) => {
    depth = 0;
    el.classList.remove('dragging');
    // A folder row inside already took the files (it calls preventDefault).
    if (!e.dataTransfer.types.includes('Files') || e.defaultPrevented) return;
    e.preventDefault();
    onFiles(await filesFromDrop(e.dataTransfer));
  });
}

async function listView(main, ctx, { title, iconName, items, emptyText, extraColumn, canModify, note, tabs, showInFolder = true, recent = false, tools = null }) {
  const opts = {
    items, me: ctx.me, extraColumn, emptyText, emptyIcon: iconName, showInFolder, moveTargets: false, recent,
    canModify: canModify || ((i) => i.owner === ctx.me.id),
    reload: () => ctx.rerender(),
    onOpen: (item) => openItem(item, items, opts),
  };
  const toolbar = h('div', { class: 'toolbar' }, h('h1', { class: 'view-title' }, icon(iconName), h('span', { dir: 'auto', class: 'title-text' }, title)),
    tools && h('div', { class: 'grow' }), tools);
  main.replaceChildren(h('section', { class: 'files-view' }, toolbar, tabs, note && h('p', { class: 'muted small' }, note), fileTable(opts)));
  if (toolbar.isConnected) watchToolbar(toolbar);
}

// ---------------------------------------------------------------- home

/** Today, Yesterday, Earlier this week, Earlier: Home's headings between the recent files. */
function dayGroup(value) {
  const d = new Date(value);
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const days = Math.floor((start - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000);
  if (days <= 0) return t('Today');
  if (days === 1) return t('Yesterday');
  if (days < 7) return t('Earlier this week');
  return t('Earlier');
}

const itemsText = (n) => (n === 1 ? t('1 item') : t('{n} items', { n: n.toLocaleString(locale()) }));
/** Where an item is, as the user sees it: their own top folder is "My files". */
// Whose it is comes from the owner: `shared` means "has shares" (the share badge), which /api/home used to overwrite.
const placeText = (item, me) => (item.location ? shownName(item.location.split('/').slice(-2).join(' / '))
  : (item.fromOthers ?? item.owner !== me.id) ? t('Shared with you') : t('My files'));
/** Home's Location cell: a link to the item's folder, plain text for someone else's item shared on its own (its folder is not open to you). */
const placeCell = (item, me) => (item.parentVisible === false || (item.owner !== me.id && !item.location)
  ? h('span', { class: 'place', dir: 'auto' }, placeText(item, me))
  : h('a', { class: 'place', href: `/files/${item.parentId}`, dir: 'auto' }, placeText(item, me)));

/**
 * Home: places to go back to (the top folders), the files changed lately, uploads still running and the favorites.
 * No dashboard: each block leads to its full page.
 */
export async function renderHome(main, ctx) {
  const data = await get('/api/home');
  const head = (title, link, label) => h('div', { class: 'home-head' }, h('h2', {}, title), link && h('a', { href: link }, label));

  const quick = data.folders.length > 0 && h('section', { class: 'home-block', 'aria-labelledby': 'home-quick' },
    h('div', { class: 'home-head' }, h('h2', { id: 'home-quick' }, t('Quick access')), h('a', { href: '/files' }, t('My files'))),
    h('div', { class: 'quick' }, data.folders.map((f) => h('a', { class: 'quick-card', href: `/files/${f.id}` },
      fileIcon(f), h('span', { class: 'quick-text' }, h('strong', { dir: 'auto' }, shownName(f.name)), h('small', {}, itemsText(f.items)))))));

  const items = data.recent;
  const opts = {
    items, me: ctx.me, emptyText: t('Files you add or change show up here'), emptyIcon: 'clock', showInFolder: true, moveTargets: false, recent: true,
    canModify: (i) => i.owner === ctx.me.id,
    reload: () => ctx.rerender(),
    onOpen: (item) => openItem(item, items, opts),
    groupOf: (i) => dayGroup(i.recentAt ?? i.mtime),
    extraColumn: { title: t('Location'), text: (i) => placeText(i, ctx.me), render: (i) => placeCell(i, ctx.me) },
  };
  const recent = h('section', { class: 'home-block home-recent', 'aria-labelledby': 'home-recent' },
    h('div', { class: 'home-head' }, h('h2', { id: 'home-recent' }, t('Recent files')), items.length > 0 && h('a', { href: '/recent' }, t('See all'))),
    fileTable(opts));

  // Uploads still going (the card goes when nothing is uploading; the top bar's ring opens the full list).
  const upBar = h('progress', { max: 100, value: 0 });
  const upText = h('small', { class: 'muted' });
  const upName = h('strong', {});
  const uploads = h('section', { class: 'card home-card home-uploads', hidden: true, 'aria-labelledby': 'home-up' },
    h('div', { class: 'home-head' }, h('h2', { id: 'home-up' }, t('Uploading')), h('button', { class: 'link-btn', type: 'button', onclick: () => showTransfers(true) }, t('Show all'))),
    h('div', { class: 'home-up' }, h('span', { class: 'tr-ring', 'aria-hidden': 'true' }, icon('upload')), h('div', { class: 'home-up-text' }, upName, upBar, upText)));
  let gone = false;
  const watch = (st) => {
    if (!uploads.isConnected) { gone = true; stop?.(); return; }
    uploads.hidden = !st.active;
    if (!st.active) return;
    const pct = st.total ? Math.round((st.sent / st.total) * 100) : 0;
    upName.textContent = st.active === 1 ? t('1 file to go') : t('{n} files to go', { n: st.active.toLocaleString(locale()) });
    upBar.value = pct;
    upText.textContent = t('{sent} of {total}', { sent: formatSize(st.sent), total: formatSize(st.total) });
  };

  const favorites = h('section', { class: 'card home-card', 'aria-labelledby': 'home-fav' },
    head(h('span', { id: 'home-fav' }, t('Favorites')), data.favorites.length > 0 && '/favorites', t('See all')),
    data.favorites.length
      ? h('ul', { class: 'home-list' }, data.favorites.map((f) => h('li', {},
        h('a', { href: f.isDir ? `/files/${f.id}` : `/files/${f.parentId}`, onclick: (e) => { if (!f.isDir) { e.preventDefault(); openItem(f, data.favorites, opts); } } },
          fileIcon(f), h('span', { class: 'quick-text' }, h('strong', { dir: 'auto' }, shownName(f.name)),
            h('small', { dir: 'auto' }, f.isDir ? `${placeText(f, ctx.me)} · ${itemsText(f.items)}` : `${placeText(f, ctx.me)} · ${formatSize(f.size)}`))))))
      : h('p', { class: 'muted small' }, t('Mark files with the star to find them here')));

  main.replaceChildren(h('section', { class: 'files-view home-view' },
    h('div', { class: 'toolbar' }, h('h1', { class: 'view-title' }, h('span', { class: 'title-text' }, t('Home')))),
    h('div', { class: 'home-grid' },
      h('div', { class: 'home-main' }, quick, recent),
      h('aside', { class: 'home-side', 'aria-label': t('More') }, uploads, favorites))));
  // Watched while the card is on the page (a later page, or a fresh draw of this one, ends it).
  let stop = null;
  stop = watchTransfers(watch);
  if (gone) stop();
}

export async function renderRecent(main, ctx) {
  const items = await get('/api/recent');
  await listView(main, ctx, { title: t('Recent'), iconName: 'clock', items, emptyText: t('Files you open, add or change show up here'),
    note: items.length >= 100 ? t('The {n} most recent files.', { n: items.length }) : null, recent: true,
    tools: items.length > 0 && h('button', { class: 'btn ghost', onclick: () => clearRecent(() => ctx.rerender()) }, icon('x'), t('Clear Recent')) });
}

export async function renderFavorites(main, ctx) {
  await listView(main, ctx, { title: t('Favorites'), iconName: 'star', items: await get('/api/favorites'), emptyText: t('Mark files with the star to find them here') });
}

/** The Shared page's two tabs: what others shared with you, and what you shared. */
function sharedTabs(current) {
  const tab = (view, label) => h('a', { class: 'tab', href: `/${view}`, 'aria-current': view === current ? 'page' : null }, label);
  return h('nav', { class: 'tabs', 'aria-label': t('Shared') }, tab('shared-in', t('With you')), tab('shared-out', t('By you')), tab('shared-links', t('Links')));
}

export async function renderSharedIn(main, ctx) {
  await listView(main, ctx, {
    title: t('Shared'), iconName: 'users', tabs: sharedTabs('shared-in'), items: await get('/api/shares/incoming'), emptyText: t('Nothing has been shared with you yet'),
    canModify: () => false,
    showInFolder: false, // each is shared on its own: its folder is the owner's
    extraColumn: {
      title: t('Shared by'),
      render: (i) => h('span', {}, avatar({ id: i.owner, displayName: i.ownerName, avatar: i.ownerAvatar }, 'xs'), h('span', { dir: 'auto' }, i.ownerName),
        i.canEdit ? [' ', h('span', { class: 'pill' }, t('can edit'))] : null),
      text: (i) => i.ownerName + (i.canEdit ? ` (${t('can edit')})` : ''),
    },
  });
}

export async function renderSharedOut(main, ctx) {
  const shares = await get('/api/shares/outgoing');
  const byNode = new Map();
  // People and groups; public links have their own tab.
  for (const s of shares.filter((x) => x.type !== 'link')) {
    const entry = byNode.get(s.node.id) || { ...s.node, targets: [] };
    entry.targets.push(s.type === 'group' ? t('group {name}', { name: s.shareWith }) : personName(s));
    byNode.set(s.node.id, entry);
  }
  await listView(main, ctx, {
    title: t('Shared'), iconName: 'share', tabs: sharedTabs('shared-out'), items: [...byNode.values()], emptyText: t('You have not shared anything yet'),
    extraColumn: { title: t('Shared with'), render: (i) => h('span', { class: 'targets' }, i.targets.join(', ')) },
  });
}

/**
 * Shared › Links: every public link, what anyone with it can do, whether it has a password and when it ends. An
 * expired link stops working but stays listed, so it can get a new date or be deleted.
 */
export async function renderSharedLinks(main, ctx, { refresh = false } = {}) {
  const links = (await get('/api/shares/outgoing')).filter((s) => s.type === 'link');
  const now = Date.now();
  const day = (v) => new Date(v).toLocaleDateString(locale(), { month: 'short', day: 'numeric', year: 'numeric' });
  const shortDay = (v) => new Date(v).toLocaleDateString(locale(), { month: 'short', day: 'numeric' });
  const reload = () => ctx.rerender();
  // Opens like everywhere else: Office documents as a preview, text files to edit (links are to the user's own files).
  const open = (n) => openItem(n, [n], { me: ctx.me, canModify: (i) => i.owner === ctx.me.id, reload, showInFolder: true });
  const rowOf = (s) => {
    const n = s.node;
    const expired = s.expiresAt && new Date(s.expiresAt).getTime() <= now;
    const menu = () => [
      { label: t('Copy link'), icon: 'copy', onclick: () => copyText(location.origin + s.url) },
      { label: t('Edit link'), icon: 'edit', onclick: () => shareDialog(n, reload, { tab: 'link' }) },
      { label: n.isDir ? t('Open') : t('View'), icon: n.isDir ? 'folder' : 'eye', onclick: () => open(n) },
      '-',
      { label: t('Delete link'), icon: 'trash', danger: true, onclick: async () => {
        if (!(await confirmDialog(t('Delete link'), t('People who have this link can no longer open "{name}".', { name: shownName(n.name) }), t('Delete link'), true))) return;
        try { await del(`/api/shares/${s.id}`); toast(t('Link deleted')); reload(); } catch (e) { showError(e); }
      } },
    ];
    return h('tr', { class: `plink-row${expired ? ' expired' : ''}`, 'data-name': n.name.toLocaleLowerCase() },
      h('td', { class: 'col-name' }, h('div', { class: 'name-cell' }, fileIcon(n),
        h('div', { class: 'name-lines' }, h('button', { class: 'name link-name', type: 'button', dir: 'auto', onclick: () => open(n) }, shownName(n.name)),
          h('span', { class: 'row-meta-sub', dir: 'auto' }, [shownName(n.location) || t('My files'), s.label].filter(Boolean).join(' · ')),
          // Phones have no room for the columns: the same facts on one line.
          h('span', { class: 'row-meta-sub phone-only' }, [n.isDir && s.canEdit ? t('View and upload') : t('View'), s.hasPassword && t('Password'),
            !s.expiresAt ? '' : expired ? t('Expired {date}', { date: shortDay(s.expiresAt) }) : t('Until {date}', { date: shortDay(s.expiresAt) })].filter(Boolean).join(' · '))))),
      h('td', { class: 'col-can' }, n.isDir && s.canEdit ? [icon('upload'), t('View and upload')] : [icon('eye'), t('View')]),
      h('td', { class: 'col-pw' }, s.hasPassword ? [icon('lock'), t('Password')] : h('span', { class: 'muted' }, t('None'))),
      h('td', { class: 'col-exp' }, !s.expiresAt ? h('span', { class: 'muted' }, t('Never'))
        : expired ? h('span', { class: 'chip danger' }, icon('clock'), t('Expired {date}', { date: shortDay(s.expiresAt) })) : day(s.expiresAt)),
      h('td', { class: 'col-copy' }, h('button', { class: 'btn small-btn', type: 'button', onclick: () => copyText(location.origin + s.url) }, icon('copy'), t('Copy link'))),
      h('td', { class: 'col-actions' }, h('button', { class: 'icon-btn', type: 'button', 'aria-haspopup': 'menu', 'aria-label': t('Actions for {name}', { name: shownName(n.name) }),
        onclick: (e) => showMenu(e.currentTarget, menu()) }, icon('more'))));
  };
  const tbody = h('tbody', {}, links.map(rowOf));
  const none = h('p', { class: 'muted small', hidden: true }, t('No link matches that name.'));
  const narrow = (typed) => {
    const text = typed.trim().toLocaleLowerCase();
    let shown = 0;
    for (const tr of tbody.children) { tr.hidden = !!text && !tr.dataset.name.includes(text); if (!tr.hidden) shown++; }
    none.hidden = shown > 0;
  };
  const was = typedFilter(refresh);
  const filterInput = links.length > 0 && h('input', { type: 'search', placeholder: t('Filter by name'), 'aria-label': t('Filter by name'), value: was?.text ?? '', oninput: (e) => narrow(e.target.value) });
  if (was?.text && filterInput) narrow(was.text);
  const filter = filterInput && h('label', { class: 'filter' }, icon('search'), filterInput);
  const body = links.length
    ? [h('div', { class: 'toolbar sub' }, filter),
      h('table', { class: 'file-table links-table' },
        h('thead', {}, h('tr', {}, h('th', { class: 'col-name' }, t('Name')), h('th', { class: 'col-can' }, t('Anyone with the link can')),
          h('th', { class: 'col-pw' }, t('Password')), h('th', { class: 'col-exp' }, t('Expires')), h('th', { class: 'col-copy' }, h('span', { class: 'sr-only' }, t('Copy link'))),
          h('th', { class: 'col-actions' }, h('span', { class: 'sr-only' }, t('Actions'))))),
        tbody),
      none,
      links.some((s) => s.expiresAt && new Date(s.expiresAt).getTime() <= now) && h('p', { class: 'notice' }, icon('info'), t('An expired link stops working but stays here, so you can give it a new date or delete it.'))]
    : h('div', { class: 'empty' }, icon('link'), h('p', {}, t('No links yet')), h('p', { class: 'muted' }, t('Create a link from a file\'s Share menu to let anyone with it open the file.')));
  const toolbar = h('div', { class: 'toolbar' }, h('h1', { class: 'view-title' }, h('span', { class: 'title-text' }, t('Shared'))));
  main.replaceChildren(h('section', { class: 'files-view links-view' }, toolbar, sharedTabs('shared-links'), body));
  refocusFilter(filterInput, was);
}

/** What kind of file an item is, for the Search page's type filter. */
const DOC_EXT = /\.(pdf|docx?|odt|rtf|txt|md|xlsx?|ods|csv|pptx?|odp|key|pages|numbers)$/i;
function searchKind(item) {
  if (item.isDir) return 'folder';
  const m = item.mime || '';
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  if (m === 'application/pdf' || m.startsWith('text/') || /officedocument|opendocument|msword|ms-excel|ms-powerpoint/.test(m) || DOC_EXT.test(item.name)) return 'document';
  return 'other';
}

// The Search page's filters, kept while the user searches again (a new search keeps "Images only").
const searchFilters = { kind: 'all', when: 'any', where: 'all' };

/**
 * Search: the server finds names (up to 200); the type, Modified and Location filters narrow those in the page, so
 * changing a filter asks the server nothing. The matched part of each name is marked.
 */
export async function renderSearch(main, ctx, query) {
  const items = query ? await get(`/api/search?q=${encodeURIComponent(query)}`) : [];
  const filters = searchFilters;
  const KINDS = [['all', t('All types'), 'check'], ['folder', t('Folders'), 'folder'], ['document', t('Documents'), 'file'],
    ['image', t('Images'), 'image'], ['video', t('Videos'), 'video'], ['audio', t('Audio'), 'audio']];
  const since = (when) => {
    const d = new Date(); d.setHours(0, 0, 0, 0);
    if (when === 'today') return d.getTime();
    if (when === 'week') return d.getTime() - 6 * 86400000;
    if (when === 'month') return d.getTime() - 29 * 86400000;
    if (when === 'year') return new Date(d.getFullYear(), 0, 1).getTime();
    return 0;
  };
  const shown = () => items.filter((i) => (filters.kind === 'all' || searchKind(i) === filters.kind)
    && new Date(i.mtime).getTime() >= since(filters.when)
    && (filters.where === 'all' || (filters.where === 'mine') === (i.owner === ctx.me.id)));

  // "My files / Work" for one's own; "Shared by Priya / Plans" for others'.
  const placeOf = (i) => {
    const path = shownName(i.path || '/').split('/').filter(Boolean);
    if (i.owner === ctx.me.id) return [t('My files'), ...path].slice(-3).join(' / ');
    return [t('Shared by {name}', { name: i.ownerName || i.owner }), ...path.slice(-2)].join(' / ');
  };
  const extraColumn = {
    title: t('Location'),
    text: placeOf,
    render: (i) => {
      const inner = [icon(i.owner === ctx.me.id ? 'folder' : 'users'), h('span', { dir: 'auto' }, placeOf(i))];
      // An item shared on its own: its folder is the owner's, so the location is no link.
      return i.parentVisible === false ? h('span', { class: 'place' }, inner) : h('a', { class: 'place', href: `/files/${i.parentId}` }, inner);
    },
  };
  const opts = {
    me: ctx.me, extraColumn, emptyIcon: 'search', showInFolder: true, moveTargets: false, mark: query,
    canModify: (i) => i.owner === ctx.me.id,
    reload: () => ctx.rerender(),
  };

  const count = h('span', { class: 'count' });
  const slot = h('div', {});
  const kinds = h('div', { class: 'chips', role: 'group', 'aria-label': t('Type') }, KINDS.map(([k, label, ic]) =>
    h('button', { type: 'button', class: 'chip-btn', 'data-kind': k, 'aria-pressed': 'false', onclick: () => { filters.kind = k; draw(); } }, icon(ic), label)));
  const draw = () => {
    const list = shown();
    count.textContent = !query || !list.length ? '' : list.length === 1 ? t('1 result') : t('{n} results', { n: list.length });
    for (const b of kinds.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.kind === filters.kind));
    foot.hidden = !query || list.length === 0;
    if (query && list.length === 0) {
      // Nothing matches: say what search covers, and offer a way out when a filter is narrowing it.
      const filtered = filters.kind !== 'all' || filters.when !== 'any' || filters.where !== 'all';
      slot.replaceChildren(h('div', { class: 'empty search-empty', role: 'status' },
        h('span', { class: 'empty-disc', 'aria-hidden': 'true' }, icon('searchX')),
        h('h2', { dir: 'auto' }, t('No results for “{query}”', { query })),
        h('p', {}, t('Check the spelling, try part of the name, or remove a filter. Search looks at file and folder names, not the text inside files.')),
        filtered && h('button', { class: 'btn', type: 'button', onclick: () => {
          Object.assign(filters, { kind: 'all', when: 'any', where: 'all' });
          for (const s of bar.querySelectorAll('select')) s.value = filters[s.name];
          draw();
        } }, icon('x'), t('Clear filters'))));
      return;
    }
    const o = { ...opts, items: list, emptyText: t('Type a name in the search box above') };
    o.onOpen = (item) => openItem(item, list, o);
    slot.replaceChildren(fileTable(o));
  };
  const pick = (key, label, options) => h('label', { class: 'chip-select' }, icon(key === 'when' ? 'clock' : 'folder'), h('span', { class: 'sr-only' }, label),
    h('select', { name: key, onchange: (e) => { filters[key] = e.target.value; draw(); } },
      options.map(([v, text]) => h('option', { value: v, selected: filters[key] === v }, text))), icon('chevronDown'));
  // The filters stay on screen when nothing matches, so a filter that hides everything can be seen and undone.
  const bar = query && h('div', { class: 'search-filters' }, kinds,
    pick('when', t('Modified'), [['any', t('Modified: Any time')], ['today', t('Modified: Today')], ['week', t('Modified: Last 7 days')], ['month', t('Modified: Last 30 days')], ['year', t('Modified: This year')]]),
    pick('where', t('Location'), [['all', t('Everywhere')], ['mine', t('In my files')], ['shared', t('Shared with you')]]));
  const toolbar = h('div', { class: 'toolbar' }, h('h1', { class: 'view-title' },
    h('span', { dir: 'auto', class: 'title-text' }, query ? t('Results for “{query}”', { query }) : t('Search')), count));
  // The server answers at most 200 matches: when that many come back, say there may be more.
  const more = items.length >= 200 && h('p', { class: 'muted small' }, t('Showing the first {n} matches. Type more of the name to narrow it down.', { n: items.length }));
  const foot = h('p', { class: 'search-foot', hidden: true }, icon('info'), t('Search looks at file and folder names. Text inside documents is not searched.'));
  main.replaceChildren(h('section', { class: 'files-view search-view' }, toolbar, bar, more, slot, foot));
  draw();
  if (toolbar.isConnected) watchToolbar(toolbar);
}

export async function renderTrash(main, ctx) {
  const items = await get('/api/trash');
  const reload = () => renderTrash(main, ctx).catch(showError);

  // Some items at once: tick them (a click on a row ticks it too; phones show the boxes once one is ticked),
  // then restore or delete them from the bar.
  const selected = new Set();
  const rowOf = new Map(); // id → { tr, box }
  const bar = h('div', { class: 'selection-bar', hidden: true });
  const allBox = h('input', { type: 'checkbox', 'aria-label': t('Select all') });
  let table;
  const setSelected = (it, on) => {
    on ? selected.add(it.id) : selected.delete(it.id);
    const r = rowOf.get(it.id);
    if (r) { r.box.checked = on; r.tr.classList.toggle('selected', on); }
  };
  // As in the file lists: the bar's buttons are made once (rebuilt on every tick, a button pressed by keyboard lost
  // the focus), and "3 selected" is read out from a region that is there before the first tick.
  const chosen = () => items.filter((it) => selected.has(it.id));
  const count = h('span', {});
  const said = h('span', { class: 'sr-only', role: 'status', 'aria-live': 'polite' });
  bar.append(
    h('button', { class: 'icon-btn', 'aria-label': t('Clear selection'), title: t('Clear selection'), onclick: () => {
      for (const it of chosen()) setSelected(it, false);
      updateBar();
      allBox.focus({ preventScroll: true }); // the bar is gone: the keyboard continues at the table
    } }, icon('x')),
    count,
    h('button', { class: 'btn ghost', onclick: whileBusy(bar, async () => {
      const restored = (await forEachItem(chosen(), (it) => post(`/api/trash/${it.id}/restore`))).length;
      if (restored) toast(t('{n} item(s) restored', { n: restored }));
      reload();
    }) }, icon('restore'), t('Restore')),
    h('button', { class: 'btn ghost danger', onclick: whileBusy(bar, async () => {
      const list = chosen();
      if (!(await confirmDialog(t('Delete permanently'), t('{n} item(s) will be deleted forever.', { n: list.length }), t('Delete'), true))) return;
      await forEachItem(list, (it) => del(`/api/trash/${it.id}`));
      reload();
    }) }, icon('trash'), t('Delete permanently')));
  const updateBar = () => {
    bar.hidden = selected.size === 0;
    table?.classList.toggle('selecting', selected.size > 0);
    allBox.checked = selected.size > 0 && selected.size === items.length;
    count.textContent = t('{n} selected', { n: selected.size });
    said.textContent = selected.size ? count.textContent : '';
  };
  allBox.addEventListener('change', () => {
    for (const it of items) setSelected(it, allBox.checked);
    updateBar();
  });

  // How long each item stays: the Limits setting counted from the day it was deleted; a week or less is marked.
  const keepDays = ctx.me?.trashDays ?? 30;
  const daysLeft = (it) => Math.max(0, Math.ceil((new Date(it.deletedAt).getTime() + keepDays * 86400000 - Date.now()) / 86400000));
  // originalPath is the item's own path ("/Invoices/Invoice 8.pdf"): its folder is everything before the name.
  const fromText = (it) => t('From {place}', { place: [t('My files'), ...shownName(it.originalPath).split('/').filter(Boolean).slice(0, -1)].slice(-3).join(' / ') });
  const restoreOne = async (it) => {
    await post(`/api/trash/${it.id}/restore`).then((r) => toast(r.name !== it.name ? t('Restored as "{name}"', { name: shownName(r.name) }) : t('"{name}" restored', { name: shownName(it.name) }),
      'info', { label: t('Show'), onclick: () => navigate(`/files/${r.parentId}`) }), showError);
    reload();
  };
  const deleteOne = async (it) => {
    if (await confirmDialog(t('Delete permanently'), t('"{name}" will be deleted forever.', { name: shownName(it.name) }), t('Delete'), true)) { await del(`/api/trash/${it.id}`).catch(showError); reload(); }
  };

  const rows = items.map((it) => {
    const box = h('input', { type: 'checkbox', 'aria-label': t('Select {name}', { name: shownName(it.name) }), onclick: (e) => e.stopPropagation(), onchange: (e) => {
      setSelected(it, e.target.checked);
      updateBar();
    } });
    const left = daysLeft(it);
    const leftText = left === 0 ? t('Today') : left === 1 ? t('1 day') : t('{n} days', { n: left });
    const tr = h('tr', { class: 'file-row', onclick: (e) => {
      if (e.target.closest('button')) return;
      setSelected(it, !selected.has(it.id));
      updateBar();
    } },
      h('td', { class: 'col-check' }, box),
      h('td', { class: 'col-name' }, h('div', { class: 'name-cell' }, fileIcon(it),
        h('div', { class: 'name-lines' }, h('span', { class: 'name', dir: 'auto' }, shownName(it.name)),
          h('span', { class: 'row-meta-sub', dir: 'auto' }, fromText(it)),
          // Phones have no Deleted / days-left columns: the days left go under the name there.
          h('span', { class: `row-meta-sub phone-only${left <= 7 ? ' soon' : ''}` }, t('Deleted for good in {left}', { left: leftText }))))),
      h('td', { class: 'col-date', title: fullDate(it.deletedAt) }, formatDate(it.deletedAt)),
      h('td', { class: `col-left${left <= 7 ? ' soon' : ''}` }, left <= 7 && icon('clock'), leftText),
      h('td', { class: 'col-size' }, it.isDir ? '' : formatSize(it.size)),
      h('td', { class: 'col-actions nowrap' },
        h('button', { class: 'btn ghost', onclick: (e) => { e.currentTarget.disabled = true; restoreOne(it); } }, icon('restore'), h('span', { class: 'btn-label' }, t('Restore'))),
        h('button', { class: 'icon-btn', 'aria-haspopup': 'menu', 'aria-label': t('Actions for {name}', { name: shownName(it.name) }), onclick: (e) => showMenu(e.currentTarget, [
          { label: t('Restore'), icon: 'restore', onclick: () => restoreOne(it) },
          '-',
          { label: t('Delete permanently'), icon: 'trash', danger: true, onclick: () => deleteOne(it) },
        ]) }, icon('more'))),
    );
    rowOf.set(it.id, { tr, box });
    return tr;
  });
  table = h('table', { class: 'file-table trash-table' },
    h('thead', {}, h('tr', {},
      h('th', { class: 'col-check' }, allBox),
      h('th', { class: 'col-name' }, t('Name')),
      h('th', { class: 'col-date' }, t('Deleted')),
      h('th', { class: 'col-left' }, t('Deleted for good in')),
      h('th', { class: 'col-size' }, t('Size')),
      h('th', { class: 'col-trash-actions' }, h('span', { class: 'sr-only' }, t('Actions'))))),
    h('tbody', {}, rows));
  const total = items.reduce((n, it) => n + (it.size || 0), 0);
  const toolbar = h('div', { class: 'toolbar' }, h('h1', { class: 'view-title' }, h('span', { class: 'title-text' }, t('Deleted files')),
    items.length > 0 && h('span', { class: 'count' }, `${items.length === 1 ? t('1 item') : t('{n} items', { n: items.length })} · ${formatSize(total)}`)),
    h('div', { class: 'grow' }),
    items.length > 0 && h('button', { class: 'btn danger', onclick: async () => {
      if (await confirmDialog(t('Empty Deleted files'), t('All {n} items will be deleted forever. This can\'t be undone.', { n: items.length }), t('Delete forever'), true)) { await del('/api/trash').catch(showError); reload(); }
    } }, icon('trash'), t('Empty Deleted files')));
  main.replaceChildren(h('section', { class: 'files-view trash-view' },
    toolbar,
    h('p', { class: 'notice info' }, icon('info'), t('Items are deleted for good after {n} days. Until then they still count toward your storage.', { n: keepDays })),
    items.length ? h('div', {}, bar, said, table) : h('div', { class: 'empty' }, icon('trash'), h('p', {}, t('Nothing in Deleted files')),
      h('p', { class: 'muted' }, t('Files you delete stay here for {n} days, so you can put them back.', { n: keepDays }))),
  ));
  if (toolbar.isConnected) watchToolbar(toolbar);
}

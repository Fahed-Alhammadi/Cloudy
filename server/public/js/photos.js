// Photos: every picture and video of the user's own, newest first by the day it was taken (the server reads the date
// from the file; else the file's date), 200 at a time as the page scrolls. All / Photos / Videos, a month rail to jump
// through the timeline, a checkbox per day and per tile, and the viewer with arrows between them.
import { get, del } from './api.js';
import { h, icon, toast, showError, navigate, currentView, shownName } from './ui.js';
import { openViewer } from './viewer.js';
import { downloadItems, userUploadTarget, watchToolbar, shareDialog, noteOpened, whileBusy, forEachItem } from './files.js';
import { uploadAll, filesFromInput } from './upload.js';
import { t, locale } from './i18n.js';

const KINDS = [['all', 'All'], ['image', 'Photos'], ['video', 'Videos']];
const BIG = 20 * 1024 * 1024; // without server thumbnails, pictures up to this size are shown themselves (as the apps)
let kind = 'all';
let lastCount = 0; // a fresh draw (live update) loads as many as were on the page, so the place can be kept

const nodeUrl = (node, inline) => `/api/nodes/${node.id}/download${inline ? '?inline' : ''}`;
const dayKey = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const monthKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

function dayTitle(d) {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const days = Math.round((start - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000);
  const sameYear = d.getFullYear() === start.getFullYear();
  const full = d.toLocaleDateString(locale(), { weekday: 'long', month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
  if (days === 0) return [t('Today'), full];
  if (days === 1) return [t('Yesterday'), full];
  return [full, null];
}

const duration = (s) => {
  if (!s && s !== 0) return '';
  const total = Math.round(s);
  const hrs = Math.floor(total / 3600);
  const min = Math.floor((total % 3600) / 60);
  const sec = String(total % 60).padStart(2, '0');
  return hrs ? `${hrs}:${String(min).padStart(2, '0')}:${sec}` : `${min}:${sec}`;
};

let readRounds = 0; // how often Photos has filled itself in while dates were being read

export async function renderPhotos(main, ctx) {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const limit = Math.min(500, Math.max(200, lastCount));
  const first = await get(`/api/photos?kind=${kind}&limit=${limit}&tz=${encodeURIComponent(tz)}`);
  const items = [];
  let next = first.next;
  const total = first.months.reduce((n, m) => n + m.count, 0);
  const thumbs = !!ctx.me.thumbnails;

  // ---- selection
  const selected = new Set();
  const tiles = new Map(); // id → { el, box }
  const days = new Map(); // dayKey → { box, ids: [] }
  const count = h('span', {});
  const bar = h('div', { class: 'selection-bar', hidden: true, role: 'region', 'aria-label': t('Selection') },
    count,
    h('button', { class: 'btn ghost', type: 'button', onclick: (e) => whileBusy(bar, () => downloadItems(chosen(), { items }))(e) }, icon('download'), t('Download')),
    h('button', { class: 'btn ghost danger', type: 'button', onclick: (e) => whileBusy(bar, trash)(e) }, icon('trash'), t('Delete')),
    h('div', { class: 'grow' }),
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': t('Clear selection'), onclick: () => clear() }, icon('x')));
  const chosen = () => items.filter((i) => selected.has(i.id));
  const paint = () => {
    bar.hidden = !selected.size;
    count.textContent = t('{n} selected', { n: selected.size });
    view.classList.toggle('selecting', selected.size > 0);
    for (const d of days.values()) {
      const on = d.ids.filter((id) => selected.has(id)).length;
      d.box.checked = on > 0 && on === d.ids.length;
      d.box.indeterminate = on > 0 && on < d.ids.length;
    }
  };
  const setOne = (id, on) => {
    on ? selected.add(id) : selected.delete(id);
    const tl = tiles.get(id);
    if (tl) { tl.box.checked = on; tl.el.classList.toggle('selected', on); }
  };
  const clear = () => { for (const id of [...selected]) setOne(id, false); paint(); };
  // The bar's buttons stay off while the requests run (a second click sent every DELETE again).
  const trash = async () => {
    const list = chosen();
    if (!list.length) return;
    const done = (await forEachItem(list, (it) => del(`/api/nodes/${it.id}`))).length;
    if (done) toast(t('{n} item(s) moved to trash', { n: done }), 'info', { label: t('Show'), onclick: () => navigate('/trash') });
    ctx.rerender();
  };

  // ---- the grid
  const groups = h('div', { class: 'photo-days' });
  let lastDay = null;
  const open = (item) => {
    openViewer(items, items.indexOf(item), { url: nodeUrl, opened: noteOpened, canEdit: false, onSaved: () => ctx.rerender(),
      share: (node) => () => shareDialog(node, null) }); // Photos lists only the user's own files
  };
  const tile = (item) => {
    const video = (item.mime || '').startsWith('video/');
    let art;
    if (!video && item.size > 0 && (thumbs || item.size <= BIG)) {
      art = h('img', { src: thumbs ? `/api/nodes/${item.id}/thumb?v=${encodeURIComponent(item.etag || item.mtime)}` : nodeUrl(item, true), alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' });
      art.addEventListener('error', () => art.replaceWith(h('span', { class: 'photo-none' }, icon('image'))), { once: true });
    } else if (video) {
      art = h('video', { src: `${nodeUrl(item, true)}#t=0.5`, preload: 'metadata', muted: true, playsinline: true, tabindex: -1, 'aria-hidden': 'true' });
    } else art = h('span', { class: 'photo-none' }, icon('image'));
    const box = h('input', { type: 'checkbox', class: 'photo-check', 'aria-label': t('Select {name}', { name: shownName(item.name) }),
      onclick: (e) => { e.stopPropagation(); setOne(item.id, box.checked); paint(); } });
    const el = h('div', { class: 'photo', role: 'listitem' },
      h('button', { class: 'photo-open', type: 'button', title: shownName(item.name), 'aria-label': shownName(item.name),
        onclick: () => { if (selected.size) { setOne(item.id, !selected.has(item.id)); paint(); } else open(item); } },
        art,
        video && h('span', { class: 'photo-video' }, icon('play'), h('span', {}, duration(item.duration)))),
      box);
    tiles.set(item.id, { el, box });
    return el;
  };
  const add = (list) => {
    for (const item of list) {
      items.push(item);
      const d = new Date(item.at);
      const key = dayKey(d);
      if (key !== lastDay?.key) {
        const [title, sub] = dayTitle(d);
        const grid = h('div', { class: 'photo-grid', role: 'list' });
        const meta = h('span', { class: 'muted' });
        const dayBox = h('input', { type: 'checkbox', 'aria-label': t('Select {day}', { day: title }), onclick: () => {
          const on = dayBox.checked;
          for (const id of days.get(key).ids) setOne(id, on);
          paint();
        } });
        const section = h('section', { class: 'photo-day', 'data-month': monthKey(d) },
          h('h2', { class: 'photo-day-head' }, dayBox, h('strong', {}, title), meta), grid);
        lastDay = { key, grid, meta, sub, ids: [] };
        days.set(key, { box: dayBox, ids: lastDay.ids, meta, sub });
        groups.append(section);
      }
      lastDay.ids.push(item.id);
      lastDay.grid.append(tile(item));
      const n = lastDay.ids.length;
      lastDay.meta.textContent = [lastDay.sub, n === 1 ? t('1 item') : t('{n} items', { n: n.toLocaleString(locale()) })].filter(Boolean).join(' · ');
    }
    lastCount = items.length;
  };
  add(first.items);

  // ---- more as the page scrolls
  let loading = null;
  const sentinel = h('div', { class: 'more-rows', 'aria-hidden': 'true' });
  /** The next page; resolves to false when it could not be loaded. */
  const loadMore = () => {
    if (!next) return Promise.resolve(true);
    loading ??= get(`/api/photos?kind=${kind}&after=${encodeURIComponent(next)}`).then((page) => {
      next = page.next;
      add(page.items);
      if (selected.size) paint(); // a day that was ticked as a whole may have got more pictures
      if (!next) { observer?.disconnect(); sentinel.remove(); }
      return true;
    }).catch((e) => { showError(e); return false; }).finally(() => { loading = null; });
    return loading;
  };
  const observer = 'IntersectionObserver' in window ? new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) loadMore(); }, { rootMargin: '1500px 0px' }) : null;

  // ---- the month rail: this year's months, then earlier years
  const year = new Date().getFullYear();
  const jump = async (month) => {
    // `month` is "2024-05", or a year: then its newest month that has items. (The year was looked for as a whole month,
    // never found, and every page there is was loaded.)
    const find = () => groups.querySelector(`[data-month^="${month}"]`);
    for (let guard = 0; guard < 100 && !find() && next && view.isConnected; guard++) if (!(await loadMore())) break;
    const target = find();
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    // Near the end the page can't bring it to the top: the rail keeps what was chosen until the user scrolls.
    pinned = target?.dataset.month ?? null;
    markRail();
  };
  let pinned = null;
  const unpin = () => { pinned = null; };
  const seenYears = new Set();
  const rail = h('nav', { class: 'photo-rail', 'aria-label': t('Timeline') }, first.months.map((m) => {
    const [y, mo] = m.month.split('-').map(Number);
    if (y === year) {
      const label = new Date(y, mo - 1, 1).toLocaleDateString(locale(), { month: 'short' });
      return h('button', { type: 'button', 'data-month': m.month, title: t('{n} items', { n: m.count }), onclick: () => jump(m.month) }, label);
    }
    if (seenYears.has(y)) return null;
    seenYears.add(y);
    return h('button', { type: 'button', class: 'year', 'data-year': String(y), onclick: () => jump(String(y)) }, String(y));
  }));
  // The month on screen is marked on the rail.
  const markRail = () => {
    const top = (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--topbar')) || 64) + 80;
    let current = null;
    for (const s of groups.children) { if (s.getBoundingClientRect().top <= top) current = s.dataset.month; else break; }
    current ??= groups.firstElementChild?.dataset.month;
    if (pinned) current = pinned;
    for (const b of rail.children) b.classList.toggle('on', !!current && (b.dataset.year ? current.startsWith(b.dataset.year) : current === b.dataset.month));
  };

  // ---- head
  const seg = h('div', { class: 'seg text', role: 'group', 'aria-label': t('Show') }, KINDS.map(([k, label]) =>
    h('button', { type: 'button', 'aria-pressed': String(kind === k), onclick: () => { if (kind !== k) { kind = k; lastCount = 0; ctx.rerender(); } } }, t(label))));
  const input = h('input', { type: 'file', multiple: true, hidden: true, accept: 'image/*,video/*', onchange: () => {
    const dest = { id: ctx.me.rootId, name: t('My files') };
    uploadAll(filesFromInput(input), userUploadTarget(ctx.me.rootId, ctx.me), () => { if (currentView().view === 'photos') ctx.rerender(); },
      { dest, isOnScreen: () => false, onShow: () => navigate(`/files/${ctx.me.rootId}`) });
    input.value = '';
  } });
  const what = kind === 'image' ? (total === 1 ? t('1 photo') : t('{n} photos', { n: total.toLocaleString(locale()) }))
    : kind === 'video' ? (total === 1 ? t('1 video') : t('{n} videos', { n: total.toLocaleString(locale()) }))
      : total === 1 ? t('1 photo or video') : t('{n} photos and videos', { n: total.toLocaleString(locale()) });
  const toolbar = h('div', { class: 'toolbar photos-toolbar' },
    h('h1', { class: 'view-title' }, h('span', { class: 'title-text' }, t('Photos')), h('span', { class: 'count' }, what)),
    h('div', { class: 'grow' }), seg,
    h('button', { class: 'btn upload-btn', type: 'button', onclick: () => input.click() }, icon('upload'), h('span', { class: 'btn-label' }, t('Upload'))), input);

  const note = first.pending > 0 && h('p', { class: 'muted small' }, t('Reading when {n} more photos were taken…', { n: first.pending.toLocaleString(locale()) }));
  // While dates are still being read the page fills itself in again, less and less often (4 s, 8 s, 16 s, then 30 s),
  // and only while the user is near the top with nothing more loaded (a redraw starts from the first page again).
  if (first.pending > 0) {
    const wait = Math.min(30000, 4000 * 2 ** Math.min(readRounds++, 3));
    setTimeout(() => {
      if (view.isConnected && !selected.size && window.scrollY < 400 && items.length <= first.items.length) ctx.rerender();
    }, wait);
  } else readRounds = 0;

  const empty = !items.length && h('div', { class: 'empty' }, icon('image'),
    h('p', {}, kind === 'video' ? t('No videos yet') : t('No photos yet')),
    h('p', { class: 'muted' }, t('Pictures and videos from all your folders show up here, newest first.')));

  const view = h('section', { class: 'files-view photos-view' }, toolbar, note, bar,
    h('div', { class: 'photos-body' }, h('div', { class: 'photos-main' }, empty || groups, next && sentinel), items.length > 0 && rail));
  main.replaceChildren(view);
  if (observer && next) observer.observe(sentinel);
  if (view.isConnected) {
    watchToolbar(toolbar);
    markRail();
    for (const ev of ['wheel', 'touchmove', 'keydown']) window.addEventListener(ev, unpin, { passive: true });
    const onScroll = () => {
      if (view.isConnected) return markRail();
      window.removeEventListener('scroll', onScroll);
      for (const ev of ['wheel', 'touchmove', 'keydown']) window.removeEventListener(ev, unpin);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
  }
}

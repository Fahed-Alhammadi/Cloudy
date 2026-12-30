// Small helpers for the window: building elements, icons, file-type icons, sizes and dates. English only: t() fills in
// {name} placeholders. Text from outside (file names, server answers) only ever goes in as text, never as markup.
import { ICONS } from './icons.js';

export function t(text, vars) {
  return vars ? text.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : text;
}

const DIRECTION_MARKS = /[\u202A-\u202E\u2066-\u2069]/g;
/**
 * A name as it is shown: a character that turns the writing direction becomes a visible sign, or "photo\u202Egpj.exe"
 * reads as "photoexe.jpg". h() does it for every text, tooltip and spoken label; paths and calls keep the real name.
 */
export const shownName = (name) => String(name ?? '').replace(DIRECTION_MARKS, '\uFFFD');

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else if (k === 'style') el.style.cssText = v; // through the CSSOM: the window's CSP blocks style attributes
    else if (k === 'checked' || k === 'disabled' || k === 'indeterminate') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : k === 'title' || k === 'aria-label' ? shownName(v) : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false && kid !== '') el.append(kid instanceof Node ? kid : shownName(kid));
  return el;
}

/** A Lucide line icon (static markup from icons.js), drawn in the current colour. */
export function icon(name, cls = '') {
  const span = document.createElement('span');
  span.className = `i ${cls}`;
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] ?? ''}</svg>`;
  return span;
}

/** The colours of the menu icons' tiles: one meaning, one colour, the same in every Cloudy app. */
const TILES = {
  overview: '#2563eb', web: '#0284c7', folders: '#08809D', transfers: '#4f46e5', activity: '#9333ea', conflicts: '#d9560b',
  accounts: '#0f8a7e', other: '#64748b',
};
/** A white line icon on its colour (`what`: a name in TILES, anything else is grey). */
export function tile(name, what) {
  const el = h('span', { class: 'tile-i', 'aria-hidden': 'true' }, icon(name));
  el.style.setProperty('--t', TILES[what] ?? TILES.other);
  return el;
}

const BADGES = { synced: 'check', syncing: 'refresh-cw', paused: 'pause', failed: 'circle-alert', conflict: 'triangle-alert' };
/** A sync state as a large sign: its icon on a soft field of its colour. */
export const badge = (state) => h('span', { class: `badge ${state}` }, icon(BADGES[state] ?? 'info'));

const img = (cls, src) => {
  const span = h('span', { class: cls, 'aria-hidden': 'true' });
  span.append(h('img', { src, alt: '', draggable: 'false' }));
  return span;
};

/** A sync state icon (icons/sync): synced, syncing, paused, failed, conflict, online-only. */
export const syncIcon = (name, cls = '') => img(`st ${cls}`, `icons/sync/${name}.svg`);

// File types: the same groups as the web app and the phone apps.
const SHEETS = new Set(['xls', 'xlsx', 'ods', 'csv', 'numbers']);
const SLIDES = new Set(['ppt', 'pptx', 'odp', 'key']);
const DOCS = new Set(['doc', 'docx', 'odt', 'rtf', 'pages']);
const CODE = new Set(['js', 'mjs', 'ts', 'tsx', 'jsx', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'swift', 'c', 'h', 'cpp', 'cs', 'php', 'sh', 'css', 'html', 'sql', 'yml', 'yaml', 'json', 'xml']);
const IMAGES = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'bmp', 'tif', 'tiff', 'svg', 'avif', 'raw', 'dng', 'cr2', 'nef', 'arw']);
const VIDEOS = new Set(['mp4', 'mov', 'm4v', 'avi', 'mkv', 'webm', 'wmv', '3gp', 'mts']);
const AUDIO = new Set(['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'opus', 'aiff', 'wma']);
const ARCHIVES = new Set(['zip', 'tar', 'gz', 'tgz', '7z', 'rar', 'bz2', 'xz', 'dmg', 'iso']);
const TEXT = new Set(['txt', 'md', 'markdown', 'log', 'csv', 'ini', 'cfg', 'conf', 'toml']);

/** The coloured file-type icon for a name (folders: `dir`). */
export function fileIcon(name, dir, cls = '') {
  const ext = (/\.([^./]+)$/.exec(name || '')?.[1] || '').toLowerCase();
  const kind = dir ? 'folder' : ext === 'pdf' ? 'pdf' : IMAGES.has(ext) ? 'image' : VIDEOS.has(ext) ? 'video' : AUDIO.has(ext) ? 'audio'
    : ARCHIVES.has(ext) ? 'archive' : SHEETS.has(ext) ? 'spreadsheet' : SLIDES.has(ext) ? 'presentation' : DOCS.has(ext) ? 'document'
      : CODE.has(ext) ? 'code' : TEXT.has(ext) ? 'text' : 'other';
  return img(`ft ${cls}`, `icons/files/${kind}.svg`);
}

/** 1024-based like the web app and the phones: "84.2 GB". */
export function size(bytes) {
  if (bytes == null) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  // As on the boards: "84.2 GB", "128.4 GB", "3.5 MB", "412 MB".
  return `${i === 0 ? n : n.toFixed(i >= 3 || n < 10 ? 1 : 0)} ${units[i]}`;
}

export const count = (n) => n.toLocaleString('en');
export const plural = (n, one, many) => t(n === 1 ? one : many, { count: count(n) });

const day = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
/** "Today", "Yesterday", "Monday 7 December" (this year), "7 December 2025". */
export function dayLabel(ms, now = Date.now()) {
  const diff = Math.round((day(now) - day(ms)) / 86_400_000);
  if (diff === 0) return t('Today');
  if (diff === 1) return t('Yesterday');
  const d = new Date(ms);
  return d.toLocaleDateString('en-GB', diff < 7 ? { weekday: 'long', day: 'numeric', month: 'long' }
    : d.getFullYear() === new Date(now).getFullYear() ? { day: 'numeric', month: 'long' } : { day: 'numeric', month: 'long', year: 'numeric' });
}
export const clock = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
/** "Today, 11:20", "Yesterday, 18:30", "7 December, 09:12". */
export const when = (ms) => `${dayLabel(ms)}, ${clock(ms)}`;
/** The time on today's rows, the day on older ones (lists). */
export const shortWhen = (ms) => (day(ms) === day(Date.now()) ? clock(ms) : dayLabel(ms));

// People look the same everywhere: the web app's and the phone apps' colour for a name (Java's String.hashCode).
const AVATAR_COLORS = ['#0B6BCB', '#0A7884', '#187F44', '#B4540F', '#C93468', '#7C4DEB', '#CF2F2F', '#3B66D9']; // white initials: 4.9:1 and more
function nameColor(name) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (Math.imul(31, hash) + name.charCodeAt(i)) | 0;
  return AVATAR_COLORS[((hash % 8) + 8) % 8];
}
const initialsOf = (name) => String(name || '').trim().split(/\s+/).filter(Boolean).slice(0, 2).map((p) => Array.from(p)[0] ?? '').join('').toUpperCase() || '?';

/** An account's picture, else its initials. Decorative: the name is always written next to it. */
export function avatar(a, cls = '') {
  const name = a.displayName || a.user;
  const el = h('span', { class: `avatar ${cls}`, 'aria-hidden': 'true' });
  el.style.setProperty('--av', nameColor(name));
  if (a.avatar) el.append(h('img', { src: a.avatar, alt: '', draggable: 'false' }));
  else el.textContent = initialsOf(shownName(name));
  return el;
}

/** "Error invoking remote method 'cloudy': ApiError: Offline" → "Offline" */
export const cleanError = (e) => String(e?.message ?? e).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '');

/** A small menu next to `anchor` (a popover, so Escape and clicks outside close it). `items`: [label, icon, fn, opts]. */
export function showMenu(anchor, items, opts = {}) {
  const menu = h('div', { class: 'menu', popover: 'auto', role: 'menu', 'aria-label': opts.label });
  for (const it of items) {
    if (it === '-') { menu.append(h('hr', {})); continue; }
    if (it instanceof Node) { menu.append(it); continue; }
    const [label, ic, fn, o = {}] = it;
    menu.append(h('button', {
      role: o.checked == null ? 'menuitem' : 'menuitemradio',
      'aria-checked': o.checked == null ? null : String(!!o.checked),
      class: `${o.danger ? 'danger' : ''} ${o.tall ? 'tall' : ''}`,
      disabled: o.disabled,
      onclick: () => { menu.hidePopover(); fn(); },
    }, typeof ic === 'string' ? icon(ic) : ic, typeof label === 'string' ? h('span', { class: 'who' }, label) : label));
  }
  menu.addEventListener('toggle', (e) => { if (e.newState === 'closed') { menu.remove(); anchor.focus({ preventScroll: true }); } });
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  menu.showPopover();
  const w = menu.offsetWidth;
  const hgt = menu.offsetHeight;
  const left = opts.align === 'end' ? r.right - w : r.left;
  menu.style.left = `${Math.max(8, Math.min(left, innerWidth - w - 8))}px`;
  menu.style.top = `${r.bottom + hgt + 6 > innerHeight ? Math.max(8, r.top - hgt - 6) : r.bottom + 6}px`;
  if (opts.minWidth) menu.style.minWidth = `${r.width}px`;
  menu.querySelector('button')?.focus();
  return menu;
}

// DOM helpers, icons, dialogs and formatting shared by all views.
import { t, locale } from './i18n.js';

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  let value;
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) { if (typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v); }
    else if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') {
      for (const [p, val] of Object.entries(v)) p.startsWith('--') ? el.style.setProperty(p, val) : (el.style[p] = val);
    }
    else if (k === 'value') value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : String(kid));
  }
  if (value !== undefined) el.value = value;
  return el;
}

// ---------------------------------------------------------------- addresses
// Each view has a plain address: /files/<id>, /recent, /search?q=…, /settings… (the server answers all of them
// with the app). Moving between views changes the address without reloading; app.js redraws on 'cloudy:navigate'.

// A page with unsaved work asks before the app draws another page, or this one again: `guard`
// resolves to false to stay.
let leaveGuard = null;
export function setLeaveGuard(guard) { leaveGuard = guard; }

/** Whether the page on screen may go: nothing unsaved, or the user chose to discard it. */
export async function mayLeave() {
  if (!leaveGuard) return true;
  const guard = leaveGuard;
  const ok = await guard();
  if (ok && leaveGuard === guard) leaveGuard = null;
  return ok;
}

/** Goes to an address inside the app. `replace` swaps the current history entry instead of adding one. */
export function navigate(path, { replace = false } = {}) {
  // Also for the address on screen: it is drawn again.
  if (leaveGuard) return void mayLeave().then((ok) => { if (ok) navigate(path, { replace }); });
  if (path !== location.pathname + location.search) {
    // The page being left remembers how far down it was, for Back (app.js puts it back there).
    if (!replace) { try { history.replaceState({ ...(history.state ?? {}), scroll: window.scrollY }, ''); } catch { /* state too big: no matter */ } }
    history[replace ? 'replaceState' : 'pushState'](null, '', path);
  }
  window.dispatchEvent(new Event('cloudy:navigate'));
}

/** The view and its argument from the address: /files/12 → { view: 'files', arg: '12' }, / → files. */
export function currentView() {
  const [, view, arg = ''] = location.pathname.split('/');
  return { view: view || 'home', arg };
}

const P = {
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
  pause: '<rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/>',
  play: '<polygon points="6 3 20 12 6 21 6 3"/>',
  retry: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
  image: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
  video: '<path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
  audio: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  text: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  archive: '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" x2="15.42" y1="13.51" y2="17.49"/><line x1="15.41" x2="8.59" y1="6.51" y2="10.49"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
  starOff: '<path d="M8.34 8.34 2 9.27l5 4.87L5.82 21 12 17.77 18.18 21l-.59-3.43"/><path d="M18.42 12.76 22 9.27l-6.91-1L12 2l-1.44 2.91"/><line x1="2" x2="22" y1="2" y2="22"/>',
  star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
  more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  alert: '<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  settings: '<line x1="4" x2="4" y1="21" y2="14"/><line x1="4" x2="4" y1="10" y2="3"/><line x1="12" x2="12" y1="21" y2="12"/><line x1="12" x2="12" y1="8" y2="3"/><line x1="20" x2="20" y1="21" y2="16"/><line x1="20" x2="20" y1="12" y2="3"/><line x1="2" x2="6" y1="14" y2="14"/><line x1="10" x2="14" y1="8" y2="8"/><line x1="18" x2="22" y1="16" y2="16"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  searchX: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/><path d="m13.5 8.5-5 5"/><path d="m8.5 8.5 5 5"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  left: '<path d="m15 18-6-6 6-6"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/>',
  restore: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
  panel: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/>',
  history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
  edit: '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  move: '<path d="M2 9V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-1"/><path d="M2 13h10"/><path d="m9 16 3-3-3-3"/>',
  folderPlus: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/><line x1="12" x2="12" y1="10" y2="16"/><line x1="9" x2="15" y1="13" y2="13"/>',
  filePlus: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M9 15h6"/><path d="M12 18v-6"/>',
  cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
  menu: '<line x1="4" x2="20" y1="12" y2="12"/><line x1="4" x2="20" y1="6" y2="6"/><line x1="4" x2="20" y1="18" y2="18"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  calendar: '<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  eye: '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>',
  grid: '<rect width="7" height="7" x="3" y="3" rx="1.5"/><rect width="7" height="7" x="14" y="3" rx="1.5"/><rect width="7" height="7" x="14" y="14" rx="1.5"/><rect width="7" height="7" x="3" y="14" rx="1.5"/>',
  list: '<line x1="8" x2="21" y1="6" y2="6"/><line x1="8" x2="21" y1="12" y2="12"/><line x1="8" x2="21" y1="18" y2="18"/><line x1="3" x2="3.01" y1="6" y2="6"/><line x1="3" x2="3.01" y1="12" y2="12"/><line x1="3" x2="3.01" y1="18" y2="18"/>',
  sort: '<path d="m21 16-4 4-4-4"/><path d="M17 20V4"/><path d="m3 8 4-4 4 4"/><path d="M7 4v16"/>',
  up: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
  down: '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
  blank: '',
  save: '<path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7"/><path d="M7 3v4a1 1 0 0 0 1 1h7"/>',
  sheet: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M8 13h2"/><path d="M14 13h2"/><path d="M8 17h2"/><path d="M14 17h2"/>',
  slides: '<path d="M2 3h20"/><path d="M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3"/><path d="m7 21 5-5 5 5"/>',
  mail: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>',
  send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
  userPlus: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" x2="19" y1="8" y2="14"/><line x1="22" x2="16" y1="11" y2="11"/>',
  user: '<circle cx="12" cy="8" r="5"/><path d="M20 21a8 8 0 0 0-16 0"/>',
  camera: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
  laptop: '<rect width="18" height="12" x="3" y="4" rx="2"/><line x1="2" x2="22" y1="20" y2="20"/>',
  home: '<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  monitor: '<rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/>',
  layout: '<rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/>',
  hardDrive: '<line x1="22" x2="2" y1="12" y2="12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><line x1="6" x2="6.01" y1="16" y2="16"/><line x1="10" x2="10.01" y1="16" y2="16"/>',
  devices: '<rect width="10" height="14" x="3" y="8" rx="2"/><path d="M5 4a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2h-2.4"/><path d="M8 18h.01"/>',
  phone: '<rect width="14" height="20" x="5" y="2" rx="2" ry="2"/><path d="M12 18h.01"/>',
  jobs: '<path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/>',
  backup: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 12a9 3 0 0 0 5 2.69"/><path d="M21 9.3V5"/><path d="M3 5v14a9 3 0 0 0 6.47 2.88"/><path d="M12 12v4h4"/><path d="M13 20a5 5 0 0 0 9-3 4.5 4.5 0 0 0-4.5-4.5c-1.33 0-2.54.54-3.41 1.41L12 16"/>',
  logs: '<path d="M15 12h-5"/><path d="M15 8h-5"/><path d="M19 17V5a2 2 0 0 0-2-2H4"/><path d="M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3"/>',
  updates: '<circle cx="12" cy="12" r="10"/><path d="m16 12-4-4-4 4"/><path d="M12 16V8"/>',
  warning: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  okCircle: '<path d="M21.801 10A10 10 0 1 1 17 3.335"/><path d="m9 11 3 3L22 4"/>',
  xCircle: '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>',
  minusCircle: '<circle cx="12" cy="12" r="10"/><path d="M8 12h8"/>',
  ban: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
  signIn: '<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" x2="3" y1="12" y2="12"/>',
  fingerprint: '<path d="M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4"/><path d="M14 13.12c0 2.38 0 6.38-1 8.88"/><path d="M17.29 21.02c.12-.6.43-2.3.5-3.02"/><path d="M2 12a10 10 0 0 1 18-6"/><path d="M2 16h.01"/><path d="M21.8 16c.2-2 .131-5.354 0-6"/><path d="M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2"/><path d="M8.65 22c.21-.66.45-1.32.57-2"/><path d="M9 6.8a6 6 0 0 1 9 5.2v2"/>',
  external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  thermometer: '<path d="M14 4v10.54a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0Z"/>',
  timer: '<line x1="10" x2="14" y1="2" y2="2"/><line x1="12" x2="15" y1="14" y2="11"/><circle cx="12" cy="14" r="8"/>',
  files: '<path d="M20 7h-3a2 2 0 0 1-2-2V2"/><path d="M9 18a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h7l4 4v10a2 2 0 0 1-2 2Z"/><path d="M3 7.6v12.8A1.6 1.6 0 0 0 4.6 22h9.8"/>',
  play2: '<polygon points="6 3 20 12 6 21 6 3"/>',
  box: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
  lifeBuoy: '<circle cx="12" cy="12" r="10"/><path d="m4.93 4.93 4.24 4.24"/><path d="m14.83 9.17 4.24-4.24"/><path d="m14.83 14.83 4.24 4.24"/><path d="m9.17 14.83-4.24 4.24"/><circle cx="12" cy="12" r="4"/>',
  message: '<path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"/>',
  code: '<path d="m16 18 6-6-6-6"/><path d="m8 6-6 6 6 6"/>',
  newspaper: '<path d="M15 18h-5"/><path d="M18 14h-8"/><path d="M4 22h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-4 0v-9a2 2 0 0 1 2-2h2"/><rect width="8" height="4" x="10" y="6" rx="1"/>',
  fileText: '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  library: '<path d="m16 6 4 14"/><path d="M12 6v14"/><path d="M8 8v12"/><path d="M4 4v16"/>',
  database: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/>',
};

export function icon(name, cls = '') {
  const span = document.createElement('span');
  span.className = `icon ${cls}${name === 'left' || name === 'right' ? ' mirror-rtl' : ''}`;
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${P[name] ?? P.file}</svg>`;
  return span;
}

// File types: the same groups and colours as the Android and iPhone apps (iconFor in Common.kt).
const SHEETS = new Set(['xls', 'xlsx', 'ods', 'csv', 'numbers']);
const SLIDES = new Set(['ppt', 'pptx', 'odp', 'key']);
const DOCS = new Set(['doc', 'docx', 'odt', 'rtf', 'pages']);
const CODE = new Set(['js', 'mjs', 'ts', 'tsx', 'jsx', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'swift', 'c', 'h', 'cpp', 'cs', 'php', 'sh', 'css', 'html', 'sql', 'yml', 'yaml', 'json', 'xml']);

/** The file's type as one of the coloured document icons (/icons/files, the same set as the phone and desktop apps). */
function typeIcon(file, cls) {
  const span = document.createElement('span');
  span.className = `icon ft ${cls}`;
  span.setAttribute('aria-hidden', 'true');
  const img = document.createElement('img');
  img.src = `/icons/files/${file}.svg`;
  img.alt = '';
  img.draggable = false;
  span.append(img);
  return span;
}

export function fileIcon(node) {
  if (node.isDir) return typeIcon('folder', 'ic-folder');
  const m = node.mime || '';
  const ext = (/\.([^.]+)$/.exec(node.name || '')?.[1] || '').toLowerCase();
  if (m.startsWith('image/')) return typeIcon('image', 'ic-image');
  if (m.startsWith('video/')) return typeIcon('video', 'ic-video');
  if (m.startsWith('audio/')) return typeIcon('audio', 'ic-audio');
  if (m === 'application/pdf' || ext === 'pdf') return typeIcon('pdf', 'ic-pdf');
  if (/zip|tar|gzip|7z|rar/.test(m)) return typeIcon('archive', 'ic-archive');
  if (SHEETS.has(ext)) return typeIcon('spreadsheet', 'ic-sheet');
  if (SLIDES.has(ext)) return typeIcon('presentation', 'ic-slides');
  if (DOCS.has(ext)) return typeIcon('document', 'ic-doc');
  if (CODE.has(ext)) return typeIcon('code', 'ic-text');
  if (m.startsWith('text/') || /json|xml/.test(m)) return typeIcon('text', 'ic-text');
  return typeIcon('other', 'ic-file');
}

// ---------------------------------------------------------------- people
// A person's picture, else their initials on their own colour: the same colour as in the Android and iPhone apps
// (AVATAR_COLORS[floorMod(name.hashCode(), 8)] there), so someone looks the same everywhere.
const AVATAR_COLORS = ['#0B6BCB', '#0A7884', '#187F44', '#B4540F', '#C93468', '#7C4DEB', '#CF2F2F', '#3B66D9']; // white initials: 4.9:1 and more

/** Java's String.hashCode, so the colour matches the apps. */
function javaHash(s) {
  let hash = 0;
  for (let i = 0; i < s.length; i++) hash = (Math.imul(31, hash) + s.charCodeAt(i)) | 0;
  return hash;
}

export const nameColor = (name) => AVATAR_COLORS[((javaHash(name || '') % 8) + 8) % 8];

export function initialsOf(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean).slice(0, 2);
  return parts.map((p) => Array.from(p)[0] ?? '').join('').toUpperCase() || '?';
}

/** The address of someone's picture; the version in it changes with the picture, so browsers keep it for good. */
export const avatarUrl = (id, version) => `/api/users/${encodeURIComponent(id)}/avatar?v=${encodeURIComponent(version)}`;

/**
 * A person as a round picture: `person` = { id, displayName, avatar } (avatar = the picture's version, or null).
 * `size`: '', 'xs', 'sm', 'big' or 'xl'. Decorative (aria-hidden): the name is always written next to it.
 */
export function avatar(person, size = '') {
  const name = person?.displayName || person?.id || '';
  const el = h('span', { class: `avatar ${size}`, 'aria-hidden': 'true', style: { '--av': nameColor(name) } }, initialsOf(name));
  if (person?.avatar && person.id) {
    const img = h('img', { src: avatarUrl(person.id, person.avatar), alt: '', decoding: 'async', draggable: 'false' });
    // A picture that cannot be loaded (removed meanwhile) leaves the initials.
    img.addEventListener('load', () => { el.replaceChildren(img); el.classList.add('has-img'); }, { once: true });
  }
  return el;
}

/**
 * A name, address or other value set into a sentence, kept in its own reading direction: an email address inside Arabic
 * text was split around its "@" and dots (FSI … PDI, invisible).
 */
export const isolate = (value) => `⁨${value}⁩`;

// Characters that turn the reading direction round (U+202A to U+202E, U+2066 to U+2069) are invisible, and "photo" +
// U+202E + "gpj.exe" reads as "photoexe.jpg": a program that looks like a picture.
const DIRECTION_MARKS = /[\u202A-\u202E\u2066-\u2069]/g;
/** The name of a file or folder as it is shown: such characters stand there as a visible mark. The stored name keeps them. */
export const shownName = (name) => String(name ?? '').replace(DIRECTION_MARKS, '\uFFFD');

export function formatSize(bytes) {
  if (bytes == null) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  // Isolated so "9.0 MB" keeps its order inside right-to-left (Arabic) text.
  return `\u2068${i === 0 ? n : n.toFixed(n < 10 ? 1 : 0)} ${units[i]}\u2069`;
}

export function formatDate(value) {
  const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });
  const d = new Date(value);
  const diff = (d.getTime() - Date.now()) / 1000;
  const abs = Math.abs(diff);
  if (abs < 60) return rtf.format(Math.round(diff), 'second');
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  if (abs < 86400 * 7) return rtf.format(Math.round(diff / 86400), 'day');
  return d.toLocaleDateString(locale(), { year: 'numeric', month: 'short', day: 'numeric' });
}
export const fullDate = (v) => new Date(v).toLocaleString(locale());

export function clear(el) {
  while (el.firstChild) el.firstChild.remove();
  return el;
}

// ---------------------------------------------------------------- toasts

/** The dialog on top, if one is open (modal dialogs cover everything else, and make it inert). */
export function topDialog() {
  const open = [...document.querySelectorAll('dialog[open]')];
  return open[open.length - 1] ?? null;
}

/**
 * A short message at the bottom of the screen. `action` ({label, onclick}) adds a button such as "Show" or "Undo".
 * Messages go into the dialog on top when one is open: under a modal dialog (the viewer, the editor) they used to be
 * drawn behind it, so "Saved" and, worse, every failed save were invisible.
 */
export function toast(message, kind = 'info', action) {
  const host = toastRegion(topDialog() ?? document.body);
  const el = h('div', { class: `toast ${kind}` }, h('span', {}, message),
    action && h('button', { type: 'button', class: 'toast-action', onclick: () => { el.remove(); action.onclick(); } }, action.label));
  // Errors are read out at once (they were announced politely, after whatever else was being read).
  host.querySelector(kind === 'error' ? '[role=alert]' : '[role=status]').append(el);
  // Errors stay a little longer: they usually need reading; a message with a button longer still.
  // The clock stops while the pointer or the keyboard focus is on the message: "Undo" used to vanish under the pointer
  // on its way there, or while a keyboard user was reaching it. Afterwards there are at least two more seconds.
  let left = action ? 8000 : kind === 'error' ? 6000 : 3500;
  let timer = null;
  let since = 0;
  let hovered = false;
  let focused = false;
  const run = () => {
    if (hovered || focused || timer) return;
    since = Date.now();
    timer = setTimeout(() => {
      el.classList.add('hide');
      setTimeout(() => el.remove(), 500);
    }, left);
  };
  const hold = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
    left = Math.max(2000, left - (Date.now() - since));
  };
  el.addEventListener('pointerenter', () => { hovered = true; hold(); });
  el.addEventListener('pointerleave', () => { hovered = false; run(); });
  el.addEventListener('focusin', () => { focused = true; hold(); });
  el.addEventListener('focusout', () => { focused = false; run(); });
  run();
}

/**
 * Where messages are shown in `parent` (the page, or a dialog): made when the page or the dialog opens, not with its
 * first message, because screen readers only read out what is added to a live region they already know. Two regions:
 * one read when the screen reader is free, one for errors, read at once. (Not atomic: a second message is read by
 * itself, not together with the one before.)
 */
export function toastRegion(parent) {
  let host = parent.querySelector(':scope > .toasts');
  if (!host) {
    host = h('div', { class: 'toasts', id: parent === document.body ? 'toasts' : null },
      h('div', { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'false' }),
      h('div', { role: 'alert', 'aria-live': 'assertive', 'aria-atomic': 'false' }));
    parent.append(host);
  }
  return host;
}
toastRegion(document.body);

// Server messages are English; the ones in the dictionary are shown translated.
export function showError(e) {
  toast(t(e?.message || String(e)), 'error');
}

// ---------------------------------------------------------------- dialogs

/**
 * Opens a modal <dialog>. `buttons` are [{label, value, primary, danger}].
 * Resolves with the clicked button's value (or null when dismissed).
 * `onSubmit(value)` may return false to keep the dialog open; while it runs the buttons are disabled,
 * so a double click can't send the same request twice.
 */
let dialogSeq = 0;
export function modal({ title, body, buttons = [{ label: t('Close'), value: null }], wide = false, onSubmit, focusPrimary = false }) {
  return new Promise((resolve) => {
    const titleId = `dlg-title-${++dialogSeq}`;
    const form = h('form', { method: 'dialog', class: 'dialog-form' });
    const dlg = h('dialog', { class: `modal ${wide ? 'wide' : ''}`, 'aria-labelledby': titleId },
      // Like Escape, the ✕ waits for a running request (closing then lost its answer).
      h('header', {}, h('h2', { id: titleId }, title), h('button', { type: 'button', class: 'icon-btn', 'aria-label': t('Close'), onclick: () => { if (!busy) dlg.close(''); } }, icon('x'))),
    );
    form.append(h('div', { class: 'modal-body' }, body));
    const footer = h('footer', {});
    let busy = false;
    const run = async (value) => {
      if (!onSubmit) return true;
      busy = true;
      const controls = [...footer.querySelectorAll('button')].filter((b) => !b.disabled);
      controls.forEach((b) => { b.disabled = true; });
      dlg.setAttribute('aria-busy', 'true');
      try {
        return (await onSubmit(value)) !== false;
      } catch (e) {
        showError(e);
        return false;
      } finally {
        busy = false;
        controls.forEach((b) => { b.disabled = false; });
        dlg.removeAttribute('aria-busy');
      }
    };
    for (const b of buttons) {
      footer.append(h('button', {
        type: b.primary ? 'submit' : 'button',
        class: `btn ${b.primary ? 'primary' : ''} ${b.danger ? 'danger' : ''}`,
        value: String(b.value ?? ''),
        onclick: b.primary ? null : async () => {
          if (busy) return;
          if (b.value != null && !(await run(b.value))) return;
          dlg.close(String(b.value ?? ''));
        },
      }, b.label));
    }
    if (buttons.length) form.append(footer);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy) return;
      const primary = buttons.find((b) => b.primary);
      if (!(await run(primary?.value))) return;
      dlg.close(String(primary?.value ?? ''));
    });
    dlg.append(form);
    toastRegion(dlg); // ready before the dialog's first message (see toastRegion)
    // Escape while a request runs would leave it finishing in the background: wait for it.
    dlg.addEventListener('cancel', (e) => { if (busy) e.preventDefault(); });
    dlg.addEventListener('close', () => {
      const v = dlg.returnValue;
      const btn = buttons.find((b) => String(b.value ?? '') === v && v !== '');
      dlg.remove();
      resolve(btn ? btn.value : null);
    });
    document.body.append(dlg);
    dlg.showModal();
    // Not a read-only field (a link to copy): selected, it showed only the end of the address.
    const first = dlg.querySelector('input:not([type=checkbox]):not([disabled]):not([readonly]), textarea, select');
    if (first) { first.focus(); if (first.select) first.select(); }
    else if (focusPrimary) footer.querySelector('button[type=submit]')?.focus();
  });
}

/** `focusOk`: the OK button starts with the focus (Enter confirms), for a question the user's own key press asked. */
export async function confirmDialog(title, message, okLabel = t('OK'), danger = false, { focusOk = false } = {}) {
  const v = await modal({ title, body: h('p', {}, message), buttons: [{ label: t('Cancel'), value: null }, { label: okLabel, value: 'ok', primary: true, danger }], focusPrimary: focusOk });
  return v === 'ok';
}

/** `selectBase`: select only the part before the extension (renaming "Report.pdf" keeps ".pdf"). */
export async function promptDialog(title, label, initial = '', okLabel = t('OK'), { selectBase = false } = {}) {
  const input = h('input', { type: 'text', value: initial, required: true, 'aria-label': label });
  const result = modal({
    title,
    body: h('label', { class: 'field' }, h('span', {}, label), input),
    buttons: [{ label: t('Cancel'), value: null }, { label: okLabel, value: 'ok', primary: true }],
  });
  const dot = initial.lastIndexOf('.');
  if (selectBase && dot > 0) input.setSelectionRange(0, dot);
  return (await result) === 'ok' ? input.value.trim() : null;
}

/** A switch: a checkbox that looks like one; `onchange(checked)` may return false (or throw) to put it back. */
export function switchControl(checked, label, onchange) {
  const input = h('input', { type: 'checkbox', role: 'switch', checked, 'aria-label': label });
  input.addEventListener('change', async () => {
    const want = input.checked;
    input.disabled = true;
    try {
      if ((await onchange(want)) === false) input.checked = !want;
    } catch (e) { input.checked = !want; showError(e); }
    input.disabled = false;
  });
  return h('label', { class: 'switch' }, input, h('span', { class: 'track', 'aria-hidden': 'true' }));
}

// ---------------------------------------------------------------- popover menus

let openMenu = null;
let menuAnchor = null;
export function closeMenu({ refocus = false } = {}) {
  if (!openMenu) return;
  openMenu.remove();
  openMenu = null;
  const anchor = menuAnchor;
  menuAnchor = null;
  if (anchor) {
    anchor.removeAttribute('aria-expanded');
    if (refocus && anchor.isConnected) anchor.focus();
  }
}
// A click on the button that opened the menu closes it (instead of closing and opening it again).
let swallowAnchorClick = null;
document.addEventListener('pointerdown', (e) => {
  if (openMenu && !openMenu.contains(e.target)) {
    swallowAnchorClick = menuAnchor && menuAnchor.contains(e.target) ? menuAnchor : null;
    closeMenu();
  }
}, true);
document.addEventListener('click', (e) => {
  if (swallowAnchorClick && swallowAnchorClick.contains(e.target)) { e.stopPropagation(); e.preventDefault(); }
  swallowAnchorClick = null;
  if (openMenu && !openMenu.contains(e.target)) closeMenu();
}, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && openMenu) { e.preventDefault(); closeMenu({ refocus: true }); } });

/**
 * Shows a menu of [{label, icon, onclick, danger}] next to `anchor` (an element, or an {x,y} point).
 * An entry may bring its own `content` (elements shown instead of icon + label; `label` is then its accessible name)
 * and `cls`. `opts.className` styles the whole menu (the account menu).
 * Keyboard: arrows/Home/End move, Escape closes and returns focus to the anchor, Tab closes.
 */
export function showMenu(anchor, items, opts = {}) {
  closeMenu();
  const isEl = anchor instanceof Element;
  const menu = h('div', { class: `menu ${opts.className ?? ''}`, role: 'menu', 'aria-label': opts.label ?? null },
    items.filter(Boolean).map((it) => it === '-' ? h('hr') : h('button', {
      type: 'button', role: 'menuitem', tabindex: -1, class: [it.danger ? 'danger' : '', it.cls ?? ''].join(' ').trim(),
      'aria-label': it.content ? it.label : null,
      onclick: (e) => {
        e.stopPropagation();
        closeMenu({ refocus: true });
        // Errors of the chosen action (a dialog that failed to load, say) are shown, not lost.
        Promise.resolve().then(() => it.onclick()).catch(showError);
      },
    }, it.content ?? [it.icon ? icon(it.icon) : null, h('span', {}, it.label)])),
  );
  const entries = () => [...menu.querySelectorAll('[role=menuitem]')];
  menu.addEventListener('keydown', (e) => {
    const list = entries();
    const i = list.indexOf(document.activeElement);
    let next = null;
    if (e.key === 'ArrowDown') next = list[(i + 1) % list.length];
    else if (e.key === 'ArrowUp') next = list[(i - 1 + list.length) % list.length];
    else if (e.key === 'Home') next = list[0];
    else if (e.key === 'End') next = list[list.length - 1];
    else if (e.key === 'Tab') { e.preventDefault(); closeMenu({ refocus: true }); return; }
    if (next) { e.preventDefault(); next.focus(); }
  });
  (topDialog() ?? document.body).append(menu); // inside an open dialog (the viewer), else it sits under it
  const r = isEl ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y };
  const mw = menu.offsetWidth;
  const mh = menu.offsetHeight;
  // Opens towards the reading direction's start: under the anchor's right edge (left edge in RTL).
  const rtl = document.documentElement.dir === 'rtl';
  let left = Math.min(rtl ? r.left : r.right - mw, window.innerWidth - mw - 8);
  if (left < 8) left = Math.min(r.left, window.innerWidth - mw - 8);
  let top = r.bottom + 4;
  if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 4);
  menu.style.left = `${Math.max(8, left)}px`;
  menu.style.top = `${top}px`;
  openMenu = menu;
  // Focus goes back to the button (or the row that was right-clicked) when the menu closes.
  menuAnchor = isEl ? anchor : (document.activeElement !== document.body ? document.activeElement : null);
  if (isEl) anchor.setAttribute('aria-expanded', 'true');
  entries()[0]?.focus();
}

export function copyText(text) {
  const done = () => toast(t('Copied to clipboard'));
  // Plain http:// addresses other than localhost (most home servers) have no clipboard API: the older copy command
  // works there; if that fails too, the text is shown to copy by hand. (Copy used to do nothing at all.)
  const fallback = () => {
    const area = h('textarea', { readonly: true, 'aria-hidden': 'true', style: { position: 'fixed', top: '-1000px', opacity: '0' } }, text);
    (topDialog() ?? document.body).append(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    area.remove();
    if (ok) done();
    else promptDialog(t('Copy this'), t('Text'), text);
  };
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, fallback);
  else fallback();
}

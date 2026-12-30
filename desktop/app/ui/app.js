// The Cloudy window. A sidebar (account switcher, the pages, the account's state and storage) and the page next to it:
// Overview, Sync folders, Activity, Accounts, Settings. An account that is not signed in or has no folder yet shows its
// sign-in or setup instead of its pages; the very first sign-in fills the whole window (Server → Sign in → Folders).
// Everything comes from the Rust core through `cloudy.call` (bridge.js → the shell's `cloudy` command) and `cloudy.onUpdate`.
import { t, h, icon, tile, badge, syncIcon, fileIcon, size, count, plural, dayLabel, clock, when, shortWhen, avatar, cleanError, showMenu, shownName } from './ui.js';

const cloudy = window.cloudy;
const app = document.getElementById('app');
const live = document.getElementById('live'); // screen readers: status changes are announced here
const isMac = cloudy.platform === 'darwin';
// macOS: the window's title bar is part of the page; this strip moves the window, as a title bar does.
if (isMac) {
  document.documentElement.classList.add('mac');
  const strip = document.createElement('div');
  strip.className = 'mac-titlebar';
  strip.setAttribute('data-tauri-drag-region', '');
  document.body.prepend(strip);
}
if (cloudy.platform === 'linux') document.documentElement.classList.add('flat'); // no soft shadows (tokens.css)
const isWin = cloudy.platform === 'win32';
const sep = isWin ? '\\' : '/';

let state = null;
const ui = {
  page: 'overview', // overview | folders | transfers | activity | conflicts | accounts | settings
  tab: 'general', // Settings: general | sync | about
  current: null, // the account shown in the window
  adding: false, // signing in to another account
  ob: { step: 'server', server: '', version: '', secure: true, twoFactor: false }, // the sign-in steps
  activity: { query: '', kind: 'all' },
  transfers: 'all', // all | active | waiting | failed | done
  conflict: null, // the conflict shown (its copy's path: one file can have several)
  choice: 'both',
  copied: false, // About: the version was just copied
  legal: null, // About: the license page shown ('license' | 'third-party')
};
let view = ''; // what is drawn: "<page>:<account>" (redrawn from scratch when it changes)
let announced = '';

/** The shown account (the first one when the chosen one is gone). */
const acc = () => state.accounts.find((a) => a.id === ui.current) ?? state.accounts[0] ?? null;
/** A path in the home folder as "~/…" (shorter; the full path is in its tooltip). Windows paths use backslashes. */
const tilde = (p) => (state.home && p && (p === state.home || p.startsWith(state.home + '/') || p.startsWith(state.home + '\\')) ? '~' + p.slice(state.home.length) : p);
const parentOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const nameOf = (p) => p.slice(p.lastIndexOf('/') + 1);
const fileManager = isMac ? t('Finder') : isWin ? t('File Explorer') : t('the file manager');

// ---------------------------------------------------------------- data the pages ask for

/** Per account: the Overview numbers ({summary, free}) and the server's top-level folders ({list, error}). */
const numbers = new Map();
const serverFolders = new Map();
const asking = new Map();
/** Sync folders page: the rows opened per account (paths), and the server's folders inside each ({list, error}). */
const openFolders = new Map();
const subFolders = new Map();
let subVersion = 0;
const subKey = (a, p) => `${a.id}\0${p}`;

function wantSub(a, p, again = false) {
  const k = subKey(a, p);
  const have = subFolders.get(k);
  if ((have && !again) || asking.has(`s:${k}`)) return have;
  asking.set(`s:${k}`, cloudy.call('folders', a.id, p).then((list) => subFolders.set(k, { list, error: null }),
    (e) => subFolders.set(k, { list: null, error: cleanError(e) })).finally(() => { asking.delete(`s:${k}`); subVersion++; render(); }));
  return have;
}

/** Asks again for an account's numbers when what they depend on changed; while syncing every half second, with many files (slow to count) every 3. */
function wantNumbers(a) {
  const open = [...(openFolders.get(a.id) ?? [])];
  const key = [a.status?.phase, a.status?.done, a.status?.lastSync, a.problems?.length, a.excluded.join('\0'), a.activity?.[0]?.time, open.join('\0')].join('|');
  const have = numbers.get(a.id);
  if ((have && have.key === key) || asking.has(`n:${a.id}`)) return have;
  const wait = have && a.status?.phase === 'syncing' ? have.at + ((have.summary?.files ?? 0) > 5000 ? 3000 : 500) - Date.now() : 0;
  if (wait > 0) { // asked a moment ago: ask again when the wait is over (no update may come then)
    if (!have.later) have.later = setTimeout(() => { have.later = null; have.at = 0; render(); }, wait);
    return have;
  }
  asking.set(`n:${a.id}`, cloudy.call('overview', a.id, open).then((n) => {
    numbers.set(a.id, { ...n, key, at: Date.now() });
  }, () => numbers.set(a.id, { summary: null, free: null, key, at: Date.now() })).finally(() => { asking.delete(`n:${a.id}`); render(); }));
  return have;
}

function wantFolders(a, again = false) {
  if (!a.signedIn) return null;
  const have = serverFolders.get(a.id);
  if ((have && !again) || asking.has(`f:${a.id}`)) return have;
  asking.set(`f:${a.id}`, cloudy.call('folders', a.id).then((list) => serverFolders.set(a.id, { list, error: null }),
    (e) => serverFolders.set(a.id, { list: have?.list ?? null, error: cleanError(e) })).finally(() => { asking.delete(`f:${a.id}`); render(); }));
  return have;
}

// ---------------------------------------------------------------- rendering

/** Parts of a page, each rebuilt only when the values it depends on change (keeps focus, scroll and animations). */
const parts = {};
const same = (a, b) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
function part(name, deps, build) {
  const p = parts[name];
  if (p && same(p.deps, deps)) return p.el;
  const el = build() || h('div', { class: 'hidden' }); // a placeholder keeps the part's place in the page
  if (p?.el.isConnected) p.el.replaceWith(el);
  parts[name] = { deps, el };
  return el;
}

/** Sets an element's children, only when they differ (moving nodes loses focus and restarts animations). */
function fill(el, kids) {
  const list = kids.flat(Infinity).filter(Boolean);
  if (el.children.length !== list.length || list.some((k, i) => el.children[i] !== k)) el.replaceChildren(...list);
  return el;
}
/** The page's own box: made once per page, its parts kept in place on every redraw. */
const pageBox = (cls, ...kids) => fill(part('page', [cls], () => h('div', { class: cls })), kids);

function whatToShow() {
  const a = acc();
  // Settings and About are about this computer: they open without an account too.
  if (!a && !ui.adding && ui.page === 'settings') return { kind: 'settings', id: 'none' };
  if (!a || ui.adding) return { kind: 'signin', id: 'new' };
  if (ui.page === 'accounts' || ui.page === 'settings') return { kind: ui.page, id: a.id };
  if (!a.signedIn) return { kind: 'signin', id: a.id };
  if (!a.configured) return { kind: 'setup', id: a.id };
  return { kind: ui.page, id: a.id };
}

let mainEl = null;
function render() {
  if (!state) return;
  const { kind, id } = whatToShow();
  if (id !== 'new' && id !== 'none') ui.current = id;
  const key = `${kind}:${id}:${ui.tab}`;
  const form = kind === 'signin' || kind === 'setup';
  // No account syncs yet: the sign-in steps fill the whole window.
  const first = form && !state.accounts.some((a) => a.configured);
  const again = key === view;
  // Forms keep what is being typed: drawn once per visit.
  if (again && form) { if (!first) sidebar(); return; }
  const focused = again ? document.activeElement?.dataset?.key : null;
  const y = mainEl?.scrollTop ?? 0;
  if (!again) {
    view = key;
    for (const k in parts) if (k !== 'side') delete parts[k];
    if (kind === 'signin') resetSignIn();
  }
  const body = PAGES[kind]();
  if (!again) {
    if (first) {
      delete parts.side;
      mainEl = null;
      app.replaceChildren(h('main', { class: 'main bare' }, body));
    } else {
      mainEl = h('main', { class: 'main' }, body);
      delete parts.side;
      app.replaceChildren(h('div', { class: 'shell' }, sidebar(), mainEl));
    }
  } else if (!first) {
    sidebar();
    mainEl.scrollTop = y;
  }
  if (focused && document.activeElement?.dataset?.key !== focused) app.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  watchTransfers(kind === 'transfers' ? id : null);
  const a = acc();
  const say = a?.configured ? `${a.id}|${a.status?.phase ?? ''}|${a.status?.phase === 'syncing' ? '' : a.statusText}` : '';
  if (say !== announced) { announced = say; live.textContent = a?.configured ? shownName(a.statusText) : ''; }
}

function go(page, opts = {}) {
  ui.page = page;
  if (opts.tab) ui.tab = opts.tab;
  if (opts.account) ui.current = opts.account;
  ui.adding = false;
  render();
  mainEl?.scrollTo(0, 0);
}

// ---------------------------------------------------------------- sidebar

/** How an account is doing: the colour of its state. */
function tone(a) {
  const p = a.status?.phase;
  if (!a.signedIn || ['error', 'auth', 'offline'].includes(p)) return 'bad';
  if (a.paused || !a.configured) return 'paused';
  if (p === 'syncing') return 'busy';
  return a.problems?.length ? 'warn' : 'ok';
}
const TONE_ICON = { ok: 'synced', busy: 'syncing', paused: 'paused', warn: 'failed', bad: 'failed' };

const NAV = [
  ['overview', 'layout-dashboard', 'Overview'],
  ['web', 'globe', 'My files'],
  ['folders', 'folder-sync', 'Sync folders'],
  ['transfers', 'arrow-down-up', 'Transfers'],
  ['activity', 'history', 'Activity'],
  ['conflicts', 'git-compare-arrows', 'Conflicts'],
  ['accounts', 'users-round', 'Accounts'],
  ['settings', 'settings', 'Settings'],
];

function sidebar() {
  const a = acc();
  const deps = [ui.page, ui.adding, a?.id, a?.conflicts, a?.label, a?.host, a?.avatar, a && tone(a), a?.statusText, a?.storage?.used, a?.storage?.quota,
    state.accounts.length, ...state.accounts.flatMap((x) => [x.id, x.label, x.avatar, tone(x)])];
  return part('side', deps, () => {
    const switcher = h('button', {
      class: 'acct-switch', 'data-key': 'switch', 'aria-haspopup': 'menu',
      'aria-label': a ? t('{name} on {host}. Switch account', { name: a.label, host: a.host }) : t('Accounts'),
      onclick: (e) => accountMenu(e.currentTarget),
    }, a && avatar(a), h('span', { class: 'who' }, h('b', { class: 'ellipsis' }, a?.label ?? t('Add an account')), a && h('small', { class: 'ellipsis' }, a.host)), icon('chevrons-up-down'));
    const items = NAV.map(([page, ic, label]) => h('button', {
      class: 'nav', 'data-key': `nav:${page}`,
      'aria-current': !ui.adding && ui.page === page ? 'page' : null,
      onclick: () => (page === 'web' ? a && cloudy.call('openWeb', a.id) : go(page)),
      title: page === 'web' ? t('Opens Cloudy in your browser') : null,
    }, tile(ic, page), h('span', {}, t(label)), page === 'web' && h('span', { class: 'trail' }, icon('arrow-up-right')),
    page === 'conflicts' && a?.conflicts > 0 && h('span', { class: 'count', 'aria-label': plural(a.conflicts, '{count} to review', '{count} to review') }, count(a.conflicts))));
    const s = a?.storage;
    const foot = a && h('div', { class: 'foot' },
      h('div', { class: 'state' }, syncIcon(TONE_ICON[tone(a)]), h('span', { class: 'ellipsis', title: a.statusText }, a.configured ? a.statusText : a.signedIn ? t('Not set up yet') : t('Signed out'))),
      s && h('div', { class: 'quota' }, h('span', {}, t('Storage')), h('span', { class: 'tnum ellipsis' }, s.quota ? t('{used} of {quota}', { used: size(s.used), quota: size(s.quota) }) : t('{used} used', { used: size(s.used) }))),
      s?.quota && h('div', { class: 'progress', role: 'progressbar', 'aria-label': t('Storage used'), 'aria-valuenow': String(Math.round((s.used / s.quota) * 100)), 'aria-valuemin': '0', 'aria-valuemax': '100' },
        h('span', { style: `width:${Math.min(100, (s.used / s.quota) * 100).toFixed(1)}%` })));
    return h('nav', { class: 'side', 'aria-label': t('Cloudy') }, switcher, items, foot);
  });
}

function accountMenu(anchor) {
  showMenu(anchor, [
    ...state.accounts.map((x) => [h('span', { class: 'who' }, x.label, h('small', {}, `${x.user} · ${x.host}`)), avatar(x, 'xs'),
      () => { ui.current = x.id; ui.adding = false; if (ui.page === 'accounts' || ui.page === 'settings') ui.page = 'overview'; render(); },
      { checked: x.id === acc()?.id && !ui.adding, tall: true }]),
    '-',
    [t('Add account'), 'user-plus', () => { ui.adding = true; render(); }],
    [t('Manage accounts'), 'users-round', () => go('accounts')],
  ], { label: t('Accounts'), minWidth: true });
}

// ---------------------------------------------------------------- pages

const PAGES = {
  overview: overviewPage,
  folders: foldersPage,
  transfers: transfersPage,
  activity: activityPage,
  conflicts: conflictsPage,
  accounts: accountsPage,
  settings: settingsPage,
  signin: signInPage,
  setup: setupPage,
};

/** The big line and the line under it on the Overview. */
function headline(a) {
  const s = a.status;
  const p = s?.phase;
  const last = s?.lastSync ? t('Last synced {time}', { time: when(s.lastSync) }) : null;
  if (p === 'auth') return [t('Cloudy signed you out'), t('Sign in again to keep {path} in sync.', { path: tilde(a.folder) })];
  if (p === 'offline') return [t('Can’t reach the server'), a.statusDetail ? t('Cloudy keeps trying. {reason}', { reason: a.statusDetail }) : t('Cloudy keeps trying.')];
  if (p === 'error') return [a.statusText, a.statusDetail ?? ''];
  if (p === 'paused' || a.paused) return [t('Syncing is paused'), [t('Changes wait until you resume.'), last].filter(Boolean).join(' · ')];
  if (p === 'syncing') return [s.total ? plural(s.total, 'Syncing {count} item', 'Syncing {count} items') : t('Checking for changes…'), s.total ? t('{done} of {total} done', { done: count(s.done), total: count(s.total) }) : ''];
  if (!s) return [t('Starting…'), ''];
  const watching = t('Watching {path} for changes', { path: tilde(a.folder) });
  if (a.problems?.length) return [plural(a.problems.length, '{count} item could not be synced', '{count} items could not be synced'), [last, watching].filter(Boolean).join(' · ')];
  return [t('Everything is up to date'), [last, watching].filter(Boolean).join(' · ')];
}

function overviewPage() {
  const a = acc();
  const n = wantNumbers(a);
  const sf = wantFolders(a);
  const s = a.status;
  const syncing = s?.phase === 'syncing';
  const [title, sub] = headline(a);

  const head = part('o-head', [a.id, a.paused, syncing], () => h('div', { class: 'head' },
    h('h1', {}, t('Overview')),
    h('div', { class: 'actions' },
      h('button', { class: 'btn secondary', 'data-key': 'open', onclick: () => cloudy.call('openFolder', a.id) }, icon('folder-open'), t('Open folder')),
      !syncing && h('button', { class: 'btn secondary', 'data-key': 'sync', disabled: a.paused, onclick: () => cloudy.call('syncNow', a.id) }, icon('refresh-cw'), t('Sync now')),
      !syncing && pauseButton(a))));

  const progress = syncing && s.total > 0;
  const status = part('o-status', [a.id, a.conflicts, tone(a), title, sub, progress && s.done, progress && s.total, syncing && s.current, a.problems?.length, s?.phase, a.paused], () =>
    h('section', { class: `card status ${tone(a)} ${progress ? 'top' : ''}`, 'aria-label': t('Status') },
      badge(TONE_ICON[tone(a)]),
      h('div', { class: 'grow' },
        h('h2', {}, title),
        sub && h('p', { class: 'ellipsis', title: sub }, sub),
        progress && h('div', { class: 'progress', role: 'progressbar', 'aria-label': title, 'aria-valuenow': String(s.done), 'aria-valuemin': '0', 'aria-valuemax': String(s.total) },
          h('span', { style: `width:${((s.done / s.total) * 100).toFixed(1)}%` })),
        syncing && s.current && h('div', { class: 'now' }, h('span', { class: 'ellipsis', dir: 'auto', title: s.current }, s.current))),
      h('div', { class: 'side-actions' },
        a.conflicts > 0 && h('button', { class: 'chip warning', 'data-key': 'see-conflicts', onclick: () => go('conflicts') },
          syncIcon('conflict'), plural(a.conflicts, '{count} edit to review', '{count} edits to review')),
        s?.phase === 'auth' && h('button', { class: 'btn primary', 'data-key': 'reauth', onclick: () => cloudy.call('signInAgain', a.id) }, t('Sign in again')),
        a.problems?.length > 0 && s?.phase !== 'syncing' && h('button', { class: 'chip warning', 'data-key': 'see-problems', onclick: () => document.getElementById('problems')?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }) },
          icon('triangle-alert'), plural(a.problems.length, '{count} to look at', '{count} to look at')),
        syncing && pauseButton(a, t('Pause syncing')))));

  const sum = n?.summary;
  const topDirs = sum ? Object.values(sum.top).filter((x) => x.dir).length : 0;
  const stats = part('o-stats', [a.id, sum?.files, sum?.bytes, topDirs, n?.free, a.host, a.secure, a.serverVersion, syncing && s.total - s.done], () => h('div', { class: 'stats' },
    h('section', { class: 'card stat' },
      h('span', { class: 'lbl' }, icon('files'), t('Synced files')),
      h('span', { class: 'val' }, sum ? count(sum.files) : '—'),
      h('span', { class: 'sub' }, syncing && s.total > s.done ? plural(s.total - s.done, '{count} more on the way', '{count} more on the way') : sum ? plural(topDirs, 'In {count} folder', 'In {count} folders') : '')),
    h('section', { class: 'card stat' },
      h('span', { class: 'lbl' }, icon('hard-drive'), t('Local size')),
      h('span', { class: 'val' }, sum ? size(sum.bytes) : '—'),
      h('span', { class: 'sub' }, n?.free != null ? t('{free} free on this disk', { free: size(n.free) }) : '')),
    h('section', { class: 'card stat' },
      h('span', { class: 'lbl' }, icon('server'), t('Connected to')),
      h('span', { class: 'val sm ellipsis', title: a.server }, a.host),
      h('span', { class: 'sub' }, icon(a.secure ? 'lock' : 'network', 'xs'),
        [a.secure ? t('HTTPS') : t('Local network'), a.serverVersion && t('Cloudy server {version}', { version: a.serverVersion })].filter(Boolean).join(' · ')))));

  const folders = part('o-folders', [a.id, sf?.list, sf?.error, a.excluded.join('\0'), sum && JSON.stringify(sum.top)], () => h('section', { class: 'card' },
    h('div', { class: 'card-h' }, h('h2', {}, t('Sync folders')), h('button', { class: 'link', 'data-key': 'to-folders', onclick: () => go('folders') }, t('Choose folders'), icon('chevron-right'))),
    folderRows(a, sum, sf, 6)));

  const recent = part('o-activity', [a.id, a.activity?.[0], a.activity?.length], () => h('section', { class: 'card' },
    h('div', { class: 'card-h' }, h('h2', {}, t('Recent activity')), h('button', { class: 'link', 'data-key': 'to-activity', onclick: () => go('activity') }, t('See all'), icon('chevron-right'))),
    h('div', { class: 'rows' }, a.activity?.length
      ? a.activity.slice(0, 5).map((x) => h('div', { class: 'r' }, fileIcon(nameOf(x.path), x.kind === 'folder'),
        h('div', { class: 'txt' }, h('b', { dir: 'auto', title: x.path }, nameOf(x.path)), h('small', { dir: 'auto' }, [t(KINDS[x.kind]?.[0] ?? x.kind), where(x.path)].join(' · '))),
        h('span', { class: 'end tnum' }, shortWhen(x.time))))
      : h('p', { class: 'empty' }, t('Nothing yet. Changes on either side show up here.')))));

  const problems = part('o-problems', [a.problems], () => a.problems?.length > 0 && h('section', { class: 'card', id: 'problems' },
    h('div', { class: 'card-h' }, h('h2', {}, plural(a.problems.length, '{count} item is not synced', '{count} items are not synced')),
      a.problems.length > 50 && h('small', {}, t('Showing 50 of {count}', { count: count(a.problems.length) }))),
    h('div', { class: 'rows' }, a.problems.slice(0, 50).map((p) => h('div', { class: 'r' }, fileIcon(nameOf(p.path), false),
      h('div', { class: 'txt' }, h('b', { dir: 'auto', title: p.path }, nameOf(p.path)), h('small', {}, `${where(p.path)} · ${p.message}`)))))));

  const cols = fill(part('o-cols', [], () => h('div', { class: 'cols' })), [folders, recent]);
  return pageBox('page', head, status, stats, cols, problems);
}

function pauseButton(a, label) {
  return h('button', { class: 'btn secondary', 'data-key': 'pause', onclick: () => cloudy.call(a.paused ? 'resume' : 'pause', a.id) },
    icon(a.paused ? 'play' : 'pause'), a.paused ? t('Resume') : label ?? t('Pause'));
}

/** "Documents", or "My files" for the top level. */
const where = (p) => parentOf(p) || t('My files');

const inside = (p, dir) => p.length > dir.length && p.startsWith(dir) && p[dir.length] === '/';
/** Turned off itself or inside a turned-off folder. */
const isOff = (a, p) => a.excluded.some((e) => e === p || inside(p, e));
/** Synced, with a folder somewhere inside it turned off. */
const isPartly = (a, p) => !isOff(a, p) && a.excluded.some((e) => inside(e, p));

/** One folder row: what is synced of it and how it is doing (`x`: the engine's numbers, `serverSize` from the listing). */
function folderInfo(a, path, name, x, serverSize) {
  const off = isOff(a, path);
  const partly = !off && isPartly(a, path);
  const st = off ? ['online-only', t('Server only')]
    : x?.problems ? ['failed', plural(x.problems, '{count} not synced', '{count} not synced')]
      : x?.busy ? ['syncing', t('Syncing')]
        : !x ? ['syncing', a.status?.phase === 'syncing' ? t('Syncing') : t('Waiting')]
          : a.paused ? ['paused', t('Paused')]
            : partly ? ['synced', t('Partly synced')] : ['synced', t('Up to date')];
  const bytes = off ? serverSize ?? null : x?.bytes ?? null;
  const sizeText = bytes == null ? '—' : partly && serverSize != null && serverSize > bytes ? t('{part} of {whole}', { part: size(bytes), whole: size(serverSize) }) : size(bytes);
  return { path, name, off, partly, items: off ? null : x?.items ?? null, bytes, sizeText, st };
}

/** The folders inside `dir` ('' = the top): the server's, the ones only here, and turned-off ones the server lost. */
function childFolders(a, dir, serverList, local) {
  const names = new Map();
  for (const f of serverList ?? []) names.set(f.name, f.size);
  if (local) for (const [name, x] of Object.entries(local)) if (x.dir && !names.has(name)) names.set(name, null);
  for (const e of a.excluded) {
    const rest = dir ? (inside(e, dir) ? e.slice(dir.length + 1) : null) : e;
    if (rest && !rest.includes('/') && !names.has(rest)) names.set(rest, null);
  }
  return [...names].sort((x, y) => x[0].localeCompare(y[0])).map(([name, serverSize]) => {
    const path = dir ? `${dir}/${name}` : name;
    return folderInfo(a, path, name, local?.[name], serverSize);
  });
}

/** The top-level folders of an account: what is synced of each, and how it is doing. */
const topFolders = (a, sum, sf) => childFolders(a, '', sf?.list, sum?.top);

function folderRows(a, sum, sf, max) {
  const list = topFolders(a, sum, sf);
  if (!list.length) return h('div', { class: 'rows' }, h('p', { class: 'empty' }, sf?.error ? t('Could not load the folders: {message}', { message: sf.error }) : sf || sum ? t('No folders yet. Files at the top of My files are synced.') : t('Loading…')));
  return h('div', { class: 'rows' }, list.slice(0, max).map((f) => h('div', { class: 'r' }, fileIcon(f.name, true),
    h('div', { class: 'txt' }, h('b', { dir: 'auto' }, f.name), h('small', {}, f.off ? t('Kept only on the server') : [f.items != null && plural(f.items, '{count} item', '{count} items'), f.bytes != null && size(f.bytes)].filter(Boolean).join(' · '))),
    h('span', { class: 'stat-word' }, syncIcon(f.st[0]), f.off ? t('Not synced') : f.st[1]))),
  list.length > max && h('div', { class: 'r' }, h('button', { class: 'link', onclick: () => go('folders') }, plural(list.length - max, '{count} more folder', '{count} more folders'), icon('chevron-right'))));
}

// ---------------------------------------------------------------- Sync folders

function foldersPage() {
  const a = acc();
  const n = wantNumbers(a);
  const sf = wantFolders(a);
  const sum = n?.summary;
  const s = a.status;
  const open = openFolders.get(a.id) ?? new Set();

  const head = part('f-head', [a.id, a.paused], () => h('div', { class: 'head' },
    h('h1', {}, t('Sync folders')),
    h('div', { class: 'actions' }, pauseButton(a),
      h('button', { class: 'btn secondary', 'data-key': 'rescan', disabled: a.paused, title: t('Look through every folder again now'), onclick: () => {
        cloudy.call('syncNow', a.id);
        wantFolders(a, true);
        for (const p of open) wantSub(a, p, true);
      } }, icon('refresh-cw'), t('Rescan')))));

  const mapping = part('f-map', [a.id, a.folder, sum?.bytes, sum?.files, n?.free, a.host, a.storage?.used, tone(a), a.statusText, s?.lastSync], () => h('section', { class: 'card' },
    h('div', { class: 'map' },
      h('div', { class: 'end-box' }, h('span', { class: 'ic' }, icon('laptop')),
        h('div', { class: 'txt' }, h('small', {}, t('On this computer')), h('b', { class: 'mono', dir: 'ltr', title: a.folder }, tilde(a.folder)),
          h('small', {}, [sum && size(sum.bytes), n?.free != null && t('{free} free', { free: size(n.free) })].filter(Boolean).join(' · '))),
        h('button', { class: 'btn secondary sm', 'data-key': 'change-folder', onclick: () => changeFolder(a) }, t('Change…'))),
      h('span', { class: 'arrow', 'aria-label': t('Synced both ways'), role: 'img' }, icon('arrow-left-right')),
      h('div', { class: 'end-box' }, h('span', { class: 'ic' }, icon('cloud')),
        h('div', { class: 'txt' }, h('small', {}, t('On {host}', { host: a.host })), h('b', {}, t('My files')),
          h('small', {}, a.storage ? t('{used} in your account', { used: size(a.storage.used) }) : '')),
        h('button', { class: 'btn secondary sm', 'data-key': 'open-web', onclick: () => cloudy.call('openWeb', a.id) }, icon('arrow-up-right'), t('Open')))),
    h('div', { class: 'map-foot' }, syncIcon(TONE_ICON[tone(a)]),
      h('span', { class: 'grow ellipsis' }, [t('Two-way sync'), a.statusText, s?.lastSync && s.phase !== 'syncing' && t('last synced {time}', { time: when(s.lastSync).toLowerCase() })].filter(Boolean).join(' · ')),
      h('button', { class: 'btn danger-text sm', 'data-key': 'stop-syncing', onclick: () => stopSyncingDialog(a, sum) }, t('Stop syncing this account…')))));

  const tree = part('f-tree', [a.id, sf?.list, sf?.error, a.excluded.join('\0'), sum && JSON.stringify([sum.top, sum.sub]), a.paused, s?.phase, [...open].join('\0'), subVersion], () => {
    const top = topFolders(a, sum, sf);
    const rows = [];
    const add = (f, depth) => {
      const isOpen = open.has(f.path);
      const box = h('input', {
        type: 'checkbox', class: 'check', 'data-key': `folder:${f.path}`, checked: !f.off && !f.partly, indeterminate: f.partly,
        'aria-label': t('Sync {name}', { name: f.name }),
        onchange: (e) => toggleFolder(a, f.path, e.target.checked, e.target),
      });
      const twisty = h('button', {
        class: 'twisty', 'data-key': `open:${f.path}`, 'aria-expanded': String(isOpen), 'aria-label': t('Folders in {name}', { name: f.name }),
        onclick: () => { const set = openFolders.get(a.id) ?? new Set(); if (set.has(f.path)) { for (const p of [...set]) if (p === f.path || inside(p, f.path)) set.delete(p); } else set.add(f.path); openFolders.set(a.id, set); render(); },
      }, icon(isOpen ? 'chevron-down' : 'chevron-right'));
      rows.push(h('div', { class: `tr ${f.off ? 'off' : ''}`, role: 'row' },
        h('div', { class: 'nm', role: 'cell', style: depth ? `padding-inline-start:${depth * 28}px` : '' }, twisty,
          h('label', { class: 'lab' }, box, fileIcon(f.name, true), h('b', { dir: 'auto' }, f.name))),
        h('span', { class: 'num', role: 'cell' }, f.items != null ? plural(f.items, '{count} item', '{count} items') : '—'),
        h('span', { class: 'num', role: 'cell' }, f.sizeText),
        h('span', { class: 'stat-word', role: 'cell' }, syncIcon(f.st[0]), f.st[1])));
      if (!isOpen) return;
      const got = wantSub(a, f.path);
      const kids = got?.list ? childFolders(a, f.path, got.list, sum?.sub?.[f.path]) : [];
      const pad = `padding-inline-start:${(depth + 1) * 28 + 36}px`;
      if (!got) rows.push(h('div', { class: 'tr sub-note', role: 'row' }, h('span', { role: 'cell', style: pad }, t('Loading folders…'))));
      else if (got.error) rows.push(h('div', { class: 'tr sub-note', role: 'row' }, h('span', { role: 'cell', style: pad }, t('Could not load the folders: {message}', { message: got.error }), ' ', h('button', { class: 'link', onclick: () => wantSub(a, f.path, true) }, t('Try again')))));
      else if (!kids.length) rows.push(h('div', { class: 'tr sub-note', role: 'row' }, h('span', { role: 'cell', style: pad }, t('No folders inside. Its files follow the box above.'))));
      for (const k of kids) add(k, depth + 1);
    };
    for (const f of top) add(f, 0);
    const body = !top.length
      ? h('p', { class: 'note' }, sf?.error ? h('span', {}, t('Could not load the folders: {message}', { message: sf.error }), ' ', h('button', { class: 'link', onclick: () => wantFolders(a, true) }, t('Try again')))
        : sf ? t('There are no folders in My files yet. Everything is synced.') : t('Loading folders…'))
      : rows;
    return h('section', { class: 'card tree' },
      h('div', { class: 'card-h' }, h('h2', {}, t('Choose folders')), h('small', {}, t('Folders you turn off stay on the server and leave this computer (to the Trash).'))),
      top.length > 0 && h('div', { class: 'th', role: 'row' }, h('span', { role: 'columnheader' }, t('Name')), h('span', { role: 'columnheader' }, t('Items')), h('span', { role: 'columnheader' }, t('Size')), h('span', { role: 'columnheader' }, t('Status'))),
      h('div', { role: 'rowgroup' }, body),
      h('div', { class: 'card-foot' }, icon('info'), h('span', {}, t('Files at the top of My files are always synced. Turned-off folders that still have changes not on the server yet are kept.'))));
  });
  return pageBox('page', head, mapping, tree);
}

/**
 * The folders not synced after ticking or unticking `p`. Unticking turns off `p` with everything inside it. Ticking a
 * folder inside a turned-off one turns on the way down to it only: the other folders along the way stay off (their
 * listings are on screen, else null: what else is in there is not known).
 */
function nextExcluded(a, p, on) {
  let list = a.excluded.filter((e) => e !== p && !inside(e, p));
  if (!on) return [...list, p];
  const above = list.find((e) => inside(p, e));
  if (!above) return list;
  list = list.filter((e) => e !== above);
  let at = above;
  for (const step of p.slice(above.length + 1).split('/')) {
    const here = subFolders.get(subKey(a, at))?.list;
    if (!here) return null;
    for (const f of here) if (f.name !== step) list.push(`${at}/${f.name}`);
    at = `${at}/${step}`;
  }
  return list;
}

async function toggleFolder(a, p, on, box) {
  const name = nameOf(p);
  if (!on && !await cloudy.ask(t('Stop syncing “{name}”? Its files leave this computer (to the Trash) and stay on the server.', { name }))) {
    box.checked = !isOff(a, p) && !isPartly(a, p);
    box.indeterminate = isPartly(a, p);
    return;
  }
  const list = nextExcluded(a, p, on);
  if (!list) { box.checked = false; cloudy.tell(t('Open the folders above it first, then try again.')); return; }
  await cloudy.call('setExcluded', a.id, list).catch((e) => cloudy.tell(cleanError(e)));
}

/** "Stop syncing this account…": keeps the sign-in; the files stay unless the box is ticked (then only synced ones go). */
function stopSyncingDialog(a, sum) {
  const folder = tilde(a.folder);
  const here = h('small', {});
  const say = (remove) => {
    here.textContent = remove
      ? t('Files that are exactly as on the server go to the Trash. Files that are not on the server yet stay in {folder}.', { folder })
      : sum ? t('The {count} files ({size}) stay in {folder}. They are no longer updated.', { count: count(sum.files), size: size(sum.bytes), folder })
        : t('Your files stay in {folder}. They are no longer updated.', { folder });
  };
  say(false);
  const remove = h('input', { type: 'checkbox', class: 'check', 'data-key': 'remove-local', onchange: (e) => say(e.target.checked) });
  const error = h('p', { class: 'error', role: 'alert' });
  const stop = h('button', { class: 'btn primary', type: 'submit', value: 'stop', 'data-key': 'confirm-stop' }, t('Stop syncing'));
  const dlg = h('dialog', { class: 'sheet stop', 'aria-labelledby': 'stop-title' },
    h('form', {
      method: 'dialog',
      async onsubmit(e) {
        if (e.submitter?.value !== 'stop') return;
        e.preventDefault();
        stop.disabled = true;
        const r = await cloudy.call('stopSyncing', a.id, remove.checked).catch((err) => ({ error: cleanError(err) }));
        stop.disabled = false;
        if (r?.error) { error.textContent = shownName(r.error); return; }
        dlg.close();
        const left = [r?.kept && plural(r.kept, '{count} file that is not on the server yet stayed in {folder}.', '{count} files that are not on the server yet stayed in {folder}.'),
          r?.refused && plural(r.refused, '{count} file could not be moved to the Trash and stayed in {folder}. Delete it yourself if you no longer need it.', '{count} files could not be moved to the Trash and stayed in {folder}. Delete them yourself if you no longer need them.')].filter(Boolean);
        if (left.length) cloudy.tell(left.join('\n\n').replaceAll('{folder}', () => folder));
      },
    },
    h('h2', { id: 'stop-title' }, t('Stop syncing this account?')),
    h('p', {}, t('Cloudy stops keeping '), h('b', { dir: 'ltr' }, folder), t(' in sync with {host}. You stay signed in and can choose a folder again later.', { host: a.host })),
    h('div', { class: 'two' },
      h('div', { class: 'r' }, icon('laptop'), h('div', { class: 'txt' }, h('b', {}, t('On this computer')), here)),
      h('div', { class: 'r' }, icon('cloud'), h('div', { class: 'txt' }, h('b', {}, t('On {host}', { host: a.host })),
        h('small', {}, t('Nothing is deleted. Your files, versions, shares and links stay as they are.'))))),
    h('label', { class: 'opt top' }, remove, h('span', { class: 'txt' }, h('b', {}, t('Also remove the files from this computer')),
      h('small', {}, t('They go to the Trash, so you can still get them back. Files that are not on the server yet are kept.')))),
    error,
    h('div', { class: 'foot' }, h('button', { class: 'btn secondary', type: 'submit', value: 'cancel' }, t('Cancel')), stop)));
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  stop.focus();
}

// ---------------------------------------------------------------- Transfers

/** The Transfers page asks for the list every second while it is shown (the engine keeps it; nothing is sent otherwise). */
const xfers = new Map();
let polling = null;
function watchTransfers(id) {
  if (polling?.id === id) return;
  if (polling) clearInterval(polling.timer);
  polling = null;
  if (!id) return;
  let last = '';
  const tick = () => cloudy.call('transfers', id).then((x) => {
    const json = JSON.stringify(x);
    if (json === last) return;
    last = json;
    xfers.set(id, x);
    render();
  }, () => {});
  polling = { id, timer: setInterval(tick, 1000) };
  tick();
}

/** "2 min left", "1 h 5 min left". */
function timeLeft(s) {
  if (!Number.isFinite(s) || s <= 0) return '';
  if (s < 60) return t('{n} s left', { n: Math.max(1, Math.round(s)) });
  if (s < 3600) return t('{n} min left', { n: Math.round(s / 60) });
  const h = Math.floor(s / 3600);
  return t('{h} h {m} min left', { h, m: Math.round((s % 3600) / 60) });
}

function transfersPage() {
  const a = acc();
  const x = xfers.get(a.id);
  const f = ui.transfers;
  const n = x ? { active: x.active.length, waiting: x.waiting.count, failed: x.failed.length, done: x.done.count } : null;
  const head = part('t-head', [a.id, a.paused, f, n && JSON.stringify(n)], () => h('div', { class: 'head' },
    h('h1', {}, t('Transfers')),
    h('div', { class: 'actions' },
      h('div', { class: 'seg', role: 'tablist', 'aria-label': t('Show') },
        [['all', 'All'], ['active', 'Active'], ['waiting', 'Waiting'], ['failed', 'Failed'], ['done', 'Completed']].map(([k, label]) => h('button', {
          role: 'tab', 'aria-selected': String(f === k), 'data-key': `xf:${k}`, onclick: () => { ui.transfers = k; render(); },
        }, t(label), n && k !== 'all' && k !== 'done' && n[k] > 0 && h('em', { class: 'tnum' }, count(n[k]))))),
      h('button', { class: 'btn secondary', 'data-key': 'pause', onclick: () => cloudy.call(a.paused ? 'resume' : 'pause', a.id) },
        icon(a.paused ? 'play' : 'pause'), a.paused ? t('Resume') : t('Pause all')))));

  const list = part('t-list', [a.id, f, x && JSON.stringify(x), a.paused, a.configured], () => {
    if (!x) return h('section', { class: 'card' }, h('p', { class: 'list-empty' }, t('Loading…')));
    const show = (k) => f === 'all' || f === k;
    const dir = (tr) => h('span', { class: 'dir' }, icon(tr.up ? 'arrow-up' : 'arrow-down'), tr.up ? t('Upload') : t('Download'));
    const out = [];
    if (show('active') && x.active.length) {
      out.push(h('div', { class: 'grp' }, syncIcon('syncing'), t('Active'), h('em', {}, `· ${t('{n} of {limit} at a time', { n: Math.min(x.active.length, x.limit), limit: x.limit })}`)));
      for (const tr of x.active) {
        const folder = where(tr.path);
        const pct = tr.size ? Math.min(100, (tr.done / tr.size) * 100) : 0;
        const line = tr.batch ? t('Sent with other small files')
          : [t('{done} of {size}', { done: size(tr.done), size: size(tr.size) }), tr.rate > 0 && `${size(tr.rate)}/s`, tr.rate > 0 && timeLeft((tr.size - tr.done) / tr.rate)].filter(Boolean).join(' · ');
        out.push(h('div', { class: 'x' }, fileIcon(nameOf(tr.path), false),
          h('div', { class: 'txt' }, h('b', { dir: 'auto', title: tr.path }, nameOf(tr.path)),
            h('small', { dir: 'auto' }, tr.up ? t('Uploading to {folder}', { folder }) : t('Downloading to {folder}', { folder }))),
          h('div', { class: 'prog' },
            !tr.batch && h('div', { class: 'progress', role: 'progressbar', 'aria-label': nameOf(tr.path), 'aria-valuenow': String(Math.round(pct)), 'aria-valuemin': '0', 'aria-valuemax': '100' },
              h('span', { style: `width:${pct.toFixed(1)}%` })),
            h('small', {}, line)),
          h('div', { class: 'act' }, !tr.batch && h('button', {
            class: 'btn icon-only ghost', 'data-key': `cancel:${tr.path}`, title: t('Cancel'), 'aria-label': t('Cancel {name}', { name: nameOf(tr.path) }),
            onclick: () => cloudy.call('cancelTransfer', a.id, tr.path),
          }, icon('x')))));
      }
    }
    if (show('failed') && x.failed.length) {
      out.push(h('div', { class: 'grp' }, syncIcon('failed'), t('Failed'), h('em', {}, `· ${count(x.failed.length)}`),
        x.failed.length > 1 && h('button', { class: 'link', 'data-key': 'retry-all', onclick: () => cloudy.call('retryTransfers', a.id) }, t('Retry all'))));
      for (const tr of x.failed) {
        out.push(h('div', { class: 'x' }, fileIcon(nameOf(tr.path), false),
          h('div', { class: 'txt' }, h('b', { dir: 'auto', title: tr.path }, nameOf(tr.path)),
            h('small', { class: tr.state === 'cancelled' ? '' : 'err', title: tr.error ?? '' }, tr.state !== 'cancelled' && icon('circle-alert', 'xs'),
              tr.state === 'cancelled' ? t('Cancelled · waits until you choose Retry') : tr.up ? t('Couldn’t upload: {reason}', { reason: tr.error }) : t('Couldn’t download: {reason}', { reason: tr.error }))),
          h('div', { class: 'prog' }, dir(tr)),
          h('div', { class: 'act' }, h('button', { class: 'btn secondary sm', 'data-key': `retry:${tr.path}`, onclick: () => cloudy.call('retryTransfers', a.id, tr.path) }, icon('rotate-ccw'), t('Retry')))));
      }
    }
    if (show('waiting') && x.waiting.count) {
      out.push(h('div', { class: 'grp' }, icon('clock', 'xs'), t('Waiting'),
        h('em', {}, `· ${plural(x.waiting.count, '{count} file', '{count} files')} · ${size(x.waiting.bytes)}`)));
      for (const tr of x.waiting.list) {
        out.push(h('div', { class: 'x compact' }, fileIcon(nameOf(tr.path), false),
          h('div', { class: 'txt' }, h('b', { dir: 'auto', title: tr.path }, nameOf(tr.path)), h('small', { dir: 'auto' }, [where(tr.path), size(tr.size)].join(' · '))),
          h('div', { class: 'prog' }, dir(tr)),
          h('div', { class: 'act' }, !tr.batch && h('button', {
            class: 'btn icon-only ghost', 'data-key': `cancel:${tr.path}`, title: t('Cancel'), 'aria-label': t('Cancel {name}', { name: nameOf(tr.path) }),
            onclick: () => cloudy.call('cancelTransfer', a.id, tr.path),
          }, icon('x')))));
      }
      if (x.waiting.count > x.waiting.list.length) out.push(h('div', { class: 'x more' }, h('span', {}), h('small', {}, plural(x.waiting.count - x.waiting.list.length, 'and {count} more', 'and {count} more'))));
    }
    if (show('done') && x.done.count) {
      out.push(h('div', { class: 'grp' }, syncIcon('synced'), t('Completed today'), h('em', {}, `· ${count(x.done.count)}`),
        h('button', { class: 'link', 'data-key': 'clear-done', onclick: () => cloudy.call('clearCompleted', a.id) }, t('Clear'))));
      for (const tr of x.done.list) {
        out.push(h('div', { class: 'x compact' }, fileIcon(nameOf(tr.path), false),
          h('div', { class: 'txt' }, h('b', { dir: 'auto', title: tr.path }, nameOf(tr.path)), h('small', { dir: 'auto' }, [where(tr.path), size(tr.size)].join(' · '))),
          h('div', { class: 'prog' }, dir(tr)),
          h('div', { class: 'act' }, h('span', { class: 'tnum muted small', title: when(tr.ended) }, clock(tr.ended)))));
      }
      if (x.done.count > x.done.list.length) out.push(h('div', { class: 'x more' }, h('span', {}), h('small', {}, plural(x.done.count - x.done.list.length, 'and {count} more', 'and {count} more'))));
    }
    if (!out.length) {
      const empty = f === 'failed' ? t('Nothing failed.') : f === 'waiting' ? t('Nothing is waiting.') : f === 'done' ? t('Nothing was synced today yet.')
        : a.paused ? t('Syncing is paused. Transfers start again when you resume.') : t('Nothing is moving right now. Files going up or down show here.');
      return h('section', { class: 'card' }, h('p', { class: 'list-empty' }, empty));
    }
    return h('section', { class: 'card xl' }, out);
  });
  return pageBox('page', head, list);
}

// ---------------------------------------------------------------- Conflicts

/** Per account: the pairs with both files' sizes and dates (asked again whenever the count changes). */
const conflictLists = new Map();
function wantConflicts(a) {
  const have = conflictLists.get(a.id);
  if ((have && have.count === a.conflicts) || asking.has(`c:${a.id}`)) return have;
  asking.set(`c:${a.id}`, cloudy.call('conflicts', a.id).then((list) => conflictLists.set(a.id, { list, count: a.conflicts }),
    () => conflictLists.set(a.id, { list: have?.list ?? [], count: a.conflicts })).finally(() => { asking.delete(`c:${a.id}`); render(); }));
  return have;
}

function conflictsPage() {
  const a = acc();
  const have = wantConflicts(a);
  const list = have?.list ?? null;
  let c = list?.find((x) => x.copy === ui.conflict) ?? list?.[0] ?? null;
  if (c && c.copy !== ui.conflict) { ui.conflict = c.copy; ui.choice = 'both'; }
  const head = part('c-head', [], () => h('div', { class: 'head' },
    h('div', {}, h('h1', {}, t('Conflicts')), h('p', {}, t('Files edited on this computer and on the server before they could sync. Cloudy kept both.')))));
  const body = part('c-body', [a.id, list && JSON.stringify(list), ui.conflict, ui.choice, a.host], () => {
    if (!list) return h('section', { class: 'card' }, h('p', { class: 'list-empty' }, t('Loading…')));
    if (!list.length) return h('section', { class: 'card' }, h('div', { class: 'list-empty big' }, syncIcon('synced'),
      h('b', {}, t('Nothing to review')),
      h('span', {}, t('When a file is edited here and on the server before it could sync, Cloudy keeps both and asks you here.'))));
    const rows = h('section', { class: 'card clist', role: 'listbox', 'aria-label': t('Conflicts') }, list.map((x) => h('button', {
      class: 'cr', role: 'option', 'aria-selected': String(x.copy === c.copy), 'data-key': `conflict:${x.copy}`,
      onclick: () => { ui.conflict = x.copy; ui.choice = 'both'; render(); },
    }, fileIcon(nameOf(x.path), false), h('span', { class: 'txt' }, h('b', { dir: 'auto' }, nameOf(x.path)), h('small', {}, `${where(x.path)} · ${when(x.time)}`)), syncIcon('conflict'))));
    const newer = c.server && c.local.mtime !== c.server.mtime ? (c.local.mtime > c.server.mtime ? 'local' : 'server') : null;
    const side = (which, title, ic, name, info, buttons) => h('div', { class: 'side-box' },
      h('div', { class: 'sh' }, icon(ic), h('b', { class: 'ellipsis' }, title), newer === which && h('span', { class: 'chip neutral sm' }, t('Newer'))),
      h('p', { class: 'mono name', dir: 'auto' }, name),
      info ? h('dl', {}, h('div', {}, h('dt', {}, t('Modified')), h('dd', {}, when(info.mtime))), h('div', {}, h('dt', {}, t('Size')), h('dd', {}, size(info.size))))
        : h('p', { class: 'muted small' }, t('A folder on the server, or no longer on this computer.')),
      h('div', { class: 'btns' }, buttons));
    const folder = where(c.path);
    const options = [
      ['both', t('Keep both'), t('Both files stay in {folder}, side by side. Nothing changes.', { folder })],
      ['local', t('Keep this computer’s'), t('Your version replaces {name} on the server. The server’s version stays in its version history.', { name: nameOf(c.path) })],
      ['server', t('Keep the server’s'), t('Your version goes to the Trash on this computer, so you can still get it back.')],
    ];
    const error = h('p', { class: 'error', role: 'alert' });
    const go_ = h('button', { class: 'btn primary', 'data-key': 'resolve', onclick: async () => {
      go_.disabled = true;
      const r = await cloudy.call('resolveConflict', a.id, c.copy, ui.choice).catch((e) => ({ error: cleanError(e) }));
      go_.disabled = false;
      if (r?.error) { error.textContent = shownName(r.error); return; }
      conflictLists.delete(a.id);
      ui.conflict = null;
      render();
    } }, options.find((o) => o[0] === ui.choice)[1]);
    const detail = h('section', { class: 'card cdetail', 'aria-label': nameOf(c.path) },
      h('div', { class: 'ch' }, fileIcon(nameOf(c.path), false), h('div', { class: 'txt' }, h('h2', { dir: 'auto' }, nameOf(c.path)),
        h('small', { dir: 'ltr' }, `${tilde(a.folder + (parentOf(c.path) ? '/' + parentOf(c.path) : ''))} · ${t('edited in two places')}`))),
      h('div', { class: 'sides' },
        side('local', t('This computer'), 'laptop', nameOf(c.copy), c.local, [
          h('button', { class: 'btn secondary sm', onclick: () => itemCall('openItem', a.id, c.copy) }, t('Open')),
          h('button', { class: 'btn secondary sm', onclick: () => itemCall('showItem', a.id, c.copy) }, t('Show in {app}', { app: fileManager }))]),
        side('server', a.host, 'cloud', nameOf(c.path), c.server, [
          c.server && h('button', { class: 'btn secondary sm', onclick: () => itemCall('openItem', a.id, c.path) }, t('Open')),
          h('button', { class: 'btn secondary sm', title: t('Its versions are under ⋯ → Versions'), onclick: () => cloudy.call('openOnWeb', a.id, c.path) }, t('Version history'), icon('arrow-up-right'))])),
      h('div', { class: 'choices', role: 'radiogroup', 'aria-label': t('Which to keep') }, options.map(([k, title, sub]) => h('label', { class: 'choice' },
        h('input', { type: 'radio', name: 'keep', value: k, 'data-key': `keep:${k}`, checked: ui.choice === k,
          onchange: () => { ui.choice = k; go_.textContent = title; } }),
        h('span', { class: 'txt' }, h('b', {}, title, k === 'both' && h('span', { class: 'chip info sm' }, t('Recommended'))), h('small', {}, sub))))),
      error,
      h('div', { class: 'foot' }, h('span', { class: 'grow' }),
        h('button', { class: 'btn ghost', onclick: () => go('overview') }, t('Decide later')), go_));
    return h('div', { class: 'csplit' }, rows, detail);
  });
  return pageBox('page', head, body);
}

// ---------------------------------------------------------------- Activity

/** Label and icon per kind (deletions say where they happened, and where the copy went). */
const KINDS = {
  uploaded: ['Uploaded', 'arrow-up'],
  downloaded: ['Downloaded', 'arrow-down'],
  moved: ['Moved or renamed', 'move'],
  'deleted-local': ['Deleted on the server', 'trash-2'],
  'deleted-remote': ['Deleted on this computer', 'trash-2'],
  conflict: ['Edited in two places: kept both', null],
  folder: ['Folder created', 'folder-plus'],
};
const FILTERS = [
  ['all', 'All changes'],
  ['uploaded', 'Uploaded'],
  ['downloaded', 'Downloaded'],
  ['moved', 'Moved or renamed'],
  ['deleted', 'Deleted'],
  ['conflict', 'Edited in two places'],
  ['folder', 'Folders created'],
];

function detail(x) {
  const parts = [where(x.path)];
  if ((x.kind === 'uploaded' || x.kind === 'downloaded') && x.size != null) parts.push(size(x.size));
  if (x.kind === 'moved' && x.from) parts.push(parentOf(x.from) === parentOf(x.path) ? t('was “{name}”', { name: nameOf(x.from) }) : t('moved from {folder}', { folder: where(x.from) }));
  if (x.kind === 'conflict' && x.copy) parts.push(t('your copy kept as “{name}”', { name: nameOf(x.copy) }));
  if (x.kind === 'deleted-local') parts.push(t('moved to this computer’s Trash'));
  if (x.kind === 'deleted-remote') parts.push(t('in the server’s Deleted files'));
  return parts.join(' · ');
}

function activityPage() {
  const a = acc();
  const head = part('a-head', [a.id], () => {
    const search = h('input', { type: 'search', placeholder: t('Find a file'), 'aria-label': t('Find a file'), 'data-key': 'a-search', value: ui.activity.query,
      oninput: (e) => { ui.activity.query = e.target.value; delete parts['a-list']; render(); } });
    const filter = h('select', { class: 'select', 'aria-label': t('Show'), 'data-key': 'a-filter',
      onchange: (e) => { ui.activity.kind = e.target.value; delete parts['a-list']; render(); } },
    FILTERS.map(([k, label]) => h('option', { value: k, selected: ui.activity.kind === k ? true : null }, t(label))));
    return h('div', { class: 'head' }, h('h1', {}, t('Activity')),
      h('div', { class: 'actions' }, h('label', { class: 'search' }, icon('search'), search), filter,
        h('button', { class: 'btn ghost', 'data-key': 'a-clear', onclick: () => clearActivity(a) }, t('Clear activity'))));
  });
  const list = part('a-list', [a.id, a.activity?.[0], a.activity?.length, ui.activity.query, ui.activity.kind], () => {
    const q = ui.activity.query.trim().toLowerCase();
    const k = ui.activity.kind;
    const shown = (a.activity ?? []).filter((x) => (k === 'all' || x.kind === k || (k === 'deleted' && x.kind.startsWith('deleted'))) && (!q || x.path.toLowerCase().includes(q))).slice(0, 300);
    if (!shown.length) {
      return h('section', { class: 'card' }, h('p', { class: 'list-empty' }, a.activity?.length ? t('Nothing matches.') : t('Nothing yet. Changes on either side show up here.')));
    }
    const out = [];
    let group = '';
    for (const x of shown) {
      const g = dayLabel(x.time);
      if (g !== group) { group = g; out.push(h('div', { class: 'grp', role: 'heading', 'aria-level': '2' }, g)); }
      const [label, ic] = KINDS[x.kind] ?? [x.kind, 'info'];
      const gone = x.kind.startsWith('deleted');
      const more = h('button', { class: 'btn icon-only ghost', 'aria-label': t('More for {name}', { name: nameOf(x.path) }), 'aria-haspopup': 'menu',
        onclick: (e) => showMenu(e.currentTarget, [
          !gone && [t('Show in {app}', { app: fileManager }), 'folder-open', () => itemCall('showItem', a.id, x.kind === 'conflict' && x.copy ? x.copy : x.path)],
          !gone && x.kind !== 'folder' && [t('Open'), 'arrow-up-right', () => itemCall('openItem', a.id, x.path)],
          !gone && x.kind === 'conflict' && x.copy && [t('Open your copy'), 'arrow-up-right', () => itemCall('openItem', a.id, x.copy)],
          [t('Remove from list'), 'x', () => cloudy.call('removeActivity', a.id, x.time, x.path, x.kind).catch((err) => cloudy.tell(cleanError(err)))],
        ].filter(Boolean), { align: 'end' }) }, icon('ellipsis'));
      out.push(h('div', { class: 'a' }, fileIcon(nameOf(x.path), x.kind === 'folder'),
        h('div', { class: 'txt' }, h('b', { dir: 'auto', title: x.path }, nameOf(x.path)), h('small', { dir: 'auto' }, detail(x))),
        h('span', { class: 'kind' }, ic ? icon(ic) : syncIcon('conflict'), h('span', {}, t(label))),
        h('span', { class: 't', title: when(x.time) }, clock(x.time)),
        more));
    }
    return h('section', { class: 'card al' }, out);
  });
  return pageBox('page tight', head, list);
}

/** "Change…" on the Sync folders page: a new place for the folder; the account then syncs into it from the start. */
async function changeFolder(a) {
  const p = await cloudy.call('chooseFolder', a.id).catch((e) => { cloudy.tell(cleanError(e)); return null; });
  if (!p || p === a.folder) return;
  if (!await cloudy.ask(t('Sync into {path}? Cloudy syncs your files into the new folder from the start. {old} stays as it is and is no longer updated.', { path: tilde(p), old: tilde(a.folder) }), t('Use this folder'))) return;
  const r = await cloudy.call('setup', a.id, p, a.excluded).catch((e) => ({ error: cleanError(e) }));
  if (r?.error) cloudy.tell(r.error);
}

/** Show or open an Activity item; the core answers {error} when the file was deleted or moved since. */
async function itemCall(name, id, rel) {
  const r = await cloudy.call(name, id, rel).catch((e) => ({ error: cleanError(e) }));
  if (r?.error) cloudy.tell(r.error);
}

/** Empties this account's Activity (and the Recent items of the tray menu). Files are not touched. */
async function clearActivity(a) {
  const now = state.accounts.find((x) => x.id === a.id);
  if (!now?.activity?.length) return;
  if (!await cloudy.ask(t('Clear activity? Only this list is emptied. Your files stay where they are, on this computer and on the server.'), t('Clear activity'))) return;
  await cloudy.call('clearActivity', a.id).catch((e) => cloudy.tell(cleanError(e)));
}

// ---------------------------------------------------------------- Accounts

function accountsPage() {
  const head = part('ac-head', [], () => h('div', { class: 'head' },
    h('div', {}, h('h1', {}, t('Accounts')), h('p', {}, t('Each account syncs its own folder. They can be on the same server or different ones.'))),
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', 'data-key': 'add', onclick: () => { ui.adding = true; render(); } }, icon('user-plus'), t('Add account')))));
  const cards = state.accounts.map((a) => {
    const n = a.configured ? wantNumbers(a) : null;
    const sum = n?.summary;
    const shown = a.id === acc()?.id;
    return part(`ac:${a.id}`, [a.label, a.user, a.host, a.avatar, shown, tone(a), a.statusText, a.folder, sum?.bytes, sum?.files, a.storage?.used, a.storage?.quota, a.paused, a.configured, a.signedIn, a.sessionOnly, state.computer, state.weakStore], () => {
      const st = tone(a);
      const chip = !a.signedIn ? h('span', { class: 'chip danger' }, icon('circle-alert'), t('Signed out'))
        : !a.configured ? h('span', { class: 'chip neutral' }, t('Not set up yet'))
          : a.paused ? h('span', { class: 'chip neutral' }, icon('pause'), t('Paused'))
            : st === 'ok' ? h('span', { class: 'chip success' }, icon('circle-check'), t('Up to date'))
              : st === 'busy' ? h('span', { class: 'chip info' }, icon('refresh-cw'), t('Syncing'))
                : h('span', { class: `chip ${st === 'bad' ? 'danger' : 'warning'}` }, icon('triangle-alert'), a.statusText);
      return h('section', { class: 'card acard', 'aria-label': a.label },
        h('div', { class: 'ah' }, pictureButton(a),
          h('div', { class: 'who' }, h('b', { class: 'ellipsis' }, a.label), h('small', { class: 'ellipsis', dir: 'ltr' }, `${a.user} · ${a.host}`)),
          shown && state.accounts.length > 1 && h('span', { class: 'chip neutral' }, t('Shown in this window')), chip),
        h('dl', {},
          h('div', {}, h('dt', {}, t('Sync folder')), h('dd', { class: 'mono', dir: 'ltr', title: a.folder ?? '' }, a.folder ? tilde(a.folder) : '—')),
          h('div', {}, h('dt', {}, t('On this computer')), h('dd', {}, sum ? `${size(sum.bytes)} · ${plural(sum.files, '{count} file', '{count} files')}` : '—')),
          h('div', {}, h('dt', {}, t('Storage on the server')), h('dd', {}, a.storage ? (a.storage.quota ? t('{used} of {quota}', { used: size(a.storage.used), quota: size(a.storage.quota) }) : t('{used} used', { used: size(a.storage.used) })) : '—')),
          h('div', {}, h('dt', {}, t('This computer')), h('dd', { title: state.computer }, state.computer))),
        state.weakStore && h('p', { class: 'note' }, a.sessionOnly ? t('No system keyring: you stay signed in until Cloudy quits.')
          : t('No system keyring: the sign-in is stored without real encryption.')),
        h('div', { class: 'af' },
          shown || state.accounts.length === 1
            ? a.folder && h('button', { class: 'btn secondary sm', onclick: () => cloudy.call('openFolder', a.id) }, icon('folder-open'), t('Open folder'))
            : h('button', { class: 'btn secondary sm', onclick: () => go('overview', { account: a.id }) }, icon('arrow-left-right'), t('Show this account')),
          a.configured && h('button', { class: 'btn secondary sm', onclick: () => cloudy.call(a.paused ? 'resume' : 'pause', a.id) }, icon(a.paused ? 'play' : 'pause'), a.paused ? t('Resume') : t('Pause')),
          !a.signedIn && h('button', { class: 'btn secondary sm', onclick: () => go('overview', { account: a.id }) }, t('Sign in again')),
          h('span', { class: 'grow' }),
          h('button', { class: 'btn danger-text sm', onclick: () => cloudy.call('logout', a.id) }, icon('log-out'), t('Sign out…'))));
    });
  });
  const note = part('ac-note', [], () => h('p', { class: 'note-line' }, icon('info'),
    h('span', {}, h('b', {}, t('Signing out stops syncing; the files on this computer stay where they are.')), ' ',
      t('Nothing on the server changes, and this computer is removed from the account’s signed-in devices.'))));
  return pageBox('page', head, cards, note);
}

/** The account's picture as a button: choose a new one, or remove it. */
function pictureButton(a) {
  const label = a.avatar ? t('Change or remove the profile picture of {name}', { name: a.label }) : t('Add a profile picture for {name}', { name: a.label });
  const btn = h('button', { class: 'pic', 'aria-label': label, title: label, 'aria-haspopup': a.avatar ? 'menu' : null, disabled: !a.signedIn,
    onclick: () => (a.avatar ? showMenu(btn, [
      [t('Choose a new picture…'), 'image', () => choosePicture(a)],
      [t('Remove picture'), 'trash-2', async () => {
        if (!await cloudy.ask(t('Remove your profile picture? Your initials are shown instead, everywhere you use Cloudy.'))) return;
        const r = await cloudy.call('removeAvatar', a.id).catch((e) => ({ error: cleanError(e) }));
        if (r?.error) cloudy.tell(r.error);
      }, { danger: true }],
    ]) : choosePicture(a)) }, avatar(a, 'lg'), a.signedIn && h('span', { class: 'cam', 'aria-hidden': 'true' }, icon('camera')));
  return btn;
}

/** Picks a picture, crops it to the middle square (at most 512 pixels, on white, no metadata), shows it, stores it. */
function choosePicture(a) {
  const input = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp,image/gif,image/bmp' });
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    let canvas;
    let bytes;
    try {
      const bmp = await createImageBitmap(file); // upright: the picture's own orientation is applied
      const side = Math.min(bmp.width, bmp.height);
      const out = Math.min(512, side);
      canvas = h('canvas', { width: out, height: out, 'aria-label': t('Preview of the new picture'), role: 'img' });
      const g = canvas.getContext('2d');
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, out, out);
      g.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, out, out);
      const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.9));
      bytes = new Uint8Array(await blob.arrayBuffer());
    } catch {
      cloudy.tell(t('This picture can’t be opened. Choose a JPEG, PNG or WebP picture.'));
      return;
    }
    const error = h('p', { class: 'error', role: 'alert' });
    const save = h('button', { class: 'btn primary', type: 'submit', value: 'save' }, t('Save'));
    const dlg = h('dialog', { class: 'sheet', 'aria-labelledby': 'pic-title' },
      h('form', {
        method: 'dialog',
        async onsubmit(e) {
          if (e.submitter?.value !== 'save') return;
          e.preventDefault();
          save.disabled = true;
          const r = await cloudy.call('setAvatar', a.id, bytes).catch((err) => ({ error: cleanError(err) }));
          save.disabled = false;
          if (r?.error) error.textContent = shownName(r.error);
          else dlg.close();
        },
      },
      h('h2', { id: 'pic-title' }, t('New profile picture')),
      canvas,
      h('p', { class: 'muted small' }, t('Shown on the web, in the phone apps and to the people you share with.')),
      error,
      h('div', { class: 'foot' }, h('button', { class: 'btn secondary', type: 'submit', value: 'cancel' }, t('Cancel')), save)));
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
    save.focus();
  });
  input.click();
}

// ---------------------------------------------------------------- Settings

function settingsPage() {
  const head = part('s-head', [ui.tab], () => h('div', { class: 'head' },
    h('div', {}, h('h1', {}, t('Settings')), h('p', {}, t('For Cloudy on this computer, all accounts.'))),
    h('div', { class: 'actions' }, h('div', { class: 'seg', role: 'tablist', 'aria-label': t('Settings') },
      [['general', 'General'], ['sync', 'Sync'], ['about', 'About']].map(([k, label]) => h('button', {
        role: 'tab', 'aria-selected': String(ui.tab === k), 'data-key': `tab:${k}`, onclick: () => { ui.tab = k; ui.legal = null; render(); },
      }, t(label)))))));
  const body = ui.tab === 'about' ? aboutTab() : ui.tab === 'sync' ? syncTab() : generalTab();
  return pageBox('page tight', head, body);
}

/** A settings row with a switch; the whole row is its label. */
function switchRow(key, title, sub, on, onChange, disabled) {
  return h('label', { class: 'r' }, h('span', { class: 'txt' }, h('b', {}, title), sub && h('small', {}, sub)),
    h('input', { type: 'checkbox', role: 'switch', class: 'switch', 'data-key': key, checked: on, disabled, onchange: (e) => onChange(e.target.checked, e.target) }));
}
const group = (title, ...rows) => h('div', {}, h('h2', { class: 'grp-t' }, title), h('section', { class: 'card set' }, rows));

function generalTab() {
  const left = part('g-left', [state.openAtLogin, state.theme, JSON.stringify(state.notify)], () => h('div', { class: 'stack' },
    group(t('Startup'), switchRow('login-item', t('Start Cloudy when I log in'), t('Cloudy waits 15 seconds after you log in, then starts syncing.'), state.openAtLogin, (on) => cloudy.call('setOpenAtLogin', on))),
    group(t('Appearance'), h('div', { class: 'r stacked' }, h('span', { class: 'txt' }, h('b', { id: 'theme-label' }, t('Theme')), h('small', {}, isMac ? t('System follows your Mac.') : t('System follows your computer.'))),
      h('div', { class: 'seg', role: 'radiogroup', 'aria-labelledby': 'theme-label' }, [['light', 'sun', 'Light'], ['dark', 'moon', 'Dark'], ['system', 'monitor', 'System']].map(([k, ic, label]) =>
        h('label', {}, h('input', { type: 'radio', name: 'theme', value: k, 'data-key': `theme:${k}`, checked: state.theme === k, onchange: () => cloudy.call('setTheme', k) }), icon(ic), t(label)))))),
    group(t('Notifications'),
      switchRow('n:stopped', t('When syncing stops'), t('Signed out, sync folder not found, server not reachable for a while.'), state.notify.stopped, (on) => cloudy.call('setNotify', 'stopped', on)),
      switchRow('n:conflict', t('When a file is edited in two places'), t('Both copies are always kept; this only tells you.'), state.notify.conflict, (on) => cloudy.call('setNotify', 'conflict', on)),
      switchRow('n:update', t('When an update is ready'), null, state.notify.update, (on) => cloudy.call('setNotify', 'update', on)))));

  const b = state.badges;
  const u = state.update ?? { state: 'idle' };
  const right = part('g-right', [JSON.stringify(b), JSON.stringify(u), state.version, state.autoUpdate], () => {
    const where = b && {
      finder: [t('Finder'), t('Show sync status in Finder'), null],
      explorer: [t('File Explorer'), t('Show sync status in File Explorer'), t('Turning this on asks for administrator permission once. They appear after you sign out of Windows and back in.')],
      linux: [t('File manager'), t('Show sync status in the file manager'), t('GNOME Files, Nemo and Caja need their Python extension package (for example python3-nautilus); Dolphin needs Cloudy’s .deb package. The first time, they appear after you sign out and back in.')],
    }[b.where];
    const checked = u.checkedAt ? t('checked {time}', { time: when(u.checkedAt).toLowerCase() }) : null;
    const [ic, title, sub] = {
      checking: ['syncing', t('Checking for updates…'), t('Version {version}', { version: state.version })],
      none: ['synced', t('Cloudy is up to date'), [t('Version {version}', { version: state.version }), checked].filter(Boolean).join(' · ')],
      downloading: ['syncing', t('Downloading Cloudy {version}…', { version: u.version }), t('{percent}% downloaded', { percent: u.percent ?? 0 })],
      ready: ['synced', t('Cloudy {version} is ready to install', { version: u.version }), t('It installs when Cloudy restarts.')],
      available: ['syncing', t('Cloudy {version} is available', { version: u.version }), t('Download it from the release page.')],
      error: ['failed', t('Could not check for updates'), u.message],
    }[u.state] ?? [null, t('Version {version}', { version: state.version }), null];
    const button = u.state === 'ready' ? h('button', { class: 'btn primary sm', 'data-key': 'update', onclick: () => cloudy.call('installUpdate') }, t('Restart and update'))
      : u.state === 'available' ? h('button', { class: 'btn secondary sm', 'data-key': 'update', onclick: () => cloudy.call('openRelease') }, t('Download'))
        : h('button', { class: 'btn secondary sm', 'data-key': 'update', disabled: ['checking', 'downloading'].includes(u.state), onclick: () => cloudy.call('checkUpdates') }, t('Check for updates'));
    return h('div', { class: 'stack' },
      where && group(where[0], switchRow('finder', where[1], [t('A green tick on synced items, blue arrows while they sync, and a red mark on items that could not be synced.'), where[2]].filter(Boolean).join(' '), b.state === 'on',
        (on, el) => cloudy.call('setBadges', on).then((now) => { el.checked = now === 'on'; }, () => {}))),
      group(t('Updates'),
        h('div', { class: 'r' }, ic && syncIcon(ic), h('span', { class: 'txt' }, h('b', {}, title), sub && h('small', {}, sub)), button),
        switchRow('auto-update', t('Look for a new version once a day and download it'), t('Cloudy asks before it restarts. Updates come from GitHub and are checked before they install.'), state.autoUpdate !== false, (on) => cloudy.call('setAutoUpdate', on))));
  });
  return fill(part('g-grid', [], () => h('div', { class: 'grid2' })), [left, right]);
}

/** Per rule, how much it leaves out on this computer (asked while the Sync tab is open, at most every 5 seconds). */
let ignoreCounts = null;
let ignoreAsked = 0;
function wantIgnoreCounts() {
  if (asking.has('ignore') || Date.now() - ignoreAsked < 5000) return ignoreCounts;
  ignoreAsked = Date.now();
  asking.set('ignore', cloudy.call('ignoreCounts').then((c) => {
    const changed = JSON.stringify(c) !== JSON.stringify(ignoreCounts);
    ignoreCounts = c;
    if (changed) render();
  }, () => {}).finally(() => asking.delete('ignore')));
  setTimeout(() => { if (ui.page === 'settings' && ui.tab === 'sync') render(); }, 5100);
  return ignoreCounts;
}

/** Built-in names, as people know them (sync.ts IGNORED). */
const BUILT_IN = ['.DS_Store', '._*', 'Thumbs.db', 'desktop.ini', '.directory', ['~$*', 'Office lock files'], '.~lock.*#', '*.swp', '.cloudy-tmp-*'];
const SPEED_START = { up: 2, down: 10 };

/** A speed limit row: the number (MB/s) and its switch. The number is kept while the limit is off. */
function speedRow(which, title) {
  const v = state.speed?.[which] ?? { on: false, mbps: SPEED_START[which] };
  const save = (next) => cloudy.call('setSpeed', which, next).catch((e) => cloudy.tell(cleanError(e)));
  const num = h('input', {
    type: 'number', inputmode: 'decimal', min: '0.1', max: '1000', step: '0.1', 'data-key': `speed:${which}`,
    'aria-label': t('{title} in megabytes per second', { title }), value: v.on ? String(v.mbps) : '', placeholder: '—', disabled: !v.on,
    onchange: (e) => {
      const n = Number(e.target.value);
      if (!Number.isFinite(n) || n < 0.1 || n > 1000) { e.target.value = String(v.mbps); return; }
      save({ on: true, mbps: n });
    },
  });
  return h('div', { class: 'r' },
    h('span', { class: 'txt' }, h('b', {}, title), h('small', {}, v.on ? t('Applies to all accounts.') : t('No limit'))),
    h('label', { class: `input speed ${v.on ? '' : 'locked'}` }, num, h('span', { class: 'unit' }, 'MB/s')),
    h('input', { type: 'checkbox', role: 'switch', class: 'switch', 'data-key': `speed-on:${which}`, 'aria-label': title, checked: v.on,
      onchange: (e) => save({ on: e.target.checked, mbps: v.mbps }) }));
}

function syncTab() {
  const counts = wantIgnoreCounts();
  const rules = state.ignore ?? [];
  const left = part('y-left', [JSON.stringify(state.speed), state.proxySettings], () => h('div', { class: 'stack' },
    group(t('Bandwidth'), speedRow('up', t('Limit upload speed')), speedRow('down', t('Limit download speed'))),
    group(t('Network'), h('div', { class: 'r' }, h('span', { class: 'txt' }, h('b', {}, t('Proxy')), h('small', {}, t('Cloudy uses this computer’s proxy settings.'))),
      state.proxySettings && h('button', { class: 'btn secondary sm', 'data-key': 'proxy', onclick: () => cloudy.call('openNetworkSettings') }, t('Network Settings'), icon('arrow-up-right'))))));

  const list = part('y-rules', [rules.join('\0'), JSON.stringify(counts)], () => h('div', { class: 'rules' },
    rules.length ? rules.map((r) => {
      const n = counts?.[r];
      const what = !counts ? '' : !n || (!n.items && !n.dirs) ? t('Nothing here now')
        : [n.dirs && plural(n.dirs, '{count} folder', '{count} folders'), n.items && plural(n.items, '{count} item', '{count} items')].filter(Boolean).join(' · ');
      return h('div', { class: 'rule' }, h('code', { dir: 'ltr' }, r), h('span', { class: 'what' }, what),
        h('button', { class: 'btn ghost icon-only sm', 'data-key': `unrule:${r}`, 'aria-label': t('Remove {rule}', { rule: r }), title: t('Remove'),
          onclick: () => cloudy.call('removeIgnore', r) }, icon('x')));
    }) : h('p', { class: 'none' }, t('No rules of your own yet.'))));

  const add = part('y-add', [rules.length], () => {
    const error = h('p', { class: 'error', role: 'alert' });
    const field = h('input', { type: 'text', 'data-key': 'rule-input', placeholder: t('Add a name or pattern, like *.log'), 'aria-label': t('New rule'),
      spellcheck: 'false', autocomplete: 'off', oninput: () => { error.textContent = ''; } });
    return h('form', { class: 'add-rule', async onsubmit(e) {
      e.preventDefault();
      if (!field.value.trim()) return;
      const r = await cloudy.call('addIgnore', field.value).catch((err) => ({ error: cleanError(err) }));
      if (r?.error) { error.textContent = shownName(r.error); field.focus(); }
    } }, h('div', { class: 'row' }, h('label', { class: 'input' }, field), h('button', { class: 'btn secondary', type: 'submit', 'data-key': 'add-rule' }, t('Add'))), error);
  });

  const right = part('y-right', [], () => h('div', { class: 'stack' },
    group(t('Ignore rules'), h('div', { class: 'ign' },
      h('div', { class: 'blk' }, h('b', {}, t('Never synced')), h('small', {}, t('Built in, for every account.')),
        h('div', { class: 'chips' }, BUILT_IN.map((x) => Array.isArray(x)
          ? h('code', { class: 'tag', dir: 'ltr' }, x[0], h('span', {}, ` (${t(x[1])})`)) : h('code', { class: 'tag', dir: 'ltr' }, x)))),
      h('div', { class: 'blk' }, h('b', {}, t('Your rules')), h('small', {}, t('Names or patterns, for every account: * is any text, ? one character, a trailing / means a folder.'))),
      h('div', { class: 'rules-slot' }),
      h('div', { class: 'blk add' }),
      h('p', { class: 'ign-foot' }, t('Ignored items stay where they are: they are not uploaded or downloaded, and nothing already on the server or on this computer is deleted.'))))));
  fill(right.querySelector('.rules-slot'), [list]);
  fill(right.querySelector('.blk.add'), [add]);
  return fill(part('y-grid', [], () => h('div', { class: 'grid2' })), [left, right]);
}

function aboutTab() {
  if (ui.legal) return legalPage();
  return part('about', [state.version, ui.copied], () => {
    // ↗ leaves the app (a link in the browser), › opens a page here.
    const row = (key, ic, title, { detail, inside, onclick } = {}) => h('button', { class: 'lrow', 'data-key': key, onclick },
      tile(ic), h('span', { class: 'txt' }, h('b', {}, title)), detail && h('span', { class: 'detail' }, detail),
      icon(inside ? 'chevron-right' : 'arrow-up-right'));
    const link = (key, ic, title) => row(`link:${key}`, ic, title, { onclick: () => cloudy.call('openLink', key) });
    const inside = (key, ic, title, detail) => row(`legal:${key}`, ic, title, { detail, inside: true, onclick: () => openLegal(key) });
    const section = (title, ...rows) => h('div', {}, h('h2', { class: 'grp-t' }, title), h('section', { class: 'card' }, rows));
    const motif = (cls) => {
      const el = h('span', { class: `motif ${cls}`, 'aria-hidden': 'true' });
      el.innerHTML = '<svg viewBox="0 0 113.779 75.75" fill="#fff"><path d="M25.535 75.704a24 24 0 0 1 -3 -48a35 35 0 0 1 67 -5a27 27 0 0 1 4 53Z"/></svg>';
      return el;
    };
    const version = t('Version {version}', { version: state.version });
    return h('div', { class: 'narrow about' },
      h('section', { class: 'brand-panel', 'aria-label': t('About Cloudy') }, motif('a'), motif('b'),
        h('img', { class: 'tile', src: 'brand/app-tile.svg', alt: '' }),
        h('h2', {}, 'Cloudy'),
        h('button', { class: 'pill-v', type: 'button', 'data-key': 'copy-version', 'aria-label': t('{version}, copy', { version }), onclick: copyVersion },
          ui.copied ? t('Copied') : version),
        h('p', {}, t('Developed by Fahed Alhammadi'))),
      section(t('Support'), link('help', 'life-buoy', t('Help and documentation')), link('feedback', 'message-square', t('Send feedback'))),
      section(t('Project'), link('website', 'globe', t('Official website')), link('source', 'code', t('Source code')),
        link('whatsnew', 'newspaper', t('What’s new'))),
      section(t('Legal'), link('privacy', 'shield', t('Privacy policy')), inside('license', 'file-text', t('Software license'), 'MIT'),
        inside('third-party', 'library', t('Third-party licenses'))),
      h('p', { class: 'foot-note' }, `© ${new Date().getFullYear()} Fahed Alhammadi`));
  });
}

let copiedTimer = 0;
async function copyVersion() {
  await cloudy.call('copyVersion');
  ui.copied = true;
  live.textContent = t('Version copied');
  render();
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => { ui.copied = false; render(); }, 1500);
}

const legalTexts = {};
async function openLegal(key) {
  ui.legal = key;
  render();
  if (!legalTexts[key]) {
    legalTexts[key] = await cloudy.call('legalText', key).catch((e) => cleanError(e));
    render();
  }
}

/** About → Software license / Third-party licenses: the text shipped with the app. */
function legalPage() {
  const key = ui.legal;
  const text = legalTexts[key];
  return part('legal', [key, text], () => h('div', { class: 'narrow legal' },
    h('button', { class: 'link back', type: 'button', 'data-key': 'legal-back', onclick: () => { ui.legal = null; render(); } }, icon('arrow-left'), t('About')),
    h('h2', {}, key === 'license' ? t('Software license') : t('Third-party licenses')),
    key === 'license' && h('p', { class: 'muted' }, t('Cloudy is open source under the MIT License.')),
    h('section', { class: 'card' }, text === undefined ? h('p', { class: 'muted pad' }, t('Loading…')) : h('pre', { tabindex: '0' }, text))));
}

// ---------------------------------------------------------------- sign-in (Server → Sign in → Folders) and setup

function resetSignIn() {
  const a = ui.adding ? null : acc();
  ui.ob = a ? { step: 'signin', server: a.server, version: '', secure: a.server.startsWith('https://'), twoFactor: false, again: true }
    : { step: 'server', server: state.accounts[0]?.server ?? '', version: '', secure: true, twoFactor: false };
}

function steps(at) {
  const names = [t('Server'), t('Sign in'), t('Folders')];
  const out = [];
  names.forEach((name, i) => {
    if (i) out.push(h('hr', { 'aria-hidden': 'true' }));
    const cls = i < at ? 'done' : i === at ? 'cur' : '';
    out.push(h('span', { class: cls, 'aria-current': i === at ? 'step' : null }, h('b', {}, i < at ? icon('check') : String(i + 1)), name));
  });
  return h('div', { class: 'steps', 'aria-label': t('Step {n} of 3', { n: at + 1 }) }, out);
}

function brandHead(title, lead) {
  return h('div', {},
    h('div', { class: 'brand' }, h('img', { src: 'brand/cloud-symbol.svg', alt: '' }), 'Cloudy'),
    h('h1', { style: 'margin-top:20px' }, title),
    lead && h('p', { class: 'lead' }, lead));
}

function signInPage() {
  const a = ui.adding ? null : acc();
  const ob = ui.ob;
  const wrap = h('div', { class: 'ob' });
  const first = !state.accounts.length;
  const cancel = ui.adding && state.accounts.length > 0 && h('button', { type: 'button', class: 'btn secondary', onclick: () => { ui.adding = false; render(); } }, t('Cancel'));

  const draw = () => {
    const error = h('p', { class: 'error', role: 'alert' });
    if (ob.step === 'server') {
      const input = h('input', { name: 'server', required: true, value: ob.server, placeholder: 'https://cloud.example.com', autocomplete: 'url', dir: 'ltr', 'aria-label': t('Server address') });
      const next = h('button', { class: 'btn primary block', type: 'submit' }, t('Continue'));
      const form = h('form', { class: 'card', async onsubmit(e) {
        e.preventDefault();
        next.disabled = true;
        next.textContent = t('Checking…');
        error.textContent = '';
        const r = await cloudy.call('checkServer', input.value).catch((err) => ({ error: cleanError(err) }));
        next.disabled = false;
        next.textContent = t('Continue');
        if (r.error) { error.textContent = shownName(r.error); input.focus(); return; }
        Object.assign(ob, { step: 'signin', server: r.server, version: r.version, secure: r.secure });
        draw();
      } },
      h('label', { class: 'field' }, h('span', {}, t('Server address')), h('span', { class: 'input' }, icon('globe'), input)),
      h('p', { class: 'hint' }, t('The address you open Cloudy at in your browser.')),
      error, next, cancel && h('div', { class: 'foot' }, h('span', { class: 'grow' }), cancel));
      wrap.replaceChildren(
        brandHead(first ? t('Sign in to your Cloudy') : t('Add an account'), first ? t('Keep a folder on this computer in sync with your Cloudy files.') : t('Each account gets its own folder, next to the others.')),
        steps(0), form,
        h('p', { class: 'below' }, t('No server yet?'), ' ', h('button', { class: 'link', type: 'button', onclick: () => cloudy.call('openLink', 'install') }, t('Set one up'), icon('arrow-up-right'))));
      queueMicrotask(() => input.focus());
      return;
    }
    // Step two: username and password for the server checked in step one (or this account's server, signing in again).
    const user = h('input', { name: 'user', required: true, value: a?.user ?? '', autocomplete: 'username', dir: 'ltr' });
    const password = h('input', { name: 'password', type: 'password', required: true, autocomplete: 'current-password' });
    const eye = h('button', { type: 'button', class: 'btn icon-only ghost', 'aria-label': t('Show password'), 'aria-pressed': 'false', onclick: () => {
      const show = password.type === 'password';
      password.type = show ? 'text' : 'password';
      eye.setAttribute('aria-pressed', String(show));
      eye.replaceChildren(icon(show ? 'eye-off' : 'eye'));
    } }, icon('eye'));
    const code = h('input', { name: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', placeholder: '123456', dir: 'ltr' });
    const codeRow = h('label', { class: `field ${ob.twoFactor ? '' : 'hidden'}` }, h('span', {}, t('Two-factor code')), h('span', { class: 'input' }, icon('lock'), code));
    const button = h('button', { class: 'btn primary block', type: 'submit' }, t('Sign in'));
    // No system keyring (Linux): the sign-in can't be stored safely. It lasts until Cloudy quits, unless asked.
    const remember = h('input', { type: 'checkbox', class: 'check', name: 'remember' });
    const rememberRow = state.weakStore && h('label', { class: 'opt top' }, remember,
      h('span', {}, t('Stay signed in after Cloudy quits'), h('small', { class: 'hint' }, t('This computer has no system keyring, so the sign-in would be stored without real encryption. Without this, you sign in again each time Cloudy starts.'))));
    const form = h('form', { class: 'card', async onsubmit(e) {
      e.preventDefault();
      button.disabled = true;
      button.textContent = t('Signing in…');
      error.textContent = '';
      const r = await cloudy.call('login', ob.server, user.value, password.value, code.value || undefined, a?.id, !!remember.checked)
        .catch((err) => ({ error: cleanError(err) }));
      button.disabled = false;
      button.textContent = t('Sign in');
      if (r.error) {
        error.textContent = shownName(r.error);
        if (r.twoFactor && !ob.twoFactor) { ob.twoFactor = true; codeRow.classList.remove('hidden'); code.focus(); }
      } else if (r.id) {
        // The new account may not have reached this window yet: take the whole state, or the page falls back to the
        // first account.
        merge(await cloudy.call('state'));
        ui.adding = false;
        ui.current = r.id;
        ui.page = 'overview';
        render();
      }
    } },
    h('div', { class: 'field' }, h('span', {}, t('Server address')),
      h('span', { class: 'input locked' }, icon('globe'), h('input', { value: ob.server, readonly: true, dir: 'ltr', 'aria-label': t('Server address') }),
        !ob.again && h('button', { type: 'button', class: 'link', onclick: () => { ob.step = 'server'; ob.twoFactor = false; draw(); } }, t('Change'))),
      ob.version ? h('p', { class: `hint ${ob.secure ? 'ok' : ''}` }, icon(ob.secure ? 'lock' : 'network'),
        ob.secure ? t('Cloudy server {version} · secure connection', { version: ob.version }) : t('Cloudy server {version} · on your local network', { version: ob.version })) : null),
    h('label', { class: 'field' }, h('span', {}, t('Username')), h('span', { class: 'input' }, user)),
    h('label', { class: 'field' }, h('span', {}, t('Password')), h('span', { class: 'input' }, password, eye)),
    codeRow, rememberRow, error, button,
    h('p', { class: 'hint' }, t('If your account uses two-factor codes, Cloudy asks for one next.')),
    (cancel || a) && h('div', { class: 'foot' },
      a && h('button', { type: 'button', class: 'btn danger-text sm', onclick: () => cloudy.call('logout', a.id) }, t('Remove this account')),
      h('span', { class: 'grow' }), cancel));
    wrap.replaceChildren(
      a ? brandHead(t('Sign in again'), a.folder
        ? (a.sessionOnly ? t('You were signed in until Cloudy quit. Sign in again as {user} to keep syncing {path}.', { user: a.user, path: tilde(a.folder) })
          : t('The server signed you out. Sign in again as {user} to keep syncing {path}.', { user: a.user, path: tilde(a.folder) }))
        : t('Sign in to finish setting up {user}.', { user: a.user }))
        : brandHead(first ? t('Sign in to your Cloudy') : t('Add an account'), first ? t('Keep a folder on this computer in sync with your Cloudy files.') : t('Each account gets its own folder, next to the others.')),
      steps(1), form,
      // replaceChildren (unlike h) would show a `false` here as text when signing in again.
      a ? '' : h('p', { class: 'below' }, t('No server yet?'), ' ', h('button', { class: 'link', type: 'button', onclick: () => cloudy.call('openLink', 'install') }, t('Set one up'), icon('arrow-up-right'))));
    queueMicrotask(() => (user.value ? password : user).focus());
  };
  draw();
  return h('div', { class: 'onboard' }, wrap);
}

let setupFolder = null;
let setupExcluded = [];
let setupFor = null;
let setupFilter = '';
function setupPage() {
  const a = acc();
  if (setupFor !== a.id) { setupFor = a.id; setupFolder = a.folder ?? a.defaultFolder ?? ''; setupExcluded = []; setupFilter = ''; }
  const wrap = h('div', { class: 'ob wide' });
  const draw = async () => {
    const sf = serverFolders.get(a.id);
    // No folder known yet (none suggested): nothing to check, no hint; "Change…" picks one.
    const hasFiles = setupFolder ? await cloudy.call('folderHasFiles', setupFolder).catch(() => false) : false;
    const error = h('p', { class: 'error', role: 'alert' });
    const start = h('button', { class: 'btn primary', disabled: !setupFolder, async onclick() {
      start.disabled = true;
      const r = await cloudy.call('setup', a.id, setupFolder, setupExcluded).catch((err) => ({ error: cleanError(err) }));
      start.disabled = false;
      if (r?.error) error.textContent = shownName(r.error);
    } }, t('Start syncing'));
    // Many folders: a filter and a count. Filtering only hides rows; choices made under one filter stay under the next.
    const all = sf?.list ?? [];
    const count = h('span', { class: 'muted small tnum', 'aria-live': 'polite' });
    const counted = () => { count.textContent = t('{n} of {total} folders selected', { n: all.filter((f) => !setupExcluded.includes(f.name)).length, total: all.length }); };
    const rows = h('div', { class: 'folders' });
    const fold = (s) => s.normalize('NFC').toLocaleLowerCase();
    const drawRows = () => {
      const q = fold(setupFilter.trim());
      const shown = q ? all.filter((f) => fold(f.name).includes(q)) : all;
      rows.replaceChildren(...(shown.length ? shown.map((f) => h('label', {},
        h('input', { type: 'checkbox', class: 'check', checked: !setupExcluded.includes(f.name), onchange: (e) => {
          setupExcluded = e.target.checked ? setupExcluded.filter((n) => n !== f.name) : [...setupExcluded, f.name];
          counted();
        } }), fileIcon(f.name, true), h('span', { class: 'grow ellipsis', dir: 'auto' }, f.name), h('span', { class: 'muted small tnum' }, size(f.size))))
        : [h('p', { class: 'muted empty-filter' }, t('No folder matches “{text}”.', { text: setupFilter.trim() }))]));
    };
    const filter = all.length > 6 && h('label', { class: 'search block' }, icon('search'),
      h('input', { type: 'search', value: setupFilter, placeholder: t('Filter folders'), 'aria-label': t('Filter folders'),
        oninput: (e) => { setupFilter = e.target.value; drawRows(); } }));
    if (all.length) { drawRows(); counted(); }
    const list = !sf ? h('p', { class: 'muted' }, t('Loading folders…'))
      : sf.error ? h('p', { class: 'muted' }, t('Could not load the folders: {message}', { message: sf.error }), ' ', h('button', { class: 'link', onclick: () => { wantFolders(a, true); later(); } }, t('Try again')))
        : !all.length ? h('p', { class: 'muted' }, t('There are no folders in My files yet. Everything will be synced.'))
          : h('div', { class: 'pick' }, filter, rows, count);
    wrap.replaceChildren(
      brandHead(t('Choose your folders'), t('Where {name}’s files go on this computer, and which folders to sync.', { name: a.label })),
      steps(2),
      h('section', { class: 'card form' },
        h('div', { class: 'field' }, h('span', {}, t('Where your files go')),
          h('div', { class: 'place' }, fileIcon('', true), h('span', { class: 'path', dir: 'ltr', title: setupFolder }, tilde(setupFolder)),
            h('button', { class: 'btn secondary sm', onclick: async () => { const p = await cloudy.call('chooseFolder', a.id); if (p) { setupFolder = p; draw(); } } }, t('Change…'))),
          setupFolder && h('p', { class: 'hint' }, t('You can pick any place on this computer: Cloudy makes a {folder} folder there for this account.', { folder: `Cloudy${sep}${setupFolder.split(/[\\/]/).filter(Boolean).pop()}` }))),
        hasFiles && h('p', { class: 'note-line warn' }, icon('info'), h('span', {}, t('This folder already has files. They are merged with your Cloudy files; nothing is overwritten.'))),
        h('div', { class: 'field' }, h('span', {}, t('Folders to sync')),
          sf?.list?.length > 0 && h('p', { class: 'hint' }, t('Files at the top of My files are always synced.')),
          list),
        h('label', { class: 'opt' }, h('input', { type: 'checkbox', role: 'switch', class: 'switch', checked: state.openAtLogin, onchange: (e) => cloudy.call('setOpenAtLogin', e.target.checked) }),
          h('span', {}, t('Start Cloudy when I log in'))),
        error,
        // Stays in view while the page scrolls (the destination and Change… are above the list).
        h('div', { class: 'foot stick' },
          h('button', { class: 'btn danger-text sm', onclick: () => cloudy.call('logout', a.id) }, t('Remove this account')),
          h('span', { class: 'grow' }), start)));
  };
  // The folders come later: draw again when they are in (the page itself is drawn only once).
  const later = () => asking.get(`f:${a.id}`)?.finally(() => setTimeout(() => { if (view.startsWith(`setup:${a.id}:`)) draw(); }, 0));
  if (!serverFolders.get(a.id)) wantFolders(a);
  later();
  draw();
  return h('div', { class: 'onboard' }, wrap);
}

// ---------------------------------------------------------------- start

/** Updates carry each account's problems, activity and picture only when they changed: merge account by account. */
function merge(data) {
  const old = new Map((state?.accounts ?? []).map((a) => [a.id, a]));
  state = { ...state, ...data, accounts: (data.accounts ?? state.accounts).map((a) => ({ ...(old.get(a.id) ?? {}), ...a })) };
}

let seenGoTo = 0;
/** Can this page be shown: its account is there, or it needs none because there is none. */
const canGo = (g) => (g.id == null ? !state.accounts.length : state.accounts.some((a) => a.id === g.id));
// An update that comes before the first `state` answer cannot be merged (and may be older or newer than that answer);
// it may carry an account's problems, activity or picture, which are sent only once: the state is then asked for again.
let missed = false;
cloudy.onUpdate((data) => {
  if (!state) { missed = true; return; }
  merge(data);
  if (data.goTo && data.goTo.seq !== seenGoTo) { // a notification was clicked: show what it was about
    seenGoTo = data.goTo.seq;
    const [page, tab] = data.goTo.page.split('/'); // "settings/about": a page and its tab
    if (canGo(data.goTo)) { go(page, { account: data.goTo.id, tab }); return; }
  }
  render();
});

cloudy.call('state').then((s) => {
  state = s;
  if (missed) { missed = false; void cloudy.call('state').then((again) => { state = again; render(); }).catch(() => {}); }
  seenGoTo = s.goTo?.seq ?? 0;
  if (s.goTo && canGo(s.goTo)) {
    const [page, tab] = s.goTo.page.split('/');
    ui.page = page; if (tab) ui.tab = tab; ui.current = s.goTo.id; render(); return;
  }
  // Start with the first account that needs attention (not signed in, or no folder yet).
  ui.current = (s.accounts.find((a) => !a.configured) ?? s.accounts[0])?.id ?? null;
  render();
});

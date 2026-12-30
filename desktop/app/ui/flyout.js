// The tray panel: status, what is going up or down, what happened lately, buttons (with several accounts, each its own).
// It asks for its data once a second while shown; it may only use its own three calls (commands.rs).
import { t, h, icon, badge, fileIcon, size, count, shortWhen, avatar } from './ui.js';

const panel = document.getElementById('panel');
document.body.classList.add(cloudy.platform);
if (cloudy.platform === 'linux') document.documentElement.classList.add('flat'); // no soft shadows (tokens.css)
const go = (what, id, rel) => cloudy.call('flyoutDo', what, id, rel);
const files = { darwin: t('Finder'), win32: t('File Explorer') }[cloudy.platform] ?? t('the file manager');
const nameOf = (p) => p.slice(p.lastIndexOf('/') + 1);
const folderOf = (p) => { const i = p.lastIndexOf('/'); return i < 0 ? t('your Cloudy folder') : nameOf(p.slice(0, i)); };

function what(x) {
  switch (x.kind) {
    case 'uploaded': return t('Uploaded to {folder}', { folder: folderOf(x.path) });
    case 'downloaded': return t('Downloaded to {folder}', { folder: folderOf(x.path) });
    case 'moved': return x.from ? t('Moved from {folder}', { folder: folderOf(x.from + '/x') === t('your Cloudy folder') ? folderOf(x.from) : nameOf(x.from) }) : t('Moved');
    case 'conflict': return t('Edited in two places: kept both');
    case 'deleted-local': return t('Deleted on the server · {folder}', { folder: folderOf(x.path) });
    case 'deleted-remote': return t('Deleted on this computer · {folder}', { folder: folderOf(x.path) });
    default: return '';
  }
}

function statusCard(a, many) {
  const line = a.moving
    ? t(a.moving === 1 ? 'Syncing 1 file · {size} left' : 'Syncing {count} files · {size} left', { count: count(a.moving), size: size(a.left) })
    : a.status;
  const sub = a.detail || `${a.user} · ${a.host}`;
  const card = h('button', { class: `fly-status ${a.icon}`, onclick: () => go('account', a.id), title: t('Open Cloudy') },
    badge(a.icon),
    h('span', { class: 'grow' },
      h('span', { class: 'fly-line ellipsis' }, many ? `${a.label} · ${line}` : line),
      h('span', { class: 'fly-sub ellipsis' }, sub),
      a.progress != null ? h('span', { class: 'progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(a.progress * 100)) },
        h('span', { style: `width:${Math.max(2, Math.round(a.progress * 100))}%` })) : null));
  return h('div', { class: 'fly-card' }, card, many ? actions(a, true) : null);
}

/** One account's buttons; short names where each account has its own row. */
function actions(a, short) {
  return h('nav', { class: 'fly-actions', 'aria-label': a.label },
    action('folder-open', short ? t('Folder') : t('Open folder'), () => go('folder', a.id), !a.folder),
    action('globe', short ? t('Web') : t('Open on web'), () => go('web', a.id)),
    action('refresh-cw', short ? t('Sync') : t('Sync now'), () => go('sync', a.id).then(load), !a.running || a.paused || a.icon === 'syncing'),
    a.paused ? action('play', t('Resume'), () => go('pause', a.id).then(load)) : action('pause', t('Pause'), () => go('pause', a.id).then(load), !a.folder));
}

function activeRow(f) {
  const pct = f.size ? Math.min(100, Math.round((f.done / f.size) * 100)) : 0;
  return h('li', { class: 'fly-row' },
    fileIcon(nameOf(f.path), false),
    h('span', { class: 'grow' },
      h('span', { class: 'fly-name ellipsis', title: f.path }, nameOf(f.path)),
      f.batch ? h('span', { class: 'fly-sub' }, f.up ? t('Uploading') : t('Downloading'))
        : h('span', { class: 'progress' }, h('span', { style: `width:${Math.max(2, pct)}%` }))),
    h('span', { class: 'fly-meta tnum' }, f.batch ? size(f.size) : t('{done} of {size}', { done: size(f.done), size: size(f.size) })));
}

function recentRow(x) {
  const rel = x.kind === 'conflict' && x.copy ? x.copy : x.path;
  return h('li', {},
    h('button', { class: 'fly-row', onclick: () => (x.canShow ? go('show', x.account, rel) : go('activity', x.account)), title: x.canShow ? t('Show in {app}', { app: files }) : t('Show all activity') },
      fileIcon(nameOf(x.path), false),
      h('span', { class: 'grow' },
        h('span', { class: 'fly-name ellipsis' }, nameOf(x.path)),
        h('span', { class: 'fly-sub ellipsis' }, what(x))),
      h('span', { class: 'fly-meta tnum' }, shortWhen(x.time))));
}

function render(d) {
  const first = d.accounts[0];
  const head = h('header', { class: 'fly-head' },
    h('span', { class: 'brand' }, h('img', { src: 'brand/cloud-symbol.svg', alt: '' }), 'Cloudy'),
    h('button', { class: 'btn icon-only', onclick: () => go('settings'), title: t('Settings'), 'aria-label': t('Settings') }, icon('settings')),
    first ? h('button', { class: 'fly-me', onclick: () => go('account', first.id), title: first.displayName || first.user, 'aria-label': t('Open Cloudy') }, avatar(first)) : null);

  if (!first) {
    panel.replaceChildren(...[head,
      h('div', { class: 'fly-empty' }, h('p', {}, t('Sign in to start syncing.')),
        h('button', { class: 'btn primary', onclick: () => go('account') }, t('Sign in…'))),
      foot(d)]);
    return;
  }

  const many = d.accounts.length > 1;
  const active = d.accounts.flatMap((a) => a.active).slice(0, 3);
  const recent = d.accounts.flatMap((a) => a.recent).sort((x, y) => y.time - x.time).slice(0, Math.max(0, (many ? 3 : 4) - Math.min(active.length, 2)));
  const rows = [...active.map(activeRow), ...recent.map(recentRow)];

  panel.replaceChildren(...[head,
    h('section', { class: 'fly-cards' }, d.accounts.map((a) => statusCard(a, many))),
    h('section', { class: 'fly-list', 'aria-label': t('Recent activity') },
      h('h2', {}, t('Recent activity')),
      rows.length ? h('ul', {}, rows) : h('p', { class: 'fly-none' }, t('Nothing synced yet.')),
      h('button', { class: 'link small', onclick: () => go('activity', first.id) }, t('Show all activity'))),
    many ? null : actions(first),
    foot(d)].filter(Boolean));
}

const action = (ic, label, fn, disabled) => h('button', { onclick: fn, disabled }, icon(ic), h('span', {}, label));

function foot(d) {
  const update = d.update ? h('button', { class: 'link fly-update', onclick: () => go('update') }, t('Restart to update to {version}', { version: d.update }))
    : d.download ? h('button', { class: 'link fly-update', onclick: () => go('download') }, t('Download Cloudy {version}', { version: d.download })) : null;
  return h('footer', {}, update,
    h('div', { class: 'fly-foot' },
      h('button', { class: 'btn primary', onclick: () => go('account', d.accounts[0]?.id) }, t('Open Cloudy')),
      h('button', { class: 'btn ghost', onclick: () => go('quit') }, t('Quit Cloudy'))));
}

// Right after it opened, a click here is the second one of a double click on the icon (the panel may cover it): the
// shell opens the window, and no button under the pointer may take it (Quit!).
let shownAt = performance.now();
const second = (e) => {
  if (performance.now() - shownAt > 500) return false;
  e.stopPropagation();
  e.preventDefault();
  void go('second');
  return true;
};
document.addEventListener('click', (e) => { if (e.detail !== 0) second(e); }, true); // detail 0: the keyboard
// The right button counts the same; later it does nothing here (never the web view's own menu: Back, Reload…).
document.addEventListener('contextmenu', (e) => { if (!second(e)) e.preventDefault(); }, true);

// Height: the panel window takes the page's height (flyout.rs keeps it within the screen). Measured after each load
// too: on Linux nothing is reported while the window is still hidden, and it is shown only once its height is known.
// (the text sizes are right only with the page's own font, which a hidden page does not load by itself)
const fonts = Promise.all([400, 500, 600].map((w) => document.fonts.load(`${w} 14px Inter`))).catch(() => {});
let lastH = 0;
function measure() {
  const px = panel.scrollHeight;
  if (px && px !== lastH) { if (!lastH) shownAt = performance.now(); lastH = px; void cloudy.call('flyoutHeight', px); }
}
new ResizeObserver(() => { void fonts.then(measure); }).observe(panel);

let busy = false;
async function load() {
  if (busy) return;
  busy = true;
  try { render(await cloudy.call('flyout')); await fonts; measure(); } catch { /* shown again on the next tick */ } finally { busy = false; }
}
cloudy.onUpdate(() => { shownAt = performance.now(); void load(); }); // sent when the panel is shown again
setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 1000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void load(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') void go('hide'); });
void load();

// The Windows tray panel (main.ts "tray panel"): status, what is going up or down, the last few things done, buttons.
// It asks for its data once a second while shown; it may only use the FLYOUT_CALLS handlers.
import { t, h, icon, syncIcon, fileIcon, size, count, shortWhen, avatar } from './ui.js';

const panel = document.getElementById('panel');
const go = (what, id, rel) => cloudy.call('flyoutDo', what, id, rel);
const nameOf = (p) => p.slice(p.lastIndexOf('/') + 1);
const folderOf = (p) => { const i = p.lastIndexOf('/'); return i < 0 ? t('your Cloudy folder') : nameOf(p.slice(0, i)); };

function what(x) {
  switch (x.kind) {
    case 'uploaded': return t('Uploaded to {folder}', { folder: folderOf(x.path) });
    case 'downloaded': return t('Downloaded to {folder}', { folder: folderOf(x.path) });
    case 'moved': return x.from ? t('Moved from {folder}', { folder: folderOf(x.from + '/x') === t('your Cloudy folder') ? folderOf(x.from) : nameOf(x.from) }) : t('Moved');
    case 'conflict': return t('Edited in two places: kept both');
    default: return '';
  }
}

function statusCard(a, many) {
  const line = a.moving
    ? t(a.moving === 1 ? 'Syncing 1 file · {size} left' : 'Syncing {count} files · {size} left', { count: count(a.moving), size: size(a.left) })
    : a.status;
  const sub = a.detail || (many ? `${a.label} · ${a.host}` : `${a.user} · ${a.host}`);
  return h('button', { class: `fly-status ${a.icon}`, onclick: () => go('account', a.id), title: t('Open Cloudy') },
    syncIcon(a.icon, 'lg'),
    h('span', { class: 'grow' },
      h('span', { class: 'fly-line ellipsis' }, line),
      h('span', { class: 'fly-sub ellipsis' }, sub),
      a.progress != null ? h('span', { class: 'progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(a.progress * 100)) },
        h('span', { style: `width:${Math.max(2, Math.round(a.progress * 100))}%` })) : null));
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
    h('button', { class: 'fly-row', onclick: () => go('show', x.account, rel), title: t('Show in {app}', { app: t('File Explorer') }) },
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
    first ? h('button', { class: 'fly-me', onclick: () => go('account', first.id), title: first.displayName || first.user, 'aria-label': t('Open Cloudy') }, avatar(first)) : null);

  if (!first) {
    panel.replaceChildren(head,
      h('div', { class: 'fly-empty' }, h('p', {}, t('Sign in to start syncing.')),
        h('button', { class: 'btn primary', onclick: () => go('settings') }, t('Sign in…'))),
      foot(d));
    return;
  }

  const active = d.accounts.flatMap((a) => a.active).slice(0, 3);
  const recent = d.accounts.flatMap((a) => a.recent).sort((x, y) => y.time - x.time).slice(0, Math.max(0, 4 - Math.min(active.length, 2)));
  const rows = [...active.map(activeRow), ...recent.map(recentRow)];

  panel.replaceChildren(head,
    h('section', { class: 'fly-cards' }, d.accounts.map((a) => statusCard(a, d.accounts.length > 1))),
    h('section', { class: 'fly-list', 'aria-label': t('Recent transfers') },
      h('h2', {}, t('Recent transfers')),
      rows.length ? h('ul', {}, rows) : h('p', { class: 'fly-none' }, t('Nothing synced yet.')),
      h('button', { class: 'link small', onclick: () => go('activity', first.id) }, t('Show all activity'))),
    h('nav', { class: 'fly-actions' },
      action('folder-open', t('Open folder'), () => go('folder', first.id), !first.folder),
      action('globe', t('Open on the web'), () => go('web', first.id)),
      d.allPaused ? action('play', t('Resume syncing'), () => go('pause').then(load)) : action('pause', t('Pause syncing'), () => go('pause').then(load)),
      action('settings', t('Settings'), () => go('settings'))),
    foot(d));
}

const action = (ic, label, fn, disabled) => h('button', { onclick: fn, disabled }, icon(ic), h('span', {}, label));

function foot(d) {
  return h('footer', { class: 'fly-foot' },
    d.update ? h('button', { class: 'link', onclick: () => go('update') }, t('Restart to update to {version}', { version: d.update }))
      : h('span', { class: 'muted small' }, t('Version {version}', { version: d.version })),
    h('button', { class: 'btn ghost', onclick: () => go('quit') }, t('Quit Cloudy')));
}

// Height: the panel window takes the page's height (main.ts keeps it within the screen).
let lastH = 0;
new ResizeObserver(() => {
  const px = panel.scrollHeight;
  if (px !== lastH) { lastH = px; void cloudy.call('flyoutHeight', px); }
}).observe(panel);

let busy = false;
async function load() {
  if (busy) return;
  busy = true;
  try { render(await cloudy.call('flyout')); } catch { /* shown again on the next tick */ } finally { busy = false; }
}
cloudy.onUpdate(() => void load()); // sent when the panel is shown again
setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 1000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void load(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') void go('hide'); });
void load();

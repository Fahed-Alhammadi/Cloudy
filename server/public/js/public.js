// Public link page (/s/<token>, its folders /s/<token>/<id>): browse, preview, download and (optionally) upload.
import { get, post } from './api.js';
import { h, icon, fileIcon, formatSize, formatDate, fullDate, showError, promptDialog, shownName } from './ui.js';
import { viewPrefs, chooseSort, setView, sortItems, tileArt } from './listprefs.js';
import { openViewer, kindOf, consumeViewerBack } from './viewer.js';
import { uploadAll, filesFromInput, filesFromDrop } from './upload.js';
import { t, locale } from './i18n.js';

// Only a real token goes into API paths (a crafted "/s/%2e%2e" would otherwise point them elsewhere).
const rawToken = location.pathname.split('/')[2] ?? '';
const token = /^[\w-]+$/.test(rawToken) ? rawToken : '';
const base = `/api/public/${encodeURIComponent(token)}`;
const app = document.getElementById('app');
const url = (node, inline) => `${base}/nodes/${node.id}/download${inline ? '?inline' : ''}`;

const host = location.host;
const day = (d) => new Date(d).toLocaleDateString(locale(), { year: 'numeric', month: 'short', day: 'numeric' });

// The page: Cloudy's name on the left, where it comes from on the right; the content; a line at the bottom.
function frame(right, ...content) {
  app.replaceChildren(
    h('header', { class: 'topbar' }, h('span', { class: 'brand' }, h('img', { class: 'mark', src: '/favicon.svg', alt: '', width: 26, height: 26 }), 'Cloudy'),
      h('div', { class: 'grow' }), h('span', { class: 'public-from', dir: 'ltr' }, right)),
    h('main', { class: 'content public' }, ...content),
  );
}

const footer = (info) => h('p', { class: 'public-foot' },
  [info?.expiresAt && t('This link works until {date}', { date: day(info.expiresAt) }), t('Powered by Cloudy, a self-hosted cloud')].filter(Boolean).join(' · '));

/** A page with one message in the middle: a password to ask for, or why the link does not open. */
function statePage(ic, title, text, ...more) {
  frame(host, h('div', { class: 'public-state' }, h('span', { class: 'state-icon', 'aria-hidden': 'true' }, icon(ic)),
    h('h1', {}, title), text && h('p', {}, text), ...more));
}

function passwordForm() {
  dropHere = null; // files dropped on the password form went to the folder shown before (and failed)
  document.title = `${t('Protected link')} – Cloudy`;
  const pw = h('input', { type: 'password', required: true, autofocus: true, autocomplete: 'current-password', id: 'link-password' });
  const err = h('p', { class: 'field-error', role: 'alert', hidden: true });
  const field = h('label', { class: 'field', for: 'link-password' }, h('span', {}, t('Password')), pw);
  statePage('lock', t('This link needs a password'), t('Enter the password you were given with the link.'),
    h('form', { class: 'public-form', onsubmit: async (e) => {
      e.preventDefault();
      const btn = e.currentTarget.querySelector('button[type=submit]');
      btn.disabled = true;
      try {
        await post(`${base}/auth`, { password: pw.value });
        start();
      } catch (ex) {
        err.replaceChildren(icon('warning'), h('span', {}, ex.status === 403 ? t('Wrong password. Try again.') : t(ex.message)));
        err.hidden = false;
        field.classList.add('invalid');
        pw.setAttribute('aria-invalid', 'true');
        btn.disabled = false;
        pw.select();
      }
    } }, field, err, h('button', { class: 'btn primary block', type: 'submit' }, t('Open'))));
  pw.addEventListener('input', () => { err.hidden = true; field.classList.remove('invalid'); pw.removeAttribute('aria-invalid'); });
  pw.focus();
}

function unavailable(e) {
  dropHere = null;
  document.title = `${t('Link unavailable')} – Cloudy`;
  if (e?.body?.expired) {
    return statePage('timer', t('This link has expired'),
      t('It stopped working on {date}. Ask the person who shared it for a new link.', { date: day(e.body.expiredAt) }));
  }
  if (e?.status === 404 || !token) {
    return statePage('link', t('This link doesn’t work any more'), t('It may have been deleted, or the address is not complete. Ask the person who shared it for a new link.'));
  }
  statePage('warning', t('Link unavailable'), t(e?.message || String(e)),
    h('button', { class: 'btn', onclick: () => start() }, t('Try again')));
}

// What a file is, in a few words: "JPEG image", "PDF document", "Text file".
function typeLabel(node) {
  const ext = /\.([^.]+)$/.exec(node.name)?.[1]?.toUpperCase();
  const m = node.mime || '';
  if (m === 'application/pdf') return t('PDF document');
  if (m.startsWith('image/')) return ext ? t('{ext} image', { ext }) : t('Image');
  if (m.startsWith('video/')) return t('Video');
  if (m.startsWith('audio/')) return t('Audio');
  if (m.startsWith('text/')) return t('Text file');
  return ext ? t('{ext} file', { ext }) : t('File');
}

// Folders get their own address (/s/<token>/<id>), so the browser's Back button goes up again instead of leaving.
let linkInfo = null;
const folderPath = (id) => `/s/${token}` + (id === linkInfo.node.id ? '' : `/${id}`);
const shownFolder = () => Number(location.pathname.split('/')[3]) || linkInfo.node.id;
const openFolder = (id) => {
  if (location.pathname !== folderPath(id)) history.pushState(null, '', folderPath(id));
  showNode(linkInfo, id).catch(showError);
};
const showTop = () => {
  history.replaceState(null, '', folderPath(linkInfo.node.id));
  return showNode(linkInfo, linkInfo.node.id);
};
window.addEventListener('popstate', () => {
  if (consumeViewerBack()) return; // Back closed the viewer
  if (linkInfo) showNode(linkInfo, shownFolder()).catch(() => showTop().catch(showError));
});
// Before 1.18 a folder's address was /s/<token>#<id>: such links open the folder at its own address.
const fromOldAddress = () => {
  const old = /^#(\d+)$/.exec(location.hash);
  if (old) history.replaceState(null, '', folderPath(Number(old[1])));
  return !!old;
};
window.addEventListener('hashchange', () => {
  if (linkInfo && fromOldAddress()) showNode(linkInfo, shownFolder()).catch(() => showTop().catch(showError));
});

/** A request that needs the link's password (it was set while this page was open): ask for it. */
const needsPassword = (e) => e?.status === 401;

// Only the folder asked for last is drawn. Two folders clicked in quick succession used to end with whichever answer
// came later: folder A's files under folder B's address, and uploads then went into A.
let showSeq = 0;
async function showNode(info, id) {
  const seq = ++showSeq;
  let data;
  try {
    data = await get(`${base}/nodes/${id}`);
  } catch (e) {
    if (seq !== showSeq) return;
    if (needsPassword(e)) return passwordForm();
    throw e;
  }
  if (seq !== showSeq) return;
  const by = info.ownerName ? t('shared by {name}', { name: info.ownerName }) : null;
  const head = (node, meta, ...buttons) => h('div', { class: 'public-head' },
    h('span', { class: 'public-icon', 'aria-hidden': 'true' }, fileIcon(node)),
    h('div', { class: 'grow' }, h('h1', { dir: 'auto' }, shownName(node.name)), h('p', {}, meta.filter(Boolean).join(' · '))),
    ...buttons);
  const thumb = info.thumbnails ? (c) => `${base}/nodes/${c.id}/thumb?v=${encodeURIComponent(c.etag || c.mtime)}` : null;
  if (!data.node.isDir) {
    const node = data.node;
    const kind = kindOf(node);
    const inline = url(node, true);
    const full = () => openViewer([node], 0, { url, canEdit: false });
    // The preview: the picture, the PDF, the player or the text itself; otherwise the file's icon and Download.
    let preview;
    if (kind === 'image') preview = h('button', { type: 'button', class: 'public-picture', 'aria-label': t('Full screen'), onclick: full }, h('img', { src: inline, alt: shownName(node.name) }));
    else if (kind === 'pdf') preview = h('iframe', { class: 'public-pdf', src: inline, title: shownName(node.name) });
    else if (kind === 'video') preview = h('video', { src: inline, controls: true, playsinline: true, preload: 'metadata' });
    else if (kind === 'audio') preview = h('div', { class: 'audio-card' }, icon('audio'), h('audio', { src: inline, controls: true, preload: 'metadata' }));
    else if (kind === 'text' && node.size <= 2 * 1024 * 1024) {
      preview = h('pre', { class: 'public-text', dir: 'auto' }, t('Loading…'));
      fetch(inline, { credentials: 'same-origin' }).then((r) => (r.ok ? r.text() : Promise.reject(new Error(r.statusText))))
        .then((text) => { preview.textContent = text; }, () => { preview.textContent = t('This file cannot be shown in the browser.'); });
    } else preview = h('div', { class: 'no-preview' }, fileIcon(node), h('p', {}, t('No preview available for this file type.')));
    frame(t('Shared from {host}', { host }),
      head(node, [typeLabel(node), formatSize(node.size), by],
        kind === 'image' && h('button', { class: 'btn', onclick: full }, icon('eye'), h('span', { class: 'btn-label' }, t('Full screen'))),
        h('a', { class: 'btn primary', href: url(node, false), download: node.name }, icon('download'), t('Download'))),
      h('div', { class: `public-preview kind-${kind || 'none'}` }, preview),
      footer(info));
    return;
  }

  // An upload that finishes after the visitor opened another folder must not pull them back here.
  const reload = () => { if (shownFolder() === id) showNode(info, id).catch(showError); };
  const target = {
    parentId: id,
    startUrl: `${base}/uploads`,
    listChildren: async (pid) => (await get(`${base}/nodes/${pid}`)).children,
    mkdir: (pid, name) => post(`${base}/nodes/${pid}/folders`, { name }),
    askConflicts: false, // visitors never replace files: the server stores theirs as "name (2)"
  };
  const here = { id, name: data.node.name };
  const upload = (items) => uploadAll(items, target, reload, { dest: here });
  const fileInput = h('input', { type: 'file', multiple: true, hidden: true, onchange: (e) => { upload(filesFromInput(e.target)); e.target.value = ''; } });
  const look = viewPrefs();
  const items = sortItems(data.children, look);
  const files = items.filter((c) => !c.isDir);
  const crumbs = h('nav', { class: 'breadcrumb' }, data.breadcrumb.map((c, i) => [
    i ? h('span', { class: 'sep' }, icon('right')) : null,
    h('button', { class: 'crumb', dir: 'auto', 'aria-current': c.id === id ? 'location' : null, onclick: () => openFolder(c.id) }, shownName(c.name)),
  ]));

  const open = (c) => {
    if (c.isDir) openFolder(c.id);
    else openViewer(files, files.indexOf(c), { url, canEdit: false });
  };
  const keys = (c) => (e) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter') { e.preventDefault(); open(c); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const to = e.key === 'ArrowDown' ? e.currentTarget.nextElementSibling : e.currentTarget.previousElementSibling;
      if (to) { e.preventDefault(); to.focus(); }
    }
  };
  const download = (c) => h('a', { class: 'icon-btn', href: url(c, false), download: c.name, 'aria-label': t('Download {name}', { name: shownName(c.name) }), onclick: (e) => e.stopPropagation() }, icon('download'));
  const resort = (key) => { chooseSort(look, key); reload(); };
  const th = (key, label, cls) => {
    const on = look.key === key;
    return h('th', { class: cls, 'aria-sort': on ? (look.desc ? 'descending' : 'ascending') : null },
      h('button', { type: 'button', class: 'th-sort', onclick: () => resort(key) }, label, icon(on ? (look.desc ? 'down' : 'up') : 'blank')));
  };
  let list;
  if (!items.length) {
    list = h('div', { class: 'empty' }, icon('folder'), h('p', {}, info.canEdit ? t('Empty folder — drop files here to upload') : t('Empty folder')));
  } else if (look.view === 'grid') {
    const tile = (c) => (c.isDir
      ? h('div', { class: 'file-row tile folder', tabindex: 0, role: 'listitem', onclick: () => open(c), onkeydown: keys(c) }, fileIcon(c), h('span', { class: 'tile-name', dir: 'auto' }, shownName(c.name)))
      : h('div', { class: 'file-row tile', tabindex: 0, role: 'listitem', onclick: () => open(c), onkeydown: keys(c) }, tileArt(c, thumb),
          h('div', { class: 'tile-name', dir: 'auto', title: shownName(c.name) }, shownName(c.name)),
          h('div', { class: 'tile-meta' }, h('span', {}, formatSize(c.size)), h('span', { title: fullDate(c.mtime) }, formatDate(c.mtime))),
          h('div', { class: 'tile-more' }, download(c))));
    const dirs = items.filter((c) => c.isDir);
    list = h('div', { class: 'file-tiles', role: 'list' },
      dirs.length > 0 && h('div', { class: 'file-grid folders' }, dirs.map(tile)),
      files.length > 0 && h('div', { class: 'file-grid' }, files.map(tile)));
  } else {
    list = h('table', { class: 'file-table' },
      h('thead', {}, h('tr', {}, th('name', t('Name'), 'col-name'), th('size', t('Size'), 'col-size'), th('mtime', t('Modified'), 'col-date'), h('th', { class: 'col-actions' }, h('span', { class: 'sr-only' }, t('Actions'))))),
      h('tbody', {}, items.map((c) => h('tr', { class: 'file-row', tabindex: 0, onclick: () => open(c), onkeydown: keys(c) },
        h('td', { class: 'col-name' }, h('div', { class: 'name-cell' }, fileIcon(c), h('span', { class: 'name', dir: 'auto' }, shownName(c.name)))),
        h('td', { class: 'col-size' }, formatSize(c.size)),
        h('td', { class: 'col-date', title: fullDate(c.mtime) }, formatDate(c.mtime)),
        h('td', { class: 'col-actions' }, download(c))))));
  }
  const viewBtn = (v, label, ic) => h('button', { type: 'button', 'aria-pressed': String(look.view === v), 'aria-label': label, title: label,
    onclick: () => { if (look.view !== v) { setView(v); reload(); } } }, icon(ic));

  const count = data.children.length;
  const view = h('section', { class: 'files-view', 'data-drop-label': t('Drop to upload') },
    head(data.node, [count === 1 ? t('1 item') : t('{n} items', { n: count }), by, info.canEdit && t('you can add files')],
      h('a', { class: 'btn primary', href: url(data.node, false), download: '' }, icon('download'), h('span', { class: 'btn-label' }, t('Download all')))),
    h('div', { class: 'toolbar' }, data.breadcrumb.length > 1 ? crumbs : null, h('div', { class: 'grow' }),
      items.length > 0 && h('div', { class: 'seg', role: 'group', 'aria-label': t('View') }, viewBtn('list', t('List'), 'list'), viewBtn('grid', t('Grid'), 'grid')),
      info.canEdit && h('button', { class: 'btn', onclick: async () => {
        const name = await promptDialog(t('New folder'), t('Folder name'), t('New folder'), t('Create'));
        if (name) await post(`${base}/nodes/${id}/folders`, { name }).then(reload, showError);
      } }, icon('folderPlus'), h('span', { class: 'btn-label' }, t('New folder'))),
      info.canEdit && h('button', { class: 'btn', onclick: () => fileInput.click() }, icon('upload'), h('span', { class: 'btn-label' }, t('Upload'))),
      fileInput),
    list,
  );
  dropHere = info.canEdit ? { view, upload } : null;
  frame(t('Shared from {host}', { host }), view, footer(info));
}

// Files dragged anywhere onto the page go into the folder on screen when the link allows uploads; otherwise the drop is
// ignored (the browser used to open the dropped file and leave the page).
let dropHere = null;
let dragDepth = 0;
const hasFiles = (e) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
window.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = dropHere && !document.querySelector('dialog[open]') ? 'copy' : 'none';
});
window.addEventListener('dragenter', (e) => { if (hasFiles(e) && dropHere) { dragDepth++; dropHere.view.classList.add('dragging'); } });
window.addEventListener('dragleave', () => { if (dropHere && --dragDepth <= 0) { dragDepth = 0; dropHere.view.classList.remove('dragging'); } });
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  dropHere?.view.classList.remove('dragging');
  if (!dropHere || !dropHere.view.isConnected || document.querySelector('dialog[open]')) return;
  const { upload } = dropHere;
  filesFromDrop(e.dataTransfer).then((items) => upload(items)).catch(showError);
});

async function start() {
  try {
    if (!token) throw new Error('Not found');
    const info = await get(base);
    if (info.needsPassword) return passwordForm();
    linkInfo = info;
    document.title = `${shownName(info.node.name)} – Cloudy`;
    fromOldAddress();
    await showNode(info, shownFolder()).catch(showTop);
  } catch (e) {
    unavailable(e);
  }
}

start();

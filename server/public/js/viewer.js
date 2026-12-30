// Full-screen HTML5 viewer: images, video, audio, PDF and an editable text view.
import { api } from './api.js';
import { h, icon, fileIcon, formatSize, toast, toastRegion, showError, confirmDialog, modal, showMenu, shownName } from './ui.js';
import { t } from './i18n.js';

const TEXT_LIMIT = 2 * 1024 * 1024;

const OFFICE = /^application\/(vnd\.openxmlformats|vnd\.oasis\.opendocument|msword|vnd\.ms-)/;

export function kindOf(node) {
  const m = node.mime || '';
  if (/^image\/(png|jpeg|gif|webp|avif|bmp|x-icon)$/.test(m)) return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  if (m === 'application/pdf') return 'pdf';
  if (OFFICE.test(m)) return null;
  if (m.startsWith('text/') || /^application\/((.+\+)?(json|xml)|(x-)?(javascript|yaml|sh)|sql|toml)$/.test(m)) return 'text';
  return null;
}

// Back closes the viewer: it adds a history entry when it opens. app.js asks whether a "back" was the viewer's own.
let ownBack = false;
export function consumeViewerBack() {
  const was = ownBack;
  ownBack = false;
  return was || !!document.querySelector('dialog.viewer[open]');
}

/**
 * Reads a text file for the editor: the byte-order mark and Windows line ends are remembered and written back
 * (saving used to drop them), and a file that is not UTF-8 is shown read-only (saving it would have damaged every
 * character outside ASCII for good).
 */
async function readText(res) {
  const bytes = new Uint8Array(await res.arrayBuffer());
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  let text;
  let utf8 = true;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    utf8 = false;
    text = new TextDecoder('utf-8').decode(bytes);
  }
  if (bom) text = text.replace(/^﻿/, '');
  const crlf = /\r\n/.test(text) && !/(^|[^\r])\n/.test(text);
  return { text, bom, crlf, utf8 };
}

/**
 * files: the sibling files (for prev/next), start: index.
 * src = { url(node, inline) -> string, preview?(node) -> PDF preview URL or null, canEdit: bool | (node) -> bool, onSaved?(),
 *         share?(node) -> null or a function that opens the Share dialog,
 *         menu?(node) -> the ⋯ menu's items (those marked `leaves` close the viewer first: rename, move, delete) }
 */
export function openViewer(files, start, src) {
  let index = start;
  let dirty = false;
  const stage = h('div', { class: 'viewer-stage' });
  const badge = h('span', { class: 'viewer-icon', 'aria-hidden': 'true' });
  const title = h('div', { class: 'viewer-title', id: 'viewer-title' });
  const actions = h('div', { class: 'viewer-actions' });
  const prev = h('button', { class: 'icon-btn viewer-nav prev', 'aria-label': t('Previous'), onclick: () => go(-1) }, icon('left'));
  const next = h('button', { class: 'icon-btn viewer-nav next', 'aria-label': t('Next'), onclick: () => go(1) }, icon('right'));
  const dlg = h('dialog', { class: 'viewer', 'aria-labelledby': 'viewer-title' },
    h('header', {}, badge, title, actions, h('span', { class: 'viewer-sep', 'aria-hidden': 'true' }),
      h('button', { class: 'icon-btn', 'aria-label': t('Close'), title: t('Close'), onclick: () => close() }, icon('x'))),
    stage, prev, next,
  );
  const setDirty = (on) => {
    dirty = on;
    dlg.dataset.dirty = String(on); // app.js: a session that ends now asks to sign in again instead of closing this
  };

  // Counts what was shown: an answer that comes after the user went on (also when they came back to the same file) is
  // dropped. Going A, B, A quickly used to put two editors for A on the page, and only one of them was saved.
  let shows = 0;

  // A file that can't be loaded says so in the viewer, with the download as a way out.
  function failed(e) {
    showError(e);
    const node = files[index];
    stage.replaceChildren(h('div', { class: 'no-preview' }, icon('file'), h('p', {}, t(e?.message || String(e))),
      h('a', { class: 'btn primary', href: src.url(node, false), download: node.name }, icon('download'), t('Download'))));
  }
  const gone = () => {
    const node = files[index];
    stage.replaceChildren(h('div', { class: 'no-preview' }, icon('file'), h('p', {}, t('This file is no longer available. It may have been moved, deleted or unshared.'))));
    title.replaceChildren(h('strong', { dir: 'auto' }, shownName(node.name)));
    actions.replaceChildren();
  };
  // A picture, video or sound that does not show: gone (404), or a format or a damage this browser cannot handle
  // (AVI, MKV, HEVC video…). Only the first is "no longer available"; the second offers the download.
  const mediaFailed = async (seq) => {
    if (seq !== shows) return;
    const node = files[index];
    const status = await fetch(src.url(node, false), { method: 'HEAD', credentials: 'same-origin' }).then((r) => r.status, () => 0);
    if (seq !== shows || !dlg.open) return; // moved on meanwhile
    if (status === 404) return gone();
    stage.replaceChildren(h('div', { class: 'no-preview' }, icon('file'), h('p', {}, t('This file cannot be shown in the browser.')),
      h('a', { class: 'btn primary', href: src.url(node, false), download: node.name }, icon('download'), t('Download'))));
  };

  const confirmDiscard = () => confirmDialog(t('Discard changes?'), t('You have unsaved changes.'), t('Discard'), true);
  // Closing the tab or reloading with unsaved text: the browser asks first.
  const beforeUnload = (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('beforeunload', beforeUnload);

  // The browser's Back closes the viewer (it used to leave the folder, and unsaved text with it).
  const openedAt = location.href;
  history.pushState({ cloudyViewer: true }, '', openedAt);
  let asking = false;
  const onPop = async () => {
    if (!dlg.open || asking) return; // Back again while "Discard changes?" is open: one question is enough
    asking = true;
    const leave = !dirty || (await confirmDiscard());
    asking = false;
    if (!leave) {
      // Stays open: its entry comes back (and the page's own entry first, when Back went past it).
      if (location.href !== openedAt) history.pushState(null, '', openedAt);
      history.pushState({ cloudyViewer: true }, '', openedAt);
      return;
    }
    finish();
    // Back pressed more than once went past the page the viewer was opened on: show the page the address is at now.
    if (location.href !== openedAt) window.dispatchEvent(new Event('cloudy:navigate'));
  };
  window.addEventListener('popstate', onPop);

  function finish() {
    window.removeEventListener('popstate', onPop);
    window.removeEventListener('beforeunload', beforeUnload);
    if (dlg.open) dlg.close();
  }

  async function close() {
    if (dirty && !(await confirmDiscard())) return;
    setDirty(false);
    finish();
    if (history.state?.cloudyViewer) { ownBack = true; history.back(); }
  }

  async function go(delta) {
    if (dirty && !(await confirmDiscard())) return;
    const n = files.length;
    index = (index + delta + n) % n;
    show();
  }

  /** Shows the file at `index`. A failure of a file the user has left already must not replace the one on screen. */
  function show() {
    const seq = ++shows;
    return draw(seq).catch((e) => { if (seq === shows) failed(e); });
  }

  async function draw(seq) {
    setDirty(false);
    const node = files[index];
    src.opened?.(node); // signed-in pages only: puts the file at the top of Recent
    const kind = kindOf(node);
    // Name, and under it the size and where it is in the folder ("2.4 MB · 3 of 12").
    const size = h('span', {}, formatSize(node.size));
    title.replaceChildren(h('strong', { dir: 'auto', title: shownName(node.name) }, shownName(node.name)),
      h('small', {}, size, files.length > 1 ? ` · ${t('{n} of {total}', { n: index + 1, total: files.length })}` : ''));
    badge.replaceChildren(fileIcon(node));
    const share = src.share?.(node);
    const menu = src.menu?.(node)?.filter(Boolean);
    actions.replaceChildren(...[
      share && h('button', { type: 'button', class: 'btn ghost', onclick: share }, icon('share'), h('span', { class: 'btn-label' }, t('Share'))),
      h('a', { class: 'btn ghost', href: src.url(node, false), download: node.name }, icon('download'), h('span', { class: 'btn-label' }, t('Download'))),
      menu?.length > 0 && h('button', { type: 'button', class: 'icon-btn', 'aria-haspopup': 'menu', 'aria-label': t('More actions'), title: t('More actions'),
        onclick: (e) => showMenu(e.currentTarget, menu.map((m) => (m === '-' || !m.leaves ? m
          : { ...m, onclick: async () => { if (dirty && !(await confirmDiscard())) return; setDirty(false); await close(); m.onclick(); } }))) }, icon('more')),
    ].filter(Boolean));
    prev.hidden = next.hidden = files.length < 2;
    stage.replaceChildren();
    const inline = src.url(node, true);
    // Video and audio wait for Play (they used to start, with sound, as soon as they were opened).
    if (kind === 'image') stage.append(h('img', { src: inline, alt: shownName(node.name), onerror: () => mediaFailed(seq) }));
    else if (kind === 'video') stage.append(h('video', { src: inline, controls: true, playsinline: true, preload: 'metadata', onerror: () => mediaFailed(seq) }));
    else if (kind === 'audio') stage.append(h('div', { class: 'audio-card' }, icon('audio'), h('div', { dir: 'auto' }, shownName(node.name)), h('audio', { src: inline, controls: true, preload: 'metadata', onerror: () => mediaFailed(seq) })));
    else if (kind === 'pdf') stage.append(h('iframe', { src: inline, title: shownName(node.name) }));
    else if (src.preview?.(node)) await showPreview(seq, node, src.preview(node));
    else if (kind === 'text' && node.size <= TEXT_LIMIT) await showText(seq, node, inline, size);
    else stage.append(h('div', { class: 'no-preview' }, icon('file'),
      h('p', {}, kind === 'text' ? t('This text file is too large to show here (over 2 MB). Download it to open it.') : t('No preview available for this file type.')),
      h('a', { class: 'btn primary', href: src.url(node, false), download: node.name }, icon('download'), t('Download'))));
  }

  /** Office document: the server converts it to PDF (can take a few seconds the first time). */
  async function showPreview(seq, node, url) {
    const note = h('div', { class: 'no-preview' }, icon('file'), h('p', {}, t('Preparing preview…')));
    stage.append(note);
    // Wait for the conversion, then let the iframe load the (now cached) PDF; the body isn't read here.
    const ctl = new AbortController();
    const res = await fetch(url, { credentials: 'same-origin', signal: ctl.signal });
    if (res.ok) ctl.abort();
    if (seq !== shows) return;
    if (!res.ok) {
      const msg = await res.json().then((j) => j.error, () => null);
      if (seq !== shows) return;
      note.replaceChildren(icon('file'), h('p', {}, msg ? t(msg) : t('No preview available for this file.')),
        h('a', { class: 'btn primary', href: src.url(node, false), download: node.name }, icon('download'), t('Download')));
      return;
    }
    stage.replaceChildren(h('iframe', { src: url, title: shownName(node.name) }));
  }

  async function showText(seq, node, inline, sizeLabel) {
    const res = await fetch(inline, { credentials: 'same-origin' });
    if (seq !== shows) return;
    if (res.status === 404) return gone();
    // An error page must never land in the editor (saving it would overwrite the file).
    if (!res.ok) throw new Error(await res.json().then((j) => j.error, () => res.statusText));
    const { text, bom, crlf, utf8 } = await readText(res);
    // The user may have gone on to another file while this one loaded.
    if (seq !== shows) return;
    // Asked per file: next/previous in Recent or Search goes through files of other owners (one read-only share among
    // them got an editable box whose Save then failed, and the other way round).
    const canEdit = typeof src.canEdit === 'function' ? !!src.canEdit(node) : !!src.canEdit;
    if (!canEdit || !utf8) {
      if (!utf8 && canEdit) stage.append(h('p', { class: 'viewer-note' }, t('This file is not UTF-8 text. It is shown read-only, so that saving cannot damage it.')));
      stage.append(h('pre', { class: 'text-view', dir: 'auto' }, text));
      return;
    }
    // The version of the text that is on screen, from its own answer: the list may be older (or newer) than the text. A
    // proxy that compresses may mark it as weak (W/) or add the compression to it ("…-gzip").
    let version = res.headers.get('etag')?.replace(/^W\//, '').replace(/^"|"$/g, '').replace(/-(gzip|br|zstd|deflate)$/, '') || node.etag;
    const area = h('textarea', { class: 'text-editor', spellcheck: 'false', dir: 'auto', 'aria-label': shownName(node.name), value: text });
    const encode = (value) => (bom ? '﻿' : '') + (crlf ? value.replace(/\n/g, '\r\n') : value);
    const saveAs = async (body, overwrite) => {
      const headers = { 'X-Cloudy-Request': '1', 'Content-Type': 'application/octet-stream' };
      if (!overwrite && version) headers['If-Match'] = `"${version}"`;
      const res2 = await fetch(`/api/nodes/${node.id}/content`, { method: 'PUT', headers, body: new Blob([body], { type: 'text/plain' }), credentials: 'same-origin' });
      if (res2.status === 401) window.dispatchEvent(new CustomEvent('cloudy:unauthorized'));
      const data = res2.headers.get('content-type')?.includes('json') ? await res2.json() : null;
      if (!res2.ok) { const err = new Error(data?.error || res2.statusText); err.status = res2.status; throw err; }
      return data;
    };
    const save = h('button', { class: 'btn primary', disabled: true, onclick: async () => {
      const sent = area.value;
      // The user may go on to another file while this save is on its way: only this file's entry and editor change.
      const at = index;
      const entry = files[at];
      save.disabled = true;
      try {
        let updated;
        try {
          updated = await saveAs(encode(sent), false);
        } catch (e) {
          if (e.status !== 412) throw e;
          // Someone else saved a newer version since this one was opened.
          const choice = await modal({
            title: t('This file was changed'),
            body: h('p', {}, t('Someone else saved "{name}" after you opened it. Overwriting replaces their changes (their version stays under Versions).', { name: shownName(node.name) })),
            buttons: [{ label: t('Cancel'), value: null }, { label: t('Overwrite'), value: 'overwrite', danger: true, primary: true }],
          });
          if (choice !== 'overwrite') { save.disabled = false; return; }
          updated = await saveAs(encode(sent), true);
        }
        if (files[at] === entry) files[at] = { ...entry, ...updated };
        version = updated?.etag ?? version;
        if (area.isConnected && files[index] === files[at]) {
          sizeLabel.textContent = formatSize(updated?.size ?? node.size);
          // Text typed while the save was on its way is still unsaved.
          setDirty(area.value !== sent);
          save.disabled = !dirty;
        }
        toast(t('Saved'));
        src.onSaved?.();
      } catch (e) {
        save.disabled = false;
        if (e.status !== 401) showError(e);
      }
    } }, icon('save'), t('Save'));
    area.addEventListener('input', () => { setDirty(true); save.disabled = false; });
    area.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); if (!save.disabled) save.click(); }
    });
    actions.prepend(save);
    stage.append(area);
    area.setSelectionRange(0, 0); // the start: with the cursor at the end the text opened scrolled down
    area.focus();
  }

  // A click on the dark area around a picture or a document closes the viewer.
  // Only when the press started there too: selecting text by dragging past the editor's edge ends with a click on the
  // stage, which closed the editor.
  let pressedOnStage = false;
  stage.addEventListener('pointerdown', (e) => { pressedOnStage = e.target === stage; });
  stage.addEventListener('click', (e) => {
    if (e.target === stage && pressedOnStage) close();
    pressedOnStage = false;
  });
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  dlg.addEventListener('keydown', (e) => {
    // Arrow keys inside the editor or a video/audio player (seeking, volume) stay there.
    if (/^(TEXTAREA|INPUT|VIDEO|AUDIO|SELECT)$/.test(e.target.tagName) || files.length < 2) return;
    // In right-to-left languages "previous" sits on the right, so the arrows swap too.
    const rtl = document.documentElement.dir === 'rtl';
    if (e.key === 'ArrowLeft') go(rtl ? 1 : -1);
    if (e.key === 'ArrowRight') go(rtl ? -1 : 1);
  });
  dlg.addEventListener('close', () => {
    shows++; // answers still on their way are for nobody
    window.removeEventListener('popstate', onPop);
    window.removeEventListener('beforeunload', beforeUnload);
    dlg.remove();
  });
  toastRegion(dlg); // "Saved" and failed saves are read out from the first one on (see toastRegion)
  document.body.append(dlg);
  dlg.showModal();
  show();
}

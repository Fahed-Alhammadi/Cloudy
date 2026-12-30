// Personal settings: /settings and /settings/security (/settings/devices opens Security). Administration is admin.js;
// it uses the helpers exported here (password confirmation, storage bar, relative times).
import { get, post, put, patch, del, api } from './api.js';
import { h, icon, avatar, isolate, formatSize, fullDate, toast, showError, modal, confirmDialog, promptDialog, copyText } from './ui.js';
import { passkeysSupported, createPasskey, isPasskeyCancel } from './passkey.js';
import { t, locale } from './i18n.js';

/** When an invitation ends, always as a relative time ("in 7 days", "in 5 hours"): the translations are written for it. */
export function until(iso) {
  const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });
  const seconds = (new Date(iso).getTime() - Date.now()) / 1000;
  return Math.abs(seconds) < 86400 ? rtf.format(Math.round(seconds / 3600), 'hour') : rtf.format(Math.round(seconds / 86400), 'day');
}

/** A page's tabs as links (each tab has its own address, so Back and bookmarks work). */
export function tabs(base, list, current, label) {
  return h('nav', { class: 'tabs', 'aria-label': label },
    list.map(([key, text]) => h('a', { class: 'tab', href: key ? `${base}/${key}` : base, 'aria-current': key === current ? 'page' : null }, t(text))));
}

/** A storage bar: `used` of `quota` bytes (nothing when there is no quota). */
export function meter(used, quota, cls = '') {
  if (!quota) return null;
  const pct = Math.min(100, (used / quota) * 100);
  return h('div', { class: `meter ${cls} ${pct >= 90 ? 'full' : ''}`, role: 'img', 'aria-label': t('{used} of {quota} used', { used: formatSize(used), quota: formatSize(quota) }) },
    h('span', { style: { width: `${pct}%` } }));
}

// ---------------------------------------------------------------- password confirmation
// Sensitive changes ask for the current password. A wrong one (or any other refusal) is shown inside the
// dialog/form, next to the field, and the dialog stays open for another try.

function passwordInput(label = t('Confirm with your password')) {
  const input = h('input', { type: 'password', autocomplete: 'current-password', required: true, 'aria-label': label });
  const error = h('p', { class: 'error', role: 'alert' });
  const field = h('label', { class: 'field' }, h('span', {}, label), input);
  return { input, error, field };
}

function inlineError(pw, e) {
  pw.error.textContent = t(e?.message || String(e));
  pw.input.focus();
  pw.input.select();
}

/**
 * Dialog that confirms an action with the password: `submit(password)` does the request and returns its result;
 * resolves with that result, or null when cancelled.
 */
export async function withPasswordDialog({ title, okLabel, danger = false, intro = null, fields = [], label, submit }) {
  const pw = passwordInput(label);
  let result = null;
  await modal({
    title,
    body: h('div', {}, intro, fields, pw.field, pw.error),
    buttons: [{ label: t('Cancel'), value: null }, { label: okLabel, value: 'ok', primary: true, danger }],
    onSubmit: async () => {
      pw.error.textContent = '';
      try { result = (await submit(pw.input.value)) ?? {}; return true; } catch (e) { inlineError(pw, e); return false; }
    },
  });
  return result;
}

const SETTINGS_TABS = [['', 'Account'], ['security', 'Security'], ['about', 'About']];

export async function renderSettings(main, ctx, tab = '') {
  // Signed-in devices moved into Security; the old address still opens it.
  if (tab === 'devices') { tab = 'security'; history.replaceState(history.state, '', '/settings/security'); }
  if (tab === 'license' || tab === 'third-party') return renderLegal(main, tab);
  if (tab === 'about') return renderAbout(main);
  if (!SETTINGS_TABS.some(([k]) => k === tab)) tab = '';
  const me = await get('/api/me');
  const rerender = () => renderSettings(main, ctx, tab).catch(showError);
  const sections = tab === 'security' ? await securitySections(me, rerender)
    : await accountSections(me, ctx, rerender);
  main.replaceChildren(h('section', { class: 'settings-view personal' },
    h('div', { class: 'page-head' }, h('h1', { class: 'view-title' }, icon('settings'), t('Settings'))),
    tabs('/settings', SETTINGS_TABS, tab, t('Settings')),
    sections));
}

// ---------------------------------------------------------------- account: picture, profile, storage, delete

/**
 * A picture chosen on this device as a square of at most 512 px (the middle of it), as WebP (JPEG where the browser
 * cannot write WebP). Made here, so the server never has to read the original, and what it stores carries no
 * location or camera data.
 */
async function squarePicture(file, size = 512) {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const out = Math.max(1, Math.min(size, side));
  const canvas = h('canvas', { width: out, height: out });
  const draw = (background) => {
    const g = canvas.getContext('2d');
    g.clearRect(0, 0, out, out);
    if (background) { g.fillStyle = background; g.fillRect(0, 0, out, out); }
    g.imageSmoothingQuality = 'high';
    g.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, out, out);
  };
  const encode = (type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  draw(null);
  let blob = await encode('image/webp', 0.9);
  if (!blob || blob.type !== 'image/webp') {
    draw('#ffffff'); // JPEG has no transparency: white instead of black behind see-through parts
    blob = await encode('image/jpeg', 0.9);
  }
  bitmap.close?.();
  if (!blob) throw new Error('encode');
  return blob;
}

function pictureSection(me, ctx) {
  const input = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp,image/gif,image/heic,image/avif,image/*', hidden: true, onchange: (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) choose(file).catch(showError);
  } });
  const choose = async (file) => {
    let blob;
    try { blob = await squarePicture(file); } catch { return void toast(t('This picture can’t be read. Use a JPEG, PNG or WebP picture.'), 'error'); }
    const url = URL.createObjectURL(blob);
    const saved = await modal({
      title: t('New profile picture'),
      body: h('div', { class: 'avatar-preview' }, h('img', { src: url, alt: t('Preview of your new profile picture') }),
        h('p', { class: 'muted small' }, t('This is how other people see you in Cloudy.'))),
      buttons: [{ label: t('Cancel'), value: null }, { label: t('Save picture'), value: 'ok', primary: true }],
      focusPrimary: true,
      onSubmit: async () => { await api('PUT', '/api/me/avatar', blob); return true; },
    });
    URL.revokeObjectURL(url);
    if (saved) {
      toast(t('Profile picture saved'));
      await redraw();
    }
  };
  // Only the picture is drawn again: the whole page used to be, and a name typed but not saved yet was gone.
  const redraw = async () => {
    await ctx.refreshPicture();
    me.avatar = ctx.me.avatar;
    const next = pictureSection(me, ctx);
    row.replaceWith(next);
    next.querySelector('button')?.focus({ preventScroll: true });
  };
  const remove = async () => {
    if (!(await confirmDialog(t('Remove profile picture'), t('Your initials are shown instead.'), t('Remove'), true))) return;
    try {
      await del('/api/me/avatar');
      toast(t('Profile picture removed'));
      await redraw();
    } catch (e) { showError(e); }
  };
  // One row of the Profile card: the picture, what it is for, and its buttons at the end.
  const row = h('div', { class: 'avatar-editor' }, avatar(me, 'xl'),
    h('div', { class: 'avatar-text' },
      h('strong', {}, t('Profile picture')),
      h('small', {}, t('Shown to people you share with. JPEG, PNG or WebP.'))),
    h('div', { class: 'avatar-actions' },
      h('button', { class: 'btn', type: 'button', onclick: () => input.click() }, icon('image'), me.avatar ? t('Change picture') : t('Upload picture')),
      me.avatar && h('button', { class: 'btn ghost', type: 'button', onclick: remove }, t('Remove'))),
    input);
  return row;
}

async function accountSections(me, ctx, rerender) {
  const options = await get('/api/auth/options').catch(() => ({}));
  const name = h('input', { type: 'text', value: me.displayName });
  const email = h('input', { type: 'email', value: me.email });
  const notifyShares = h('input', { type: 'checkbox', checked: me.notifyShares !== false });
  // The apps' link expiry dates are read in this zone.
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const timezone = h('select', {}, [...new Set([me.timezone || browserZone, ...zones])].filter(Boolean)
    .map((z) => h('option', { value: z, selected: z === (me.timezone || browserZone) }, z.replace(/_/g, ' '))));
  // Changing the email address needs the current password (reset links go there); other profile edits don't.
  const emailPw = passwordInput(t('Current password (needed to change the email)'));
  const emailPwBox = h('div', { class: 'wide', hidden: true }, emailPw.field, emailPw.error);
  const emailChanged = () => email.value.trim() !== (me.email || '');
  email.addEventListener('input', () => {
    emailPwBox.hidden = !emailChanged();
    emailPw.input.required = emailChanged();
    if (!emailChanged()) { emailPw.input.value = ''; emailPw.error.textContent = ''; }
  });
  emailPw.input.required = false;

  // Save changes stays off until something differs from what is saved.
  const saveBtn = h('button', { class: 'btn primary', type: 'submit', disabled: true }, t('Save changes'));
  const saved = () => ({ n: me.displayName || '', e: me.email || '', z: me.timezone || browserZone, s: me.notifyShares !== false });
  const dirty = () => {
    const was = saved();
    return name.value !== was.n || email.value.trim() !== was.e || timezone.value !== was.z || notifyShares.checked !== was.s;
  };
  const form = h('form', { class: 'card form-grid profile-card', oninput: () => { saveBtn.disabled = !dirty(); }, onchange: () => { saveBtn.disabled = !dirty(); }, onsubmit: busyForm(async () => {
    emailPw.error.textContent = '';
    const body = { displayName: name.value, email: email.value, notifyShares: notifyShares.checked, timezone: timezone.value };
    if (emailChanged()) body.password = emailPw.input.value;
    try {
      await patch('/api/me', body);
    } catch (err) {
      if (emailChanged()) inlineError(emailPw, err);
      else showError(err);
      return;
    }
    toast(t('Profile saved'));
    await ctx.refreshMe();
  }) },
    h('h2', { class: 'wide' }, t('Profile')),
    h('div', { class: 'wide' }, pictureSection(me, ctx)),
    h('label', { class: 'field' }, h('span', {}, t('Name')), name),
    h('label', { class: 'field' }, h('span', {}, t('Username')),
      h('span', { class: 'locked-input' }, h('input', { type: 'text', value: me.id, readonly: true, dir: 'ltr', 'aria-describedby': 'username-note' }), icon('lock'))),
    h('label', { class: 'field wide' }, h('span', {}, t('Email')), email,
      h('small', { class: 'field-hint' }, t('Used for password resets and share notifications.'))),
    emailPwBox,
    h('label', { class: 'field' }, h('span', {}, t('Time zone')), timezone,
      h('small', { class: 'field-hint' }, t('Link expiry dates from the phone apps are read in this zone.'))),
    // Only when this server can send email.
    options.passwordReset && h('label', { class: 'check wide' }, notifyShares, t('Email me when something is shared with me')),
    h('p', { id: 'username-note', class: 'sr-only' }, t('Your username can’t be changed.')),
    h('div', { class: 'wide row end' }, saveBtn));

  return [
    form,

    appearanceCard(),

    h('div', { class: 'card plain-row' },
      h('div', { class: 'grow' }, h('h2', {}, t('Storage')),
        h('p', { class: 'muted' }, me.quotaBytes
          ? t('{used} of {quota} used, including trash and versions.', { used: formatSize(me.used), quota: formatSize(me.quotaBytes) })
          : t('{used} used (no quota), including trash and versions.', { used: formatSize(me.used) })),
        meter(me.used, me.quotaBytes))),

    deleteAccountCard(),
  ];
}

/** Light, Dark or System, for this device only (js/theme.js keeps it in this browser's storage). */
function appearanceCard() {
  const current = window.cloudyTheme?.get() || 'system';
  const option = (value, label) => h('label', { class: `theme-choice${value === current ? ' on' : ''}` },
    h('span', { class: `theme-mock ${value}`, 'aria-hidden': 'true' },
      value === 'system' ? [h('span', { class: 'half light' }, h('i'), h('i')), h('span', { class: 'half dark' }, h('i'), h('i'))] : [h('i'), h('i')]),
    h('span', { class: 'theme-label' },
      h('input', { type: 'radio', name: 'theme', value, checked: value === current, onchange: (e) => {
        window.cloudyTheme?.set(value);
        e.target.closest('.themes').querySelectorAll('.theme-choice').forEach((c) => c.classList.toggle('on', c.contains(e.target)));
      } }),
      label));
  return h('div', { class: 'card' }, h('h2', {}, t('Appearance')),
    h('p', {}, t('Choose how Cloudy looks in this browser. System follows your device’s light or dark setting.')),
    h('div', { class: 'themes', role: 'radiogroup', 'aria-label': t('Appearance') },
      option('light', t('Light')), option('dark', t('Dark')), option('system', t('System'))));
}

// ---------------------------------------------------------------- security: password, two-step, passkeys, devices

/** One line of a Security card: a symbol on a tile, a title with a short explanation, and its action at the end. */
function secRow(symbol, title, sub, ...actions) {
  return h('div', { class: 'sec-row' }, h('span', { class: 'sec-tile', 'data-tile': symbol, 'aria-hidden': 'true' }, icon(symbol)),
    h('div', { class: 'sec-text' }, h('strong', { dir: 'auto' }, title), sub && h('small', {}, sub)),
    h('div', { class: 'sec-actions' }, actions));
}

async function securitySections(me, rerender) {
  const [passkeys, devices] = await Promise.all([get('/api/me/passkeys'), get('/api/me/app-passwords')]);
  return [
    h('div', { class: 'card sec-card first' },
      secRow('key', t('Password'), t('Changing it signs out your other devices.'),
        h('button', { class: 'btn', type: 'button', onclick: changePassword }, t('Change password')))),
    twoFactorCard(me, rerender),
    passkeysCard(passkeys, rerender),
    devicesCard(devices, rerender),
  ];
}

/** Change password: the current one, the new one twice. The dialog stays open on a mistake. */
async function changePassword() {
  const cur = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const pw1 = h('input', { type: 'password', autocomplete: 'new-password', minlength: 8, required: true });
  const pw2 = h('input', { type: 'password', autocomplete: 'new-password', minlength: 8, required: true });
  const error = h('p', { class: 'error', role: 'alert' });
  const show = h('input', { type: 'checkbox', onchange: (e) => { for (const i of [cur, pw1, pw2]) i.type = e.target.checked ? 'text' : 'password'; } });
  let done = false;
  await modal({
    title: t('Change password'),
    body: h('div', {},
      h('label', { class: 'field' }, h('span', {}, t('Current password')), cur),
      h('label', { class: 'field' }, h('span', {}, t('New password (8+ characters)')), pw1),
      h('label', { class: 'field' }, h('span', {}, t('Repeat new password')), pw2),
      h('label', { class: 'check' }, show, t('Show passwords')),
      h('p', { class: 'muted small' }, t('Your other devices and browsers are signed out. This one stays signed in.')),
      error),
    buttons: [{ label: t('Cancel'), value: null }, { label: t('Change password'), value: 'ok', primary: true }],
    onSubmit: async () => {
      error.textContent = '';
      if (pw1.value !== pw2.value) { error.textContent = t('The passwords do not match.'); pw2.focus(); return false; }
      try {
        await post('/api/me/password', { current: cur.value, password: pw1.value });
        done = true;
        return true;
      } catch (e) { error.textContent = t(e.message); cur.focus(); cur.select(); return false; }
    },
  });
  if (done) toast(t('Password changed'));
}

/** "Dec 7, 7:50 PM" (with the year when it is not this year): when a device or passkey was added or last used. */
function shortWhen(v) {
  const d = new Date(v);
  const opts = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return d.toLocaleString(locale(), opts);
}

/** A device's symbol from the name the app gave it ("Sarah's iPhone", "MacBook Pro", "Pixel 9"). */
function deviceSymbol(name) {
  return /iphone|android|pixel|galaxy|phone|ipad|tablet/i.test(name || '') ? 'phone' : 'laptop';
}

function devicesCard(devices, rerender) {
  const when = shortWhen;
  return h('div', { class: 'card sec-card' },
    h('h2', {}, t('Signed-in devices')),
    h('p', { class: 'sec-lead' }, t('Apps signed in to your account. Signing one out stops it syncing until you sign in again.')),
    devices.length
      ? h('div', { class: 'sec-list' }, devices.map((d) => secRow(deviceSymbol(d.name), d.name,
          [t('signed in {date}', { date: when(d.createdAt) }), d.lastUsedAt && t('last used {date}', { date: when(d.lastUsedAt) })].filter(Boolean).join(' · '),
          h('button', { class: 'btn', type: 'button', onclick: async () => {
            if (await confirmDialog(t('Sign out device'), t('"{name}" will be signed out.', { name: d.name }), t('Sign out'), true)) await del(`/api/me/app-passwords/${d.id}`).then(rerender, showError);
          } }, t('Sign out')))))
      : h('p', { class: 'muted' }, t('No apps are signed in. Phones and computers you sign in to show up here.')));
}

/** Form submit handler that disables the form's buttons while `fn` runs (no double submits). */
function busyForm(fn) {
  return async (e) => {
    e.preventDefault();
    const buttons = [...e.currentTarget.querySelectorAll('button')];
    buttons.forEach((b) => { b.disabled = true; });
    try { await fn(e); } catch (err) { showError(err); } finally { buttons.forEach((b) => { b.disabled = false; }); }
  };
}

// ---------------------------------------------------------------- delete account

// Same wording and flow as the Android and iPhone apps: explain what goes, confirm with the password, then sign out.
function deleteAccountCard() {
  const open = async () => {
    const deleted = await withPasswordDialog({
      title: t('Delete account?'), okLabel: t('Delete account'), danger: true,
      intro: h('p', {}, t('This permanently deletes your account and everything in it: files (including trash and versions), shares and links, and devices. It can’t be undone.')),
      submit: (password) => post('/api/me/delete', { password }),
    });
    if (deleted) {
      try { sessionStorage.setItem('cloudy-notice', 'deleted'); } catch { /* storage unavailable */ }
      location.assign('/'); // the session is gone: back to the sign-in page, which says the account was deleted
    }
  };
  return h('div', { class: 'card plain-row delete-row' },
    h('div', { class: 'grow' }, h('h2', {}, t('Delete account')),
      h('p', { class: 'muted' }, t('Removes your files, shares and links from this server for good.'))),
    h('button', { class: 'btn danger-outline', type: 'button', onclick: open }, t('Delete account…')));
}

// ---------------------------------------------------------------- passkeys

/** "Add a passkey": asks for a name and the password, then the browser makes it. True when one was added. */
export async function addPasskey() {
    const name = h('input', { type: 'text', maxlength: 60, placeholder: t('e.g. MacBook, iPhone, YubiKey'), 'aria-label': t('Passkey name') });
    const pw = passwordInput();
    let added = false;
    await modal({
      title: t('Add a passkey'),
      body: h('div', {},
        h('p', {}, t('Your device will ask you to confirm with your fingerprint, face, screen lock or security key.')),
        h('label', { class: 'field' }, h('span', {}, t('Name')), name),
        pw.field, pw.error),
      buttons: [{ label: t('Cancel'), value: null }, { label: t('Continue'), value: 'ok', primary: true }],
      onSubmit: async () => {
        pw.error.textContent = '';
        let options;
        try {
          options = await post('/api/me/passkeys/options', { password: pw.input.value });
        } catch (e) { inlineError(pw, e); return false; }
        try {
          const cred = await createPasskey(options);
          await post('/api/me/passkeys', { ...cred, name: name.value.trim() });
          added = true;
          return true;
        } catch (e) {
          if (e?.name === 'InvalidStateError') pw.error.textContent = t('This device already has a passkey for your account');
          else if (!isPasskeyCancel(e)) pw.error.textContent = t(e?.message || String(e));
          return false;
        }
      },
    });
    return added;
}

function passkeysCard(passkeys, rerender) {
  const add = async () => {
    if (await addPasskey()) { toast(t('Passkey added')); rerender(); }
  };

  const ipOnly = /^\d+(\.\d+){3}$/.test(location.hostname) || location.hostname.includes(':');
  return h('div', { class: 'card sec-card' }, h('h2', {}, t('Passkeys')),
    h('p', { class: 'sec-lead' }, t('Sign in with Touch ID, Face ID, your screen lock or a security key instead of a password. A passkey also skips the two-step code.')),
    passkeys.length > 0 && h('div', { class: 'sec-list' }, passkeys.map((p) => secRow('key', p.name,
      [t('added {date}', { date: shortWhen(p.createdAt) }), p.lastUsedAt && t('last used {date}', { date: shortWhen(p.lastUsedAt) })].filter(Boolean).join(' · '),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': t('Rename {name}', { name: p.name }), title: t('Rename'), onclick: async () => {
        const name = await promptDialog(t('Rename passkey'), t('Name'), p.name, t('Rename'));
        if (name) await patch(`/api/me/passkeys/${p.id}`, { name }).then(rerender, showError);
      } }, icon('edit')),
      h('button', { class: 'btn ghost', type: 'button', onclick: async () => {
        // The account password, as for adding one: a stolen session alone must not take away the second step.
        const removed = await withPasswordDialog({
          title: t('Remove passkey'), okLabel: t('Remove'), danger: true,
          intro: h('p', {}, t('You will no longer be able to sign in with "{name}". Also delete it from the device or password manager.', { name: p.name })),
          submit: (password) => del(`/api/me/passkeys/${p.id}`, { password }),
        });
        if (removed) rerender();
      } }, t('Remove'))))),
    ipOnly
      ? h('p', { class: 'muted small' }, t('Passkeys need the server’s name (for example cloud.example.com), not an IP address.'))
      : passkeysSupported()
      ? h('div', { class: 'sec-foot' }, h('button', { class: 'btn', type: 'button', onclick: add }, icon('plus'), t('Add a passkey')))
      : h('p', { class: 'muted small' }, t('This browser cannot create passkeys here. Passkeys need HTTPS (or localhost) and a recent browser.')));
}

// ---------------------------------------------------------------- two-factor authentication

function recoveryCodesBody(codes) {
  const text = codes.join('\n');
  return h('div', {},
    h('p', {}, t('Save these recovery codes somewhere safe. Each one signs you in once if you lose your phone. They will not be shown again.')),
    h('pre', { class: 'recovery-codes' }, text),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn', onclick: () => copyText(text) }, icon('copy'), t('Copy')),
      h('button', { type: 'button', class: 'btn', onclick: () => {
        // A short-lived blob URL (one per click, released right after) instead of one kept for the whole session.
        const url = URL.createObjectURL(new Blob([`Cloudy recovery codes\n\n${text}\n`], { type: 'text/plain' }));
        const a = h('a', { href: url, download: 'cloudy-recovery-codes.txt' });
        document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } }, icon('download'), t('Download'))));
}

/** Turning two-step verification on: password, QR code, first code, recovery codes. True once it is on. */
export async function turnOnTwoStep() {
  // Step 1: the password (the server checks it before handing out a new secret).
  const setup = await withPasswordDialog({
    title: t('Turn on two-step verification'), okLabel: t('Continue'),
    submit: (password) => post('/api/me/2fa/setup', { password }),
  });
  if (!setup?.secret) return false;
  const codeError = h('p', { class: 'error', role: 'alert' });
  const code = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', required: true, placeholder: '123 456', 'aria-label': t('Code from the app') });
  let codes = null;
  await modal({
    title: t('Turn on two-step verification'),
    body: h('div', { class: 'twofa-setup' },
      h('p', {}, t('1. Scan this QR code with an authenticator app (Google Authenticator, Microsoft Authenticator, Authy, 1Password…).')),
      h('img', { class: 'qr', alt: t('QR code for your authenticator app'), src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(setup.qrSvg) }),
      h('p', { class: 'muted small' }, t("Can't scan? Enter this key manually:"), ' ', h('code', { class: 'secret', dir: 'ltr' }, setup.secret.replace(/(.{4})/g, '$1 ').trim())),
      h('label', { class: 'field' }, h('span', {}, t('2. Enter the 6-digit code the app shows')), code), codeError),
    buttons: [{ label: t('Cancel'), value: null }, { label: t('Turn on'), value: 'ok', primary: true }],
    onSubmit: async () => {
      codeError.textContent = '';
      try {
        codes = (await post('/api/me/2fa/enable', { code: code.value })).recoveryCodes;
        return true;
      } catch (e) { codeError.textContent = t(e.message); code.focus(); code.select(); return false; }
    },
  });
  if (!codes) return false;
  await modal({ title: t('Two-step verification is on'), body: recoveryCodesBody(codes), buttons: [{ label: t("I've saved them"), value: 'ok', primary: true }] });
  return true;
}

export function twoFactorCard(me, rerender) {
  const enable = async () => { if (await turnOnTwoStep()) rerender(); };

  const withPassword = (title, okLabel, danger, path) => withPasswordDialog({ title, okLabel, danger, submit: (password) => post(path, { password }) });

  const head = h('div', { class: 'sec-head' }, h('h2', {}, t('Two-step verification')),
    me.twoFactor && h('span', { class: 'status-pill on' }, icon('check'), t('On')));
  return h('div', { class: 'card sec-card' }, head,
    me.twoFactor
      ? [h('p', { class: 'sec-lead' }, t('Sign-in asks for a code from your authenticator app after your password.')),
          h('div', { class: 'sec-list' },
            secRow('lock', t('Authenticator app'), t('6-digit codes that change every 30 seconds'),
              h('button', { class: 'btn ghost danger', type: 'button', onclick: async () => {
                if (await withPassword(t('Turn off two-step verification'), t('Turn off'), true, '/api/me/2fa/disable')) { toast(t('Two-step verification is off')); rerender(); }
              } }, t('Turn off'))),
            secRow('list', t('Recovery codes'), t('For when you don’t have your phone. Each code works once.'),
              h('button', { class: 'btn', type: 'button', onclick: async () => {
                const r = await withPassword(t('New recovery codes'), t('Create new codes'), false, '/api/me/2fa/recovery-codes');
                if (r?.recoveryCodes) await modal({ title: t('New recovery codes'), body: recoveryCodesBody(r.recoveryCodes), buttons: [{ label: t('Done'), value: 'ok', primary: true }] });
              } }, t('Make new codes'))))]
      : [h('p', { class: 'sec-lead' }, t('Ask for a code from your phone as well as your password when someone signs in.')),
          h('div', { class: 'sec-foot' }, h('button', { class: 'btn primary', type: 'button', onclick: enable }, icon('lock'), t('Turn on two-step verification')))],
  );
}

// ---------------------------------------------------------------- About Cloudy

const LINKS = {
  help: 'https://fahed-alhammadi.github.io/Cloudy/support.html',
  feedback: 'https://github.com/Fahed-Alhammadi/Cloudy/issues',
  website: 'https://fahed-alhammadi.github.io/Cloudy/',
  source: 'https://github.com/Fahed-Alhammadi/Cloudy',
  whatsNew: 'https://github.com/Fahed-Alhammadi/Cloudy/blob/main/CHANGELOG.md',
  privacy: 'https://fahed-alhammadi.github.io/Cloudy/privacy-policy.html',
};

/** Settings → About: the brand panel, then Support, Project and Legal, then the copyright line. */
async function renderAbout(main) {
  const { version = '' } = await get('/status').catch(() => ({}));
  const cloud = () => {
    const el = h('span', { class: 'motif', 'aria-hidden': 'true' });
    el.innerHTML = '<svg viewBox="0 0 113.779 75.75" fill="#fff"><path d="M25.535 75.704a24 24 0 0 1 -3 -48a35 35 0 0 1 67 -5a27 27 0 0 1 4 53Z"/></svg>';
    return el;
  };
  // ↗ opens a page in a new tab, › a page of this app.
  const row = (ic, title, { href, detail, inside }) => h('a', inside ? { class: 'about-row', href } : { class: 'about-row', href, target: '_blank', rel: 'noopener' },
    icon(ic), h('span', { class: 'grow' }, title), detail && h('span', { class: 'detail' }, detail),
    icon(inside ? 'right' : 'external', 'end'));
  const section = (title, ...rows) => h('section', { class: 'about-group' }, h('h2', {}, title), h('div', { class: 'about-card' }, rows));
  const label = t('Version {version}', { version });
  const pill = h('button', { type: 'button', class: 'about-version', 'aria-label': t('{version}, copy', { version: label }) }, label);
  let timer = 0;
  pill.addEventListener('click', () => {
    copyText(version);
    pill.textContent = t('Copied');
    clearTimeout(timer);
    timer = setTimeout(() => { pill.textContent = label; }, 1500);
  });
  main.replaceChildren(h('section', { class: 'settings-view personal' },
    h('div', { class: 'page-head' }, h('h1', { class: 'view-title' }, icon('settings'), t('Settings'))),
    tabs('/settings', SETTINGS_TABS, 'about', t('Settings')),
    h('div', { class: 'about' },
      h('section', { class: 'about-panel', 'aria-label': t('About Cloudy') }, cloud(), cloud(),
        h('img', { class: 'about-tile', src: '/icon-192.png', alt: '', width: 56, height: 56 }),
        h('h2', {}, 'Cloudy'),
        version && pill,
        h('p', {}, t('Developed by Fahed Alhammadi'))),
      section(t('Support'), row('lifeBuoy', t('Help and documentation'), { href: LINKS.help }),
        row('message', t('Send feedback'), { href: LINKS.feedback })),
      section(t('Project'), row('globe', t('Official website'), { href: LINKS.website }),
        row('code', t('Source code'), { href: LINKS.source }),
        row('newspaper', t('What’s new'), { href: LINKS.whatsNew })),
      section(t('Legal'), row('shield', t('Privacy policy'), { href: LINKS.privacy }),
        row('fileText', t('Software license'), { href: '/settings/license', detail: 'MIT', inside: true }),
        row('library', t('Third-party licenses'), { href: '/settings/third-party', inside: true })),
      h('p', { class: 'about-foot' }, `© ${new Date().getFullYear()} Fahed Alhammadi`))));
}

/** About → Software license / Third-party licenses: the texts this server ships (public/legal). */
async function renderLegal(main, which) {
  const res = await fetch(which === 'license' ? '/legal/LICENSE.txt' : '/legal/third-party.txt');
  if (!res.ok) throw new Error(t('Could not load this page.'));
  const text = await res.text();
  main.replaceChildren(h('section', { class: 'settings-view personal' },
    h('div', { class: 'about legal' },
      h('a', { class: 'about-back', href: '/settings/about' }, icon('left'), t('About')),
      h('h1', { class: 'view-title' }, which === 'license' ? t('Software license') : t('Third-party licenses')),
      which === 'license' && h('p', { class: 'muted' }, t('Cloudy is open source under the MIT License.')),
      h('pre', { class: 'about-text', tabindex: '0' }, text))));
}

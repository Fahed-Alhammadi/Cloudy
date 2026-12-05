// Personal settings and the admin console. Both are pages with tabs: /settings, /settings/security,
// /settings/devices; /admin, /admin/groups, /admin/email, /admin/limits.
import { get, post, put, patch, del, api } from './api.js';
import { h, icon, avatar, isolate, formatSize, fullDate, toast, showError, modal, confirmDialog, promptDialog, copyText } from './ui.js';
import { passkeysSupported, createPasskey, isPasskeyCancel } from './passkey.js';
import { t, locale } from './i18n.js';

/** When an invitation ends, always as a relative time ("in 7 days", "in 5 hours"): the translations are written for it. */
function until(iso) {
  const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });
  const seconds = (new Date(iso).getTime() - Date.now()) / 1000;
  return Math.abs(seconds) < 86400 ? rtf.format(Math.round(seconds / 3600), 'hour') : rtf.format(Math.round(seconds / 86400), 'day');
}

/** A page's tabs as links (each tab has its own address, so Back and bookmarks work). */
function tabs(base, list, current, label) {
  return h('nav', { class: 'tabs', 'aria-label': label },
    list.map(([key, text]) => h('a', { class: 'tab', href: key ? `${base}/${key}` : base, 'aria-current': key === current ? 'page' : null }, t(text))));
}

/** A storage bar: `used` of `quota` bytes (nothing when there is no quota). */
function meter(used, quota, cls = '') {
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

const SETTINGS_TABS = [['', 'Account'], ['security', 'Security'], ['devices', 'Devices']];

export async function renderSettings(main, ctx, tab = '') {
  if (!SETTINGS_TABS.some(([k]) => k === tab)) tab = '';
  const me = await get('/api/me');
  const rerender = () => renderSettings(main, ctx, tab).catch(showError);
  const sections = tab === 'security' ? await securitySections(me, rerender)
    : tab === 'devices' ? await devicesSections(rerender)
    : await accountSections(me, ctx, rerender);
  main.replaceChildren(h('section', { class: 'settings-view' },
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
      await ctx.refreshMe();
    }
  };
  const remove = async () => {
    if (!(await confirmDialog(t('Remove profile picture'), t('Your initials are shown instead.'), t('Remove'), true))) return;
    try {
      await del('/api/me/avatar');
      toast(t('Profile picture removed'));
      await ctx.refreshMe();
    } catch (e) { showError(e); }
  };
  return h('div', { class: 'card first' },
    h('div', { class: 'avatar-editor' }, avatar(me, 'xl'),
      h('div', { class: 'actions' },
        h('h2', {}, t('Profile picture')),
        h('p', {}, t('Shown next to your name in Cloudy, for example when you share something.')),
        h('div', { class: 'row' },
          h('button', { class: 'btn', type: 'button', onclick: () => input.click() }, icon('camera'), me.avatar ? t('Change picture') : t('Upload picture')),
          me.avatar && h('button', { class: 'btn ghost danger', type: 'button', onclick: remove }, t('Remove'))),
        input)));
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

  return [
    pictureSection(me, ctx),

    h('form', { class: 'card form-grid', onsubmit: busyForm(async () => {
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
      h('label', { class: 'field' }, h('span', {}, t('Display name')), name),
      h('label', { class: 'field' }, h('span', {}, t('Email')), email),
      h('label', { class: 'field' }, h('span', {}, t('Time zone')), timezone),
      emailPwBox,
      // Only when this server can send email.
      options.passwordReset && h('label', { class: 'check wide' }, notifyShares, t('Email me when something is shared with me')),
      h('p', { class: 'muted small wide' }, t('Your email is used for password reset links, security notices and share notifications.')),
      h('div', { class: 'wide row end' }, h('button', { class: 'btn primary', type: 'submit' }, t('Save profile')))),

    h('div', { class: 'card' }, h('h2', {}, t('Storage')),
      meter(me.used, me.quotaBytes),
      h('p', { class: 'muted' }, me.quotaBytes
        ? t('{used} of {quota} used, including trash and versions.', { used: formatSize(me.used), quota: formatSize(me.quotaBytes) })
        : t('{used} used (no quota), including trash and versions.', { used: formatSize(me.used) }))),

    deleteAccountCard(),
  ];
}

// ---------------------------------------------------------------- security: password, passkeys, two-factor

async function securitySections(me, rerender) {
  const passkeys = await get('/api/me/passkeys');
  const cur = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const pwError = h('p', { class: 'error wide', role: 'alert' });
  const pw1 = h('input', { type: 'password', autocomplete: 'new-password', minlength: 8, required: true });
  const pw2 = h('input', { type: 'password', autocomplete: 'new-password', minlength: 8, required: true });
  const showPw = h('input', { type: 'checkbox', onchange: (e) => { for (const i of [cur, pw1, pw2]) i.type = e.target.checked ? 'text' : 'password'; } });
  return [
    h('form', { class: 'card form-grid first', onsubmit: busyForm(async (e) => {
      pwError.textContent = '';
      if (pw1.value !== pw2.value) { pwError.textContent = t('The passwords do not match.'); pw2.focus(); return; }
      try {
        await post('/api/me/password', { current: cur.value, password: pw1.value });
        toast(t('Password changed'));
        e.target.reset();
      } catch (err) {
        pwError.textContent = t(err.message);
        cur.focus();
      }
    }) },
      h('h2', { class: 'wide' }, t('Password')),
      h('label', { class: 'field' }, h('span', {}, t('Current password')), cur),
      h('label', { class: 'field' }, h('span', {}, t('New password (8+ characters)')), pw1),
      h('label', { class: 'field' }, h('span', {}, t('Repeat new password')), pw2),
      h('label', { class: 'check wide' }, showPw, t('Show passwords')),
      pwError,
      h('div', { class: 'wide row end' }, h('button', { class: 'btn primary', type: 'submit' }, t('Change password')))),

    passkeysCard(passkeys, rerender),
    twoFactorCard(me, rerender),
  ];
}

// ---------------------------------------------------------------- devices: the apps signed in to this account

async function devicesSections(rerender) {
  const devices = await get('/api/me/app-passwords');
  return [
    h('div', { class: 'card first' }, h('h2', {}, t('Signed-in devices')),
      h('p', {}, t('The Android, iPhone and desktop apps signed in to your account. Signing a device out here ends its access at once.')),
      devices.length ? h('ul', { class: 'plain-list' }, devices.map((d) => h('li', {}, icon('laptop'),
        h('span', { class: 'grow' }, d.name, h('small', { class: 'muted' }, ' · ' + t('signed in {date}', { date: fullDate(d.createdAt) }) + (d.lastUsedAt ? ' · ' + t('last used {date}', { date: fullDate(d.lastUsedAt) }) : ''))),
        h('button', { class: 'btn ghost danger', onclick: async () => {
          if (await confirmDialog(t('Sign out device'), t('"{name}" will be signed out.', { name: d.name }), t('Sign out'), true)) await del(`/api/me/app-passwords/${d.id}`).then(rerender, showError);
        } }, t('Sign out'))))) : h('p', { class: 'muted' }, t('No devices are signed in.'))),
  ];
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
  return h('div', { class: 'card danger-zone' }, h('h2', {}, t('Delete account')),
    h('p', {}, t('Deletes your account and all your data on this server for good.')),
    h('button', { class: 'btn danger', onclick: open }, icon('trash'), t('Delete account')));
}

// ---------------------------------------------------------------- passkeys

function passkeysCard(passkeys, rerender) {
  const add = async () => {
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
    if (added) { toast(t('Passkey added')); rerender(); }
  };

  return h('div', { class: 'card' }, h('h2', {}, t('Passkeys')),
    h('p', {}, t('Sign in without a password using your fingerprint, face, screen lock or a security key. A passkey replaces both your password and the two-factor code.')),
    passkeys.length ? h('ul', { class: 'plain-list' }, passkeys.map((p) => h('li', {}, icon('key'),
      h('span', { class: 'grow' }, p.name, h('small', { class: 'muted' }, ' · ' + t('added {date}', { date: fullDate(p.createdAt) }) + (p.lastUsedAt ? ' · ' + t('last used {date}', { date: fullDate(p.lastUsedAt) }) : ''))),
      h('button', { class: 'icon-btn', 'aria-label': t('Rename {name}', { name: p.name }), onclick: async () => {
        const name = await promptDialog(t('Rename passkey'), t('Name'), p.name, t('Rename'));
        if (name) await patch(`/api/me/passkeys/${p.id}`, { name }).then(rerender, showError);
      } }, icon('edit')),
      h('button', { class: 'btn ghost danger', onclick: async () => {
        if (await confirmDialog(t('Remove passkey'), t('You will no longer be able to sign in with "{name}". Also delete it from the device or password manager.', { name: p.name }), t('Remove'), true)) await del(`/api/me/passkeys/${p.id}`).then(rerender, showError);
      } }, t('Remove'))))) : h('p', { class: 'muted' }, t('No passkeys yet.')),
    /^\d+(\.\d+){3}$/.test(location.hostname) || location.hostname.includes(':')
      ? h('p', { class: 'muted small' }, t('Passkeys need the server’s name (for example cloud.example.com), not an IP address.'))
      : passkeysSupported()
      ? h('button', { class: 'btn', onclick: add }, icon('plus'), t('Add a passkey'))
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

function twoFactorCard(me, rerender) {
  const enable = async () => {
    // Step 1: the password (the server checks it before handing out a new secret).
    const setup = await withPasswordDialog({
      title: t('Turn on two-factor authentication'), okLabel: t('Continue'),
      submit: (password) => post('/api/me/2fa/setup', { password }),
    });
    if (!setup?.secret) return;
    const codeError = h('p', { class: 'error', role: 'alert' });
    const code = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', required: true, placeholder: '123 456', 'aria-label': t('Code from the app') });
    let codes = null;
    await modal({
      title: t('Turn on two-factor authentication'),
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
    if (codes) {
      await modal({ title: t('Two-factor authentication is on'), body: recoveryCodesBody(codes), buttons: [{ label: t("I've saved them"), value: 'ok', primary: true }] });
      rerender();
    }
  };

  const withPassword = (title, okLabel, danger, path) => withPasswordDialog({ title, okLabel, danger, submit: (password) => post(path, { password }) });

  return h('div', { class: 'card' }, h('h2', {}, t('Two-factor authentication')),
    me.twoFactor
      ? h('div', {},
          h('p', {}, h('span', { class: 'pill' }, t('on')), ' ', t('Signing in requires a code from your authenticator app.')),
          h('div', { class: 'row' },
            h('button', { class: 'btn', onclick: async () => {
              const r = await withPassword(t('New recovery codes'), t('Create new codes'), false, '/api/me/2fa/recovery-codes');
              if (r?.recoveryCodes) await modal({ title: t('New recovery codes'), body: recoveryCodesBody(r.recoveryCodes), buttons: [{ label: t('Done'), value: 'ok', primary: true }] });
            } }, icon('key'), t('New recovery codes')),
            h('button', { class: 'btn danger', onclick: async () => {
              if (await withPassword(t('Turn off two-factor authentication'), t('Turn off'), true, '/api/me/2fa/disable')) { toast(t('Two-factor authentication is off')); rerender(); }
            } }, t('Turn off'))))
      : h('div', {},
          h('p', {}, t('Protect your account with a code from your phone in addition to your password.')),
          h('button', { class: 'btn primary', onclick: enable }, icon('lock'), t('Turn on two-factor authentication'))),
  );
}

// ---------------------------------------------------------------- admin

const GB = 1024 ** 3;

async function userDialog(user, groups, rerender) {
  const isNew = !user;
  const f = {
    id: h('input', { type: 'text', required: true, value: user?.id ?? '', disabled: !isNew, pattern: isNew ? '[A-Za-z0-9][A-Za-z0-9._@\\-]{0,63}' : null, maxlength: 64 }),
    displayName: h('input', { type: 'text', value: user?.displayName ?? '' }),
    email: h('input', { type: 'email', value: user?.email ?? '' }),
    password: h('input', { type: 'password', autocomplete: 'new-password', minlength: 8, required: isNew, placeholder: isNew ? '' : t('Leave empty to keep') }),
    quota: h('input', { type: 'number', min: 0, step: 0.5, value: user?.quotaBytes ? +(user.quotaBytes / GB).toFixed(2) : '', placeholder: t('Unlimited'), title: t('Empty or 0 = unlimited') }),
    isAdmin: h('input', { type: 'checkbox', checked: !!user?.isAdmin }),
    disabled: h('input', { type: 'checkbox', checked: !!user?.disabled }),
    resetTwoFactor: h('input', { type: 'checkbox' }),
    removePasskeys: h('input', { type: 'checkbox' }),
    removeAvatar: h('input', { type: 'checkbox' }),
    groups: h('select', { multiple: true, size: Math.min(6, Math.max(2, groups.length)) }, groups.map((g) => h('option', { value: g.id, selected: user?.groups.includes(g.id) }, g.id))),
  };
  await modal({
    title: isNew ? t('New user') : t('Edit {name}', { name: user.id }), wide: true,
    body: h('div', { class: 'form-grid' },
      h('label', { class: 'field' }, h('span', {}, t('Username')), f.id),
      h('label', { class: 'field' }, h('span', {}, t('Password')), f.password),
      h('label', { class: 'field' }, h('span', {}, t('Display name')), f.displayName),
      h('label', { class: 'field' }, h('span', {}, t('Email')), f.email),
      h('label', { class: 'field' }, h('span', {}, t('Quota (GB)')), f.quota),
      h('label', { class: 'field' }, h('span', {}, t('Groups')), groups.length ? f.groups : h('span', { class: 'muted' }, t('No groups yet'))),
      h('label', { class: 'check' }, f.isAdmin, t('Administrator')),
      user?.twoFactor && h('label', { class: 'check' }, f.resetTwoFactor, t('Reset two-factor authentication (lost phone)')),
      user?.passkeys > 0 && h('label', { class: 'check' }, f.removePasskeys, t('Remove all passkeys ({n})', { n: user.passkeys })),
      user?.avatar && h('label', { class: 'check' }, f.removeAvatar, t('Remove profile picture')),
      !isNew && h('label', { class: 'check' }, f.disabled, t('Disabled')),
    ),
    buttons: [{ label: t('Cancel'), value: null }, { label: isNew ? t('Create') : t('Save'), value: 'save', primary: true }],
    onSubmit: async () => {
      const data = {
        displayName: f.displayName.value, email: f.email.value,
        quotaBytes: f.quota.value ? Math.round(Number(f.quota.value) * GB) : null,
        groups: [...f.groups.selectedOptions].map((o) => o.value),
      };
      // Whether someone is an administrator is only sent when it is being changed: the server asks for the acting
      // administrator's password whenever a request makes an administrator.
      const madeAdmin = f.isAdmin.checked && !user?.isAdmin;
      const send = (adminPassword) => (isNew
        ? post('/api/admin/users', { ...data, isAdmin: f.isAdmin.checked, id: f.id.value.trim(), password: f.password.value, adminPassword })
        : patch(`/api/admin/users/${encodeURIComponent(user.id)}`, {
            ...data, isAdmin: f.isAdmin.checked !== !!user.isAdmin ? f.isAdmin.checked : undefined, disabled: f.disabled.checked,
            password: f.password.value || undefined, resetTwoFactor: f.resetTwoFactor.checked || undefined,
            removePasskeys: f.removePasskeys.checked || undefined, removeAvatar: f.removeAvatar.checked || undefined, adminPassword,
          }));
      // What lets someone into an account, or gives it full rights, is confirmed with the administrator's own password
      // (an unattended, signed-in browser is not enough): a new administrator, a new password or email address for
      // someone, switching off their two-factor authentication. Everything else is saved straight away.
      const newEmail = !isNew && f.email.value.trim() !== (user.email ?? ''); // a password reset link goes to it
      const sensitive = isNew ? madeAdmin : madeAdmin || !!f.password.value || f.resetTwoFactor.checked || newEmail;
      try {
        if (sensitive) {
          let failure = null;
          const confirmed = await withPasswordDialog({
            title: t('Enter your password to confirm'), okLabel: isNew ? t('Create') : t('Save'), label: t('Your own password'),
            intro: h('p', {}, isNew ? t('Creating an administrator needs your own password.')
              : t('Setting someone’s password or email address, resetting their two-factor authentication or making them an administrator needs your own password.')),
            submit: async (adminPassword) => {
              // A wrong password is this dialog's to show, next to its field. Anything else (a username that is
              // taken, an address that is no email) belongs to the form underneath: close and show it there.
              try { await send(adminPassword); } catch (e) { if (e.status === 403) throw e; failure = e; }
            },
          });
          if (failure) throw failure;
          if (!confirmed) return false; // cancelled: the form stays as it is
        } else await send();
        toast(isNew ? t('User created') : f.password.value ? t('User saved, password changed') : t('User saved'));
        rerender();
        return true;
      } catch (e) {
        showError(e);
        return false;
      }
    },
  });
}

const ADMIN_TABS = [['', 'Users'], ['groups', 'Groups'], ['email', 'Email'], ['limits', 'Limits']];

export async function renderAdmin(main, ctx, tab = '') {
  // Only administrators reach these pages from the menu; anyone else who types the address gets this, not a failed
  // request (the server answers every /api/admin request from them with 403 anyway).
  if (ctx.me?.isAdmin !== true) {
    main.replaceChildren(h('div', { class: 'empty forbidden', role: 'alert' }, icon('shield'),
      h('h1', { class: 'view-title' }, t('Administrators only')),
      h('p', {}, t('Ask an administrator of this server if you need something changed.')),
      h('a', { class: 'btn primary', href: '/' }, icon('folder'), t('Go to Files'))));
    return;
  }
  if (!ADMIN_TABS.some(([k]) => k === tab)) tab = '';
  const rerender = () => renderAdmin(main, ctx, tab).catch(showError);
  const body = tab === 'groups' ? await groupsTab(rerender)
    : tab === 'email' ? mailCard(await get('/api/admin/mail'), ctx, rerender)
    : tab === 'limits' ? limitsCard(await get('/api/admin/limits'), ctx, rerender)
    : await usersTab(ctx, rerender);
  main.replaceChildren(h('section', { class: 'settings-view admin-view' },
    h('div', { class: 'page-head' }, h('h1', { class: 'view-title' }, icon('shield'), t('Administration'))),
    tabs('/admin', ADMIN_TABS, tab, t('Administration')),
    body));
}

async function usersTab(ctx, rerender) {
  const [users, groups, invitations, options] = await Promise.all([
    get('/api/admin/users'), get('/api/admin/groups'), get('/api/admin/invitations').catch(() => []), get('/api/auth/options').catch(() => ({}))]);
  const mailOn = !!options.passwordReset;
  // One dialog: what goes, and the administrator's own password to confirm it (a wrong one is shown next to the field).
  const deleteUser = (u) => async () => {
    const deleted = await withPasswordDialog({
      title: t('Delete user'), okLabel: t('Delete'), danger: true, label: t('Your own password'),
      intro: h('p', {}, t('Delete {name} and ALL their files? This cannot be undone.', { name: u.id })),
      submit: (adminPassword) => post(`/api/admin/users/${encodeURIComponent(u.id)}/delete`, { adminPassword }),
    });
    if (deleted) { toast(t('User deleted')); rerender(); }
  };
  const roles = (u) => [
    u.isAdmin && h('span', { class: 'pill night' }, t('Administrator')),
    u.twoFactor && h('span', { class: 'pill quiet' }, '2FA'),
    u.passkeys > 0 && h('span', { class: 'pill quiet' }, t('passkey')),
    u.disabled && h('span', { class: 'pill warn' }, t('disabled')),
  ].filter(Boolean);
  return h('div', { class: 'card first' },
    h('div', { class: 'section-head' },
      h('h2', {}, t('Users')), h('span', { class: 'count' }, String(users.length)), h('div', { class: 'grow' }),
      h('button', { class: 'btn', onclick: () => userDialog(null, groups, rerender) }, icon('plus'), t('New user')),
      h('button', { class: 'btn primary', onclick: () => inviteDialog(groups, mailOn, rerender) }, icon('userPlus'), t('Invite someone'))),
    invitations.length ? [
      h('h3', { class: 'invites-title' }, t('Invited, not joined yet'), h('span', { class: 'pill quiet' }, String(invitations.length))),
      h('ul', { class: 'invites' }, invitations.map((inv) => invitationRow(inv, mailOn, rerender))),
    ] : null,
    h('div', { class: 'table-wrap' }, h('table', { class: 'data-table' },
      // Phones: Email and Groups are left out (both are in the Edit dialog); Edit and Delete stay at the end.
      h('thead', {}, h('tr', {}, [[t('User')], [t('Email'), 'col-email'], [t('Groups'), 'col-groups'], [t('Storage')], [t('Role'), 'col-role'],
        [h('span', { class: 'sr-only' }, t('Actions')), 'col-actions']].map(([th, cls]) => h('th', { class: cls ?? null }, th)))),
      h('tbody', {}, users.map((u) => h('tr', { class: u.disabled ? 'dim' : '' },
        h('td', {}, h('div', { class: 'person' }, avatar(u, 'sm'),
          h('div', { class: 'who' }, h('strong', { dir: 'auto' }, u.displayName), h('small', { dir: 'auto' }, u.id),
            // Phones: the Role column is left out (it lay under the sticky Edit/Delete buttons); the badges go here.
            roles(u).length ? h('span', { class: 'roles-inline' }, roles(u)) : null))),
        h('td', { class: 'col-email' }, u.email),
        h('td', { class: 'col-groups' }, u.groups.join(', ')),
        h('td', { class: 'nowrap' }, `${formatSize(u.used)}${u.quotaBytes ? ` / ${formatSize(u.quotaBytes)}` : ''}`, meter(u.used, u.quotaBytes, 'small')),
        h('td', { class: 'col-role' }, roles(u)),
        h('td', { class: 'col-actions' },
          h('button', { class: 'icon-btn', 'aria-label': t('Edit {name}', { name: u.id }), title: t('Edit {name}', { name: u.id }), onclick: () => userDialog(u, groups, rerender) }, icon('edit')),
          u.id !== ctx.me.id && h('button', { class: 'icon-btn', 'aria-label': t('Delete {name}', { name: u.id }), title: t('Delete {name}', { name: u.id }), onclick: deleteUser(u) }, icon('trash'))),
      ))))));
}

async function groupsTab(rerender) {
  const groups = await get('/api/admin/groups');
  return h('div', { class: 'card first' },
    h('div', { class: 'section-head' }, h('h2', {}, t('Groups')), h('div', { class: 'grow' }),
      h('button', { class: 'btn primary', onclick: async () => {
        const id = await promptDialog(t('New group'), t('Group name (letters, digits and . _ -)'), '', t('Create'));
        if (id) await post('/api/admin/groups', { id }).then(() => { toast(t('Group created')); rerender(); }, showError);
      } }, icon('plus'), t('New group'))),
    h('p', { class: 'lead' }, t('Sharing a folder with a group shares it with everyone in the group. Add people to groups when you edit them.')),
    groups.length ? h('ul', { class: 'plain-list' }, groups.map((g) => h('li', {}, icon('users'),
      h('span', { class: 'grow' }, h('strong', { dir: 'auto' }, g.id), h('small', { class: 'muted' }, ' · ' + t('{n} member(s)', { n: g.members }))),
      h('button', { class: 'icon-btn', 'aria-label': t('Delete group {name}', { name: g.id }), title: t('Delete group {name}', { name: g.id }), onclick: async () => {
        if (await confirmDialog(t('Delete group'), t('Delete group "{name}"? Shares with this group are removed.', { name: g.id }), t('Delete'), true)) await del(`/api/admin/groups/${encodeURIComponent(g.id)}`).then(rerender, showError);
      } }, icon('trash'))))) : h('p', { class: 'muted' }, t('No groups yet.')));
}

// ---------------------------------------------------------------- invitations
// The administrator invites someone by email (or copies a link); the person chooses their own username and password
// on /invite. Invitations never make administrators: that stays a choice made in Edit user afterwards.

function invitationRow(inv, mailOn, rerender) {
  const renew = (send) => async (e) => {
    const btn = e.currentTarget;
    // A new link without an email makes the emailed one stop working: said before it happens.
    if (!send && inv.emailedAt && inv.email && !(await confirmDialog(t('New link'),
      t('The link already emailed to {email} stops working.', { email: isolate(inv.email) }), t('New link')))) return;
    btn.disabled = true;
    try {
      const r = await post(`/api/admin/invitations/${inv.id}/resend`, { send });
      rerender();
      await showInvitation(r, inv.email);
    } catch (err) { showError(err); btn.disabled = false; }
  };
  const facts = [
    inv.displayName && inv.email ? inv.email : null,
    inv.invitedByName ? t('Invited by {name}', { name: isolate(inv.invitedByName) }) : null,
    t('Expires {when}', { when: until(inv.expiresAt) }),
    inv.emailedAt ? t('Email sent') : null,
  ].filter(Boolean);
  return h('li', {},
    h('span', { class: 'invite-icon' }, icon('mail')),
    h('div', { class: 'who' }, h('strong', { dir: 'auto' }, inv.displayName || inv.email || t('Invitation link')), h('small', { dir: 'auto' }, facts.join(' · '))),
    // Screen readers hear whose invitation the buttons belong to.
    h('div', { class: 'acts', role: 'group', 'aria-label': inv.displayName || inv.email || t('Invitation link') },
      mailOn && inv.email && h('button', { class: 'btn ghost', type: 'button', onclick: renew(true) }, icon('send'), t('Send again')),
      h('button', { class: 'btn ghost', type: 'button', onclick: renew(false) }, icon('link'), t('New link')),
      h('button', { class: 'btn ghost danger', type: 'button', onclick: async () => {
        if (!(await confirmDialog(t('Withdraw invitation'), t('The link in this invitation stops working.'), t('Withdraw'), true))) return;
        await del(`/api/admin/invitations/${inv.id}`).then(() => { toast(t('Invitation withdrawn')); rerender(); }, showError);
      } }, t('Withdraw'))));
}

async function inviteDialog(groups, mailOn, rerender) {
  const email = h('input', { type: 'email', autocomplete: 'off', placeholder: 'name@example.com', dir: 'ltr' });
  const name = h('input', { type: 'text', maxlength: 100, autocomplete: 'off', dir: 'auto' });
  const quota = h('input', { type: 'number', min: 0, step: 0.5, placeholder: t('Unlimited'), title: t('Empty or 0 = unlimited') });
  const groupSel = h('select', { multiple: true, size: Math.min(5, Math.max(2, groups.length)) }, groups.map((g) => h('option', { value: g.id }, g.id)));
  const error = h('p', { class: 'error wide', role: 'alert' });
  let result = null;
  const willSend = () => mailOn && !!email.value.trim();
  const dialog = modal({
    title: t('Invite someone'),
    body: h('div', { class: 'form-grid' },
      h('p', { class: 'lead wide' }, mailOn
        ? t('They get an email with a link to choose their own username and password. The link works once, for 7 days.')
        : t('Email is not set up on this server, so you get a link to send yourself. It works once, for 7 days.')),
      h('label', { class: 'field wide' }, h('span', {}, mailOn ? t('Email address') : t('Email address (optional)')), email),
      h('label', { class: 'field wide' }, h('span', {}, t('Name (optional)')), name),
      h('details', { class: 'more-options wide' }, h('summary', {}, icon('right'), t('Storage and groups')),
        h('div', { class: 'form-grid' },
          h('label', { class: 'field' }, h('span', {}, t('Quota (GB)')), quota),
          h('label', { class: 'field' }, h('span', {}, t('Groups')), groups.length ? groupSel : h('span', { class: 'muted' }, t('No groups yet'))))),
      error),
    buttons: [{ label: t('Cancel'), value: null }, { label: mailOn ? t('Send invitation') : t('Create link'), value: 'ok', primary: true }],
    onSubmit: async () => {
      error.textContent = '';
      try {
        result = await post('/api/admin/invitations', {
          email: email.value.trim() || undefined,
          displayName: name.value.trim() || undefined,
          quotaBytes: quota.value ? Math.round(Number(quota.value) * GB) : null,
          groups: [...groupSel.selectedOptions].map((o) => o.value),
          send: willSend(),
        });
        return true;
      } catch (e) {
        error.textContent = t(e.message);
        return false;
      }
    },
  });
  // The main button says what will happen: an email goes out only when there is an address to send it to.
  const submit = email.closest('dialog')?.querySelector('footer button[type=submit]');
  if (submit && mailOn) email.addEventListener('input', () => { submit.textContent = willSend() ? t('Send invitation') : t('Create link'); });
  if (submit && mailOn) submit.textContent = t('Create link');
  email.focus();
  await dialog;
  if (!result) return;
  rerender();
  await showInvitation(result, email.value.trim());
}

/** After inviting: whether the email went out, and the link to copy (it is shown this once). */
async function showInvitation(r, address) {
  const link = h('input', { type: 'text', readonly: true, value: r.url, dir: 'ltr', 'aria-label': t('Invitation link'), onclick: (e) => e.target.select() });
  await modal({
    title: r.emailed ? t('Invitation sent') : t('Invitation link'),
    body: h('div', {},
      r.emailed && h('span', { class: 'success-mark' }, icon('check')),
      h('p', {}, r.emailed
        ? t('An email with the link went to {email}. You can also copy the link and send it another way.', { email: isolate(address) })
        : t('Send this link to the person you invite. It works once and expires {when}.', { when: until(r.expiresAt) })),
      r.emailError && h('p', { class: 'error' }, t('The email could not be sent.'), ' ', h('span', { class: 'muted small' }, r.emailError)),
      h('div', { class: 'link-box' }, link, h('button', { type: 'button', class: 'btn', onclick: () => copyText(r.url) }, icon('copy'), t('Copy'))),
      h('p', { class: 'muted small' }, t('Anyone with this link can create an account until it is used or it expires.'))),
    buttons: [{ label: t('Done'), value: 'ok', primary: true }],
    focusPrimary: true,
  });
}

// ---------------------------------------------------------------- limits (trash, versions, sign-in, devices, free space)

// [key, smallest, largest, label, explanation]. A limit the server does not send (an older server, while the web app
// is already the new one) gets no field and is left out of what is saved.
const LIMIT_FIELDS = [
  ['trashDays', 0, 3650, 'Days in the trash'],
  ['maxVersions', 0, 1000, 'Versions kept per file'],
  ['sessionDays', 1, 365, 'Days a browser sign-in lasts'],
  ['deviceDays', 0, 3650, 'Days until an unused device is signed out', 'Phones and computers that have not been used for this many days are signed out. 0 = never.'],
  ['diskReserveMb', 0, 1000000, 'Free space to keep (MB)', 'Free space to keep on the server’s storage. Uploads that would use it are refused.'],
];

function limitsCard(limits, ctx, rerender) {
  const shown = LIMIT_FIELDS.filter(([key]) => Number.isFinite(limits[key]));
  const f = Object.fromEntries(shown.map(([key, min, max]) => [key, h('input', { type: 'number', name: key, min, max, step: 1, required: true, inputmode: 'numeric', value: limits[key] })]));
  return h('form', { class: 'card form-grid first', onsubmit: async (e) => {
    e.preventDefault();
    const next = Object.fromEntries(shown.map(([key]) => [key, Number(f[key].value)]));
    // Lower limits delete data for good: older trash within the hour, extra versions when a file is next saved.
    const losesData = next.trashDays < limits.trashDays || next.maxVersions < limits.maxVersions;
    // Fewer days for unused devices (0 = never is the most there is): phones and computers get signed out.
    const signsOut = f.deviceDays && next.deviceDays > 0 && (limits.deviceDays === 0 || next.deviceDays < limits.deviceDays);
    if (losesData || signsOut) {
      const what = [
        losesData && t('Items that have been in the trash longer than the new number of days are deleted within the hour, and versions beyond the new number are deleted when each file is next saved. This cannot be undone.'),
        signsOut && t('Phones and computers that have not been used for longer than the new number of days are signed out; their owners have to sign in again.'),
      ].filter(Boolean).join(' ');
      if (!(await confirmDialog(t('Lower the limits?'), what, t('Save'), losesData))) return;
    }
    try {
      const saved = await put('/api/admin/limits', next);
      if (ctx.me) ctx.me.trashDays = saved.trashDays;
      toast(t('Limits saved'));
      rerender();
    } catch (err) { showError(err); }
  } },
    h('h2', { class: 'wide' }, t('Limits')),
    h('p', { class: 'muted wide' }, t('Apply to everyone right away. A new sign-in length applies from the next sign-in.')),
    shown.map(([key, , , label, help]) => h('label', { class: 'field' }, h('span', {}, t(label)), f[key], help && h('small', {}, t(help)))),
    h('div', { class: 'wide row end' }, h('button', { class: 'btn primary', type: 'submit' }, t('Save'))),
  );
}

// ---------------------------------------------------------------- email (SMTP)

function mailCard(mail, ctx, rerender) {
  const f = {
    host: h('input', { type: 'text', value: mail?.host ?? '', placeholder: 'smtp.example.com' }),
    port: h('input', { type: 'number', min: 1, max: 65535, value: mail?.port ?? 587 }),
    security: h('select', {}, [['starttls', 'STARTTLS (port 587)'], ['tls', 'SSL/TLS (port 465)'], ['none', t('None (local relay only)')]]
      .map(([v, l]) => h('option', { value: v, selected: (mail?.security ?? 'starttls') === v }, l))),
    user: h('input', { type: 'text', value: mail?.user ?? '', autocomplete: 'off' }),
    password: h('input', { type: 'password', autocomplete: 'new-password', placeholder: mail?.hasPassword ? t('Unchanged') : '' }),
    fromName: h('input', { type: 'text', value: mail?.fromName ?? 'Cloudy' }),
    fromEmail: h('input', { type: 'email', value: mail?.fromEmail ?? '', placeholder: 'cloudy@example.com' }),
  };
  f.security.addEventListener('change', () => { f.port.value = f.security.value === 'tls' ? 465 : f.security.value === 'none' ? 25 : 587; });
  const status = h('span', { class: 'muted' }, mail?.host ? t('Email is on.') : t('Email is off.'));
  const values = () => ({
    host: f.host.value.trim(), port: Number(f.port.value), security: f.security.value, user: f.user.value.trim(),
    password: f.password.value, fromName: f.fromName.value.trim(), fromEmail: f.fromEmail.value.trim(),
  });
  // Whether the form differs from what is stored ("Send test email" saves first, but only then).
  const changed = () => {
    const v = values();
    if (!mail) return !!v.host;
    return v.password !== '' || ['host', 'port', 'security', 'user', 'fromName', 'fromEmail'].some((k) => String(v[k]) !== String(mail[k] ?? ''));
  };
  // Saved with the administrator's own password: password reset links go out through this server, so whoever may
  // change it can read them. False: cancelled. Mistakes in the form itself come back as errors to show under it.
  const save = async () => {
    let failure = null;
    const confirmed = await withPasswordDialog({
      title: t('Enter your password to confirm'), okLabel: t('Save'), label: t('Your own password'),
      intro: h('p', {}, t('Changing the email settings needs your own password.')),
      submit: async (adminPassword) => {
        try { await put('/api/admin/mail', { ...values(), adminPassword }); } catch (e) { if (e.status === 403) throw e; failure = e; }
      },
    });
    if (failure) throw failure;
    return confirmed;
  };
  return h('form', { class: 'card form-grid first', onsubmit: async (e) => {
    e.preventDefault();
    try {
      if (!(await save())) return;
      toast(f.host.value.trim() ? t('Email settings saved') : t('Email turned off')); rerender();
    } catch (err) { showError(err); }
  } },
    h('h2', { class: 'wide' }, t('Email (SMTP)')),
    h('p', { class: 'muted wide' }, t("Lets Cloudy send password reset links, share notifications and security notices to the email address in each user's profile. Leave the server empty to turn email off.")),
    h('label', { class: 'field' }, h('span', {}, t('SMTP server')), f.host),
    h('label', { class: 'field' }, h('span', {}, t('Port')), f.port),
    h('label', { class: 'field' }, h('span', {}, t('Encryption')), f.security),
    h('label', { class: 'field' }, h('span', {}, t('Username')), f.user),
    h('label', { class: 'field' }, h('span', {}, t('Password')), f.password),
    h('label', { class: 'field' }, h('span', {}, t('From name')), f.fromName),
    h('label', { class: 'field wide' }, h('span', {}, t('From email')), f.fromEmail),
    h('div', { class: 'wide row end' }, status,
      h('button', { class: 'btn', type: 'button', onclick: async () => {
        const to = await promptDialog(t('Send test email'), t('Send to'), ctx.me.email || '', t('Send'));
        if (!to) return;
        try {
          if (changed() && !(await save())) return;
          status.textContent = t('Sending…');
          const r = await post('/api/admin/mail/test', { to });
          status.textContent = t('Test email sent to {to}.', { to: r.to });
          toast(t('Test email sent'));
        } catch (err) { status.textContent = t(err.message); showError(err); }
      } }, t('Save and send test')),
      h('button', { class: 'btn primary', type: 'submit' }, t('Save'))),
  );
}

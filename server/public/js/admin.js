// Administration (/admin/<page>): its own sidebar (built by app.js from ADMIN_PAGES) and these pages. Only
// administrators get here from the app; the server answers every /api/admin request from anyone else with 403.
import { get, post, put, patch, del } from './api.js';
import { h, icon, avatar, isolate, formatSize, fullDate, toast, showError, modal, confirmDialog, promptDialog, copyText, showMenu, navigate, fileIcon, switchControl, shownName } from './ui.js';
import { t, locale } from './i18n.js';
import { until, meter, withPasswordDialog } from './settings.js';

/** [address part, label, icon]: the admin sidebar, in this order. */
export const ADMIN_PAGES = [
  ['', 'Overview', 'layout'], ['users', 'Users', 'user'], ['groups', 'Groups', 'users'], ['storage', 'Storage', 'hardDrive'],
  ['sharing', 'Sharing', 'link'], ['devices', 'Devices', 'devices'], ['security', 'Security', 'shield'], ['email', 'Email', 'mail'],
  ['jobs', 'Jobs', 'jobs'], ['backup', 'Backup', 'backup'], ['logs', 'Logs', 'logs'], ['updates', 'Updates', 'updates'],
  ['settings', 'Settings', 'settings'],
];
// Addresses from before the admin area had its own pages.
const OLD = { limits: 'settings' };

// ---------------------------------------------------------------- small pieces

const nf = () => new Intl.NumberFormat(locale());
const num = (n) => nf().format(n ?? 0);
const sameDay = (a, b) => a.toDateString() === b.toDateString();

/** "Today, 11:24", "Yesterday, 18:02", "Dec 5, 14:12", "Dec 5, 2025". */
function when(v) {
  if (!v) return '—';
  const d = new Date(v), now = new Date();
  const time = d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
  if (sameDay(d, now)) return t('Today, {time}', { time });
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return t('Yesterday, {time}', { time });
  return d.getFullYear() === now.getFullYear()
    ? `${d.toLocaleDateString(locale(), { month: 'short', day: 'numeric' })}, ${time}`
    : d.toLocaleDateString(locale(), { year: 'numeric', month: 'short', day: 'numeric' });
}
const day = (v) => (v ? new Date(v).toLocaleDateString(locale(), { year: new Date(v).getFullYear() === new Date().getFullYear() ? undefined : 'numeric', month: 'short', day: 'numeric' }) : '—');

/** "1 d 3 h", "42 min". */
function duration(ms) {
  const m = Math.floor(ms / 60000), hrs = Math.floor(m / 60), d = Math.floor(hrs / 24);
  if (d) return t('{d} d {h} h', { d, h: hrs % 24 });
  if (hrs) return t('{h} h {m} min', { h: hrs, m: m % 60 });
  return t('{m} min', { m: Math.max(1, m) });
}
const took = (ms) => (ms < 1000 ? t('{n} ms', { n: ms }) : ms < 60000 ? t('{n} s', { n: (ms / 1000).toFixed(1) }) : t('{m} min {s} s', { m: Math.floor(ms / 60000), s: Math.round((ms % 60000) / 1000) }));

/** A status with its icon and word (never colour alone). kind: ok | warn | bad | off | info */
function status(kind, text) {
  const ic = { ok: 'okCircle', warn: 'warning', bad: 'xCircle', off: 'minusCircle', info: 'info' }[kind];
  return h('span', { class: `state ${kind}` }, icon(ic), text);
}

function card(title, ...kids) {
  return h('section', { class: 'a-card' }, title && h('div', { class: 'a-head' }, typeof title === 'string' ? h('h2', {}, title) : title), kids);
}

function stat(ic, label, value, sub, cls = '') {
  return h('div', { class: `a-stat ${cls}` }, h('div', { class: 'a-stat-label' }, icon(ic), label), h('div', { class: 'a-stat-value' }, value), h('div', { class: 'a-stat-sub' }, sub));
}

/** A labelled choice. When `onchange(value)` fails, the error is shown and the choice goes back to what it was. */
function selectBox(label, options, value, onchange) {
  let before = value;
  const sel = h('select', { 'aria-label': label, onchange: async () => {
    const want = sel.value;
    try { await onchange(want); before = want; } catch (e) { if (sel.value === want) sel.value = String(before); showError(e); }
  } },
    options.map(([v, text]) => h('option', { value: v, selected: String(v) === String(value) }, text)));
  return h('label', { class: 'a-select' }, h('span', {}, label), sel, icon('chevronDown'));
}

function searchBox(placeholder, oninput) {
  const input = h('input', { type: 'search', placeholder, 'aria-label': placeholder, oninput: () => oninput(input.value.trim().toLowerCase()) });
  return h('label', { class: 'a-search' }, icon('search'), input);
}

/** A command with a Copy button. */
function command(text) {
  return h('div', { class: 'a-cmd' }, h('code', { dir: 'ltr' }, text),
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': t('Copy command'), title: t('Copy command'), onclick: () => copyText(text) }, icon('copy')));
}

function person(id, name, version, sub) {
  return h('div', { class: 'person' }, avatar({ id: id ?? '?', displayName: name || id || '?', avatar: version ?? null }, 'sm'),
    h('div', { class: 'who' }, h('strong', { dir: 'auto' }, name || id || '—'), sub && h('small', { dir: 'auto' }, sub)));
}

let titleSlot = null;
/** The page title (and the health chip on Overview) in the top bar. */
function setTitle(text, chip = null) {
  titleSlot = document.querySelector('.topbar-title');
  titleSlot?.replaceChildren(...[h('h1', {}, text), chip].filter(Boolean));
  document.title = `${text} – ${t('Cloudy Admin')}`;
}

/** Sidebar counts: users, and failed jobs. */
function setBadge(page, text, warn = false) {
  const a = document.querySelector(`.admin-nav a[data-view="admin/${page}"]`);
  if (!a) return;
  a.querySelector('.count')?.remove();
  if (text) a.append(h('span', { class: `count ${warn ? 'warn' : ''}` }, warn ? icon('warning') : null, String(text)));
}

// ---------------------------------------------------------------- entry

export async function renderAdmin(main, ctx, page = '') {
  if (ctx.me?.isAdmin !== true) {
    setTitle(t('Administration'));
    main.replaceChildren(h('div', { class: 'empty forbidden', role: 'alert' }, icon('shield'),
      h('h1', { class: 'view-title' }, t('Administrators only')),
      h('p', {}, t('Ask an administrator of this server if you need something changed.')),
      h('a', { class: 'btn primary', href: '/files' }, icon('folder'), t('Go to My files'))));
    return;
  }
  if (OLD[page]) {
    history.replaceState(history.state, '', `/admin/${OLD[page]}`);
    page = OLD[page];
  }
  const entry = ADMIN_PAGES.find(([k]) => k === page) ?? ADMIN_PAGES[0];
  setTitle(t(entry[1]));
  const at = location.pathname;
  // Not once the user has gone to another page: it would put this page's title over that one.
  const rerender = () => (location.pathname === at ? renderAdmin(main, ctx, entry[0]).catch(showError) : undefined);
  const view = {
    '': overviewPage, users: usersPage, groups: groupsPage, storage: storagePage, sharing: sharingPage, devices: devicesPage,
    security: securityPage, email: emailPage, jobs: jobsPage, backup: backupPage, logs: logsPage, updates: updatesPage, settings: settingsPage,
  }[entry[0]];
  const body = await view(ctx, rerender, main);
  main.replaceChildren(h('section', { class: `admin-view admin-${entry[0] || 'overview'}` }, body));
}

// ---------------------------------------------------------------- overview

async function overviewPage(ctx) {
  const at = location.pathname;
  const o = await get('/api/admin/overview');
  // The answer can come after the user has opened another page: that page keeps its title.
  if (location.pathname === at) setTitle(t('Overview'), h('span', { class: `health ${o.health}`, title: o.problems.join('\n') || null },
    icon(o.health === 'healthy' ? 'okCircle' : 'warning'), o.health === 'healthy' ? t('Healthy') : t('Needs attention')));
  setBadge('users', o.users.total);
  setBadge('jobs', o.services.jobs.failed.length || '', true);
  const d = o.storage.disk;
  const s = o.services;
  const service = (ic, name, sub, state) => h('li', {}, h('span', { class: 'a-tile' }, icon(ic)), h('div', { class: 'grow' }, h('strong', {}, name), h('small', {}, sub)), state);
  const mailState = !s.email.configured ? status('off', t('Not set up'))
    : !s.email.last ? status('ok', t('Set up'))
      : s.email.last.ok ? status('ok', t('Working')) : status('warn', t('Last email failed'));
  return [
    o.problems.length ? h('div', { class: 'notice warn', role: 'status' }, icon('warning'), h('div', {}, o.problems.map((p) => h('div', {}, t(p))))) : null,
    h('div', { class: 'a-stats' },
      stat('hardDrive', t('Total storage'), formatSize(o.storage.used),
        d ? t('Used by Cloudy · {free} free on {dir}', { free: formatSize(d.free), dir: o.storage.dataDir }) : t('Used by Cloudy')),
      stat('user', t('Users'), num(o.users.total),
        [t('{n} active this week', { n: o.users.active }), o.users.disabled && t('{n} disabled', { n: o.users.disabled }), o.users.invited && t('{n} invited', { n: o.users.invited })].filter(Boolean).join(' · ')),
      stat('files', t('Files'), num(o.files.files), t('In {n} folders, across all users', { n: num(o.files.folders) })),
      stat('timer', t('Uptime'), duration(Date.now() - new Date(o.startedAt)), t('Since the last start, {when}', { when: when(o.startedAt) }))),
    h('div', { class: 'a-grid two' },
      resourcesCard(o.metrics),
      card(t('Services'), h('ul', { class: 'a-services' },
        service('database', t('Database'), t('PostgreSQL {v} · {size}', { v: String(s.database.version ?? '').split(' ')[0], size: formatSize(s.database.size) }), status('ok', t('Running'))),
        service('hardDrive', t('Data volume'), s.data.free == null ? t('Free space unknown') : s.data.ok ? t('Writable · above the {size} reserve', { size: formatSize(s.data.reserve) }) : t('Below the {size} reserve', { size: formatSize(s.data.reserve) }),
          s.data.ok ? status('ok', t('OK')) : status('warn', t('Low space'))),
        service('mail', t('Email'), s.email.last ? t('Last sent {when}', { when: when(s.email.last.at) }) : s.email.configured ? t('Nothing sent since the last start') : t('Password reset by email is off'), mailState),
        service('jobs', t('Background jobs'), s.jobs.failed.length ? s.jobs.failed.join(', ') : t('Every hour'), s.jobs.failed.length ? status('warn', t('{n} failed', { n: s.jobs.failed.length })) : status('ok', t('OK'))),
        service('backup', t('Backup'), t('Not made by Cloudy'), h('a', { class: 'state off link', href: '/admin/backup' }, icon('minusCircle'), t('How to back up')))))),
    h('div', { class: 'a-grid two' },
      card(h('div', { class: 'a-head-row' }, h('h2', {}, t('Recent activity')), h('a', { class: 'a-link', href: '/admin/security' }, t('All events'), icon('right'))),
        o.activity.length ? h('ul', { class: 'a-activity' }, o.activity.map((e) => {
          const ev = eventInfo(e);
          return h('li', {}, h('span', { class: `a-tile ${e.level === 'warning' ? 'warn' : ''}` }, icon(ev.icon)),
            h('div', { class: 'grow' }, h('strong', { dir: 'auto' }, ev.line), h('small', { dir: 'auto' }, ev.sub)), h('span', { class: 'muted small nowrap' }, when(e.at)));
        })) : h('p', { class: 'muted' }, t('Nothing yet.'))),
      h('div', { class: 'a-stack' },
        card(null, h('div', { class: 'a-version' }, h('img', { src: '/favicon.svg', alt: '', width: 40, height: 40 }),
          h('div', { class: 'grow' }, h('strong', {}, `Cloudy ${o.version}`),
            h('small', {}, !o.update.check ? t('Update check is off') : o.update.checkedAt ? t('Checked {when}', { when: when(o.update.checkedAt) }) : t('Not checked yet'))),
          o.update.upToDate === true ? status('ok', t('Up to date')) : o.update.upToDate === false ? status('warn', t('{v} available', { v: o.update.latest })) : null),
          h('a', { class: 'a-link', href: '/admin/updates' }, t('Updates'), icon('right'))),
        h('section', { class: 'a-card dashed' }, h('div', { class: 'a-stat-label' }, icon('thermometer'), t('Host disk health')),
          h('div', { class: 'a-unavailable' }, t('Unavailable')),
          h('p', { class: 'muted small' }, t('Cloudy runs in a container and can’t read the host’s disks. Check them on the host.'))))),
  ];
}

/** CPU and memory over the last 24 hours (or since the start). */
function resourcesCard(m) {
  const W = 640, H = 200, L = 40, B = 24, top = 8;
  const pts = m.samples;
  const memPct = (b) => (m.memLimit ? Math.min(1, b / m.memLimit) : 0);
  const last = pts.at(-1);
  const ns = 'http://www.w3.org/2000/svg';
  const el = (tag, attrs) => { const e = document.createElementNS(ns, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'a-chart', role: 'img',
    'aria-label': last ? t('CPU {cpu} %, memory {mem} % now', { cpu: Math.round(last[1] * 100), mem: Math.round(memPct(last[2]) * 100) }) : t('No samples yet') });
  for (const p of [0, 0.25, 0.5, 0.75, 1]) {
    const y = top + (1 - p) * (H - B - top);
    svg.append(el('line', { x1: L, x2: W, y1: y, y2: y, class: 'grid' }));
    const label = el('text', { x: L - 8, y: y + 4, 'text-anchor': 'end', class: 'axis' });
    label.textContent = `${p * 100}%`;
    svg.append(label);
  }
  if (pts.length >= 2) {
    const t0 = pts[0][0], t1 = pts.at(-1)[0], span = Math.max(1, t1 - t0);
    const x = (ts) => L + ((ts - t0) / span) * (W - L - 4);
    const y = (v) => top + (1 - v) * (H - B - top);
    const line = (f, cls) => svg.append(el('polyline', { points: pts.map((s) => `${x(s[0]).toFixed(1)},${y(f(s)).toFixed(1)}`).join(' '), class: cls }));
    line((s) => memPct(s[2]), 'mem');
    line((s) => s[1], 'cpu');
    for (const f of [0, 0.5, 1]) {
      const ts = t0 + span * f;
      const tx = el('text', { x: x(ts), y: H - 6, 'text-anchor': f === 0 ? 'start' : f === 1 ? 'end' : 'middle', class: 'axis' });
      tx.textContent = f === 1 ? t('Now') : new Date(ts).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
      svg.append(tx);
    }
  }
  return card(h('div', { class: 'a-head-row' }, h('h2', {}, m.scope === 'container' ? t('Container resources') : t('Server process')),
      h('span', { class: 'pill quiet' }, t('Last 24 hours')), h('div', { class: 'grow' }),
      last && h('span', { class: 'a-legend' }, h('span', { class: 'key cpu' }), t('CPU'), h('strong', {}, `${Math.round(last[1] * 100)}%`),
        h('span', { class: 'key mem' }), t('Memory'), h('strong', {}, `${Math.round(memPct(last[2]) * 100)}%`),
        h('span', { class: 'muted' }, ` · ${formatSize(last[2])} ${t('of')} ${formatSize(m.memLimit)}`))),
    svg,
    pts.length < 2 && h('p', { class: 'muted small a-chart-empty' }, t('Collecting: the first points appear within a minute of the start.')),
    h('p', { class: 'a-foot' }, icon('info'), m.scope === 'container'
      ? t('Inside the Cloudy container, against its own limits ({cpus} CPUs); not the whole host.', { cpus: m.cpus })
      : t('Cloudy’s own process only (it is not running in its container): the database and previews are not counted.')));
}

// ---------------------------------------------------------------- events (Overview, Security)

const EVENTS = {
  signin: ['signIn', 'Signed in'],
  'signin.failed': ['warning', 'Sign-in failed'],
  'signin.paused': ['warning', 'Sign-ins paused'],
  'signin.refused': ['ban', 'Sign-in refused'],
  'password.changed': ['key', 'Password changed'],
  '2fa.on': ['phone', 'Two-step verification turned on'],
  '2fa.off': ['phone', 'Two-step verification turned off'],
  'passkey.added': ['fingerprint', 'Passkey added'],
  'device.signedout': ['logout', 'Device signed out'],
  'device.expired': ['logout', 'Unused device signed out'],
  'admin.user.created': ['userPlus', 'User created'],
  'admin.user.edited': ['edit', 'User changed'],
  'admin.user.deleted': ['trash', 'User deleted'],
  'admin.mail': ['mail', 'Email settings changed'],
  'admin.settings': ['settings', 'Settings changed'],
  'admin.sharing': ['link', 'Sharing rules changed'],
  'admin.security': ['shield', 'Security rules changed'],
  'admin.link.removed': ['link', 'Link revoked by an administrator'],
  'admin.device.signedout': ['logout', 'Device signed out by an administrator'],
  'admin.browsers.signedout': ['logout', 'Browsers signed out by an administrator'],
  'admin.group.member': ['users', 'Group changed'],
  'admin.group.renamed': ['users', 'Group renamed'],
};

/** What an event says: its icon, a line for lists ("Fahed changed the email settings") and the details. */
function eventInfo(e) {
  const [ic, label] = EVENTS[e.kind] ?? ['info', e.kind];
  const who = e.actorName || e.actor;
  const subject = e.subjectName || e.subject;
  const line = who ? `${t(label)} · ${who}` : subject ? `${t(label)} · ${subject}` : t(label);
  const sub = [e.detail && t(e.detail), who && subject && subject !== who && t('For {name}', { name: subject }), e.ip].filter(Boolean).join(' · ');
  return { icon: ic, label: t(label), line, sub };
}

// ---------------------------------------------------------------- users

async function usersPage(ctx, rerender) {
  const [users, groups, invitations, options] = await Promise.all([
    get('/api/admin/users'), get('/api/admin/groups'), get('/api/admin/invitations').catch(() => []), get('/api/auth/options').catch(() => ({}))]);
  setBadge('users', users.length);
  const mailOn = !!options.passwordReset;
  let filter = 'all', query = '';
  const counts = { all: users.length, admins: users.filter((u) => u.isAdmin).length, disabled: users.filter((u) => u.disabled).length };
  const tbody = h('tbody');
  const empty = h('p', { class: 'muted a-empty', hidden: true }, t('Nobody matches.'));
  const draw = () => {
    const shown = users.filter((u) => (filter === 'all' || (filter === 'admins' ? u.isAdmin : u.disabled))
      && (!query || [u.id, u.displayName, u.email].some((v) => String(v ?? '').toLowerCase().includes(query))));
    tbody.replaceChildren(...shown.map((u) => userRow(u, ctx, groups, rerender)));
    empty.hidden = shown.length > 0;
  };
  const seg = h('div', { class: 'seg text', role: 'group', 'aria-label': t('Show') },
    [['all', t('All')], ['admins', t('Administrators')], ['disabled', t('Disabled')]].map(([k, label]) =>
      h('button', { type: 'button', 'aria-pressed': String(k === filter), onclick: (e) => {
        filter = k;
        seg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === e.currentTarget)));
        draw();
      } }, label, h('span', { class: 'n' }, String(counts[k])))));
  draw();
  return [
    h('div', { class: 'a-toolbar' },
      searchBox(t('Search name, username or email'), (v) => { query = v; draw(); }), seg, h('div', { class: 'grow' }),
      h('button', { class: 'btn', type: 'button', onclick: () => userDialog(null, groups, rerender, false) }, icon('userPlus'), t('Create user')),
      h('button', { class: 'btn primary', type: 'button', onclick: () => inviteDialog(groups, mailOn, rerender) }, icon('send'), t('Invite'))),
    h('div', { class: 'a-card flush' }, h('div', { class: 'table-wrap' }, h('table', { class: 'data-table a-table users-table' },
      h('thead', {}, h('tr', {}, h('th', {}, t('Name')), h('th', { class: 'col-email' }, t('Email')), h('th', { class: 'col-role' }, t('Role')),
        h('th', {}, t('Storage')), h('th', { class: 'col-seen' }, t('Last active')), h('th', { class: 'col-status' }, t('Status')),
        h('th', { class: 'col-actions' }, h('span', { class: 'sr-only' }, t('Actions'))))),
      tbody)), empty),
    invitations.length ? h('section', { class: 'a-card' },
      h('div', { class: 'a-head' }, h('h2', {}, t('Invited, not joined yet')), h('span', { class: 'count' }, String(invitations.length))),
      h('ul', { class: 'invites' }, invitations.map((inv) => invitationRow(inv, mailOn, rerender)))) : null,
  ];
}

function lastActive(v) {
  if (!v) return t('Not yet');
  return Date.now() - new Date(v) < 10 * 60000 ? t('Active now') : when(v);
}

function userRow(u, ctx, groups, rerender) {
  const me = u.id === ctx.me.id;
  const pct = u.quotaBytes ? u.used / u.quotaBytes : 0;
  const full = pct >= 0.9;
  return h('tr', { class: u.disabled ? 'dim' : '' },
    h('td', {}, person(u.id, u.displayName, u.avatar, me ? `${u.id} · ${t('you')}` : u.id)),
    h('td', { class: 'col-email' }, h('span', { dir: 'ltr' }, u.email || '—')),
    h('td', { class: 'col-role' }, u.isAdmin ? h('span', { class: 'role admin' }, icon('shield'), t('Administrator')) : h('span', { class: 'role' }, t('Member'))),
    h('td', { class: 'col-storage' }, u.quotaBytes ? h('div', { class: `a-bar ${full ? 'full' : ''}` }, h('span', { style: { width: `${Math.min(100, pct * 100)}%` } })) : null,
      h('small', { class: full ? 'warn-text' : 'muted' }, u.quotaBytes
        ? (full ? t('{used} of {quota} · almost full', { used: formatSize(u.used), quota: formatSize(u.quotaBytes) }) : t('{used} of {quota}', { used: formatSize(u.used), quota: formatSize(u.quotaBytes) }))
        : t('{used} · no quota', { used: formatSize(u.used) }))),
    h('td', { class: 'col-seen nowrap' }, lastActive(u.lastSeen)),
    h('td', { class: 'col-status nowrap' }, u.disabled ? status('off', t('Disabled')) : status('ok', t('Active'))),
    h('td', { class: 'col-actions' }, h('button', { class: 'icon-btn', type: 'button', 'aria-label': t('Actions for {name}', { name: u.id }), 'aria-haspopup': 'menu',
      onclick: (e) => showMenu(e.currentTarget, [
        { label: t('Edit…'), icon: 'edit', onclick: () => userDialog(u, groups, rerender, me) },
        { label: t('Reset password…'), icon: 'key', onclick: () => resetPassword(u, rerender) },
        u.twoFactor && { label: t('Reset two-step verification…'), icon: 'phone', onclick: () => resetTwoStep(u, rerender) },
        !me && '-',
        !me && { label: u.disabled ? t('Enable') : t('Disable'), icon: u.disabled ? 'okCircle' : 'ban', onclick: () => setDisabled(u, !u.disabled, rerender) },
        !me && { label: t('Delete…'), icon: 'trash', danger: true, onclick: () => deleteUser(u, rerender) },
      ].filter(Boolean)) }, icon('more'))));
}

async function resetPassword(u, rerender) {
  const pw = h('input', { type: 'password', autocomplete: 'new-password', minlength: 8, required: true });
  const done = await withPasswordDialog({
    title: t('Reset password for {name}', { name: u.displayName || u.id }), okLabel: t('Set password'), label: t('Your own password'),
    intro: h('p', {}, t('They are signed out everywhere and sign in again with the new password.')),
    fields: [h('label', { class: 'field' }, h('span', {}, t('New password (8 characters or more)')), pw)],
    submit: (adminPassword) => patch(`/api/admin/users/${encodeURIComponent(u.id)}`, { password: pw.value, adminPassword }),
  });
  if (done) { toast(t('Password changed')); rerender(); }
}

async function resetTwoStep(u, rerender) {
  const done = await withPasswordDialog({
    title: t('Reset two-step verification'), okLabel: t('Reset'), danger: true, label: t('Your own password'),
    intro: h('p', {}, t('{name} signs in with the password only until they set it up again. Do this when they lost their phone.', { name: isolate(u.displayName || u.id) })),
    submit: (adminPassword) => patch(`/api/admin/users/${encodeURIComponent(u.id)}`, { resetTwoFactor: true, adminPassword }),
  });
  if (done) { toast(t('Two-step verification reset')); rerender(); }
}

async function setDisabled(u, disabled, rerender) {
  if (disabled && !(await confirmDialog(t('Disable {name}?', { name: u.displayName || u.id }),
    t('They are signed out and can’t sign in until you enable the account again. Their files and links stay but links stop working.'), t('Disable'), true))) return;
  await patch(`/api/admin/users/${encodeURIComponent(u.id)}`, { disabled }).then(() => { toast(disabled ? t('User disabled') : t('User enabled')); rerender(); }, showError);
}

async function deleteUser(u, rerender) {
  const deleted = await withPasswordDialog({
    title: t('Delete user'), okLabel: t('Delete'), danger: true, label: t('Your own password'),
    intro: h('p', {}, t('Delete {name} and ALL their files? This cannot be undone.', { name: u.id })),
    submit: (adminPassword) => post(`/api/admin/users/${encodeURIComponent(u.id)}/delete`, { adminPassword }),
  });
  if (deleted) { toast(t('User deleted')); rerender(); }
}

// ---------------------------------------------------------------- groups

async function groupsPage(ctx, rerender) {
  const groups = await get('/api/admin/groups');
  const wanted = new URLSearchParams(location.search).get('group');
  const current = groups.find((g) => g.id === wanted) ?? groups[0];
  const list = h('ul', { class: 'a-group-list' });
  const drawList = (q = '') => list.replaceChildren(...groups.filter((g) => !q || g.id.toLowerCase().includes(q)).map((g) =>
    h('li', {}, h('a', { href: `/admin/groups?group=${encodeURIComponent(g.id)}`, 'aria-current': g === current ? 'page' : null },
      h('span', { class: 'a-tile' }, icon('users')), h('span', { class: 'grow' }, h('strong', { dir: 'auto' }, g.id),
        h('small', {}, t('{n} people · {s} shares', { n: g.members, s: g.shares ?? 0 }))), icon('right')))));
  drawList();
  const newGroup = async () => {
    const id = await promptDialog(t('New group'), t('Group name (letters, digits and . _ -)'), '', t('Create'));
    if (id) await post('/api/admin/groups', { id }).then(() => { toast(t('Group created')); navigate(`/admin/groups?group=${encodeURIComponent(id)}`); }, showError);
  };
  const side = h('section', { class: 'a-card a-groups-side' },
    h('div', { class: 'a-head' }, h('h2', {}, t('Groups')), h('div', { class: 'grow' }), h('button', { class: 'btn', type: 'button', onclick: newGroup }, icon('plus'), t('New group'))),
    groups.length > 6 && searchBox(t('Filter groups'), drawList),
    groups.length ? list : h('p', { class: 'muted' }, t('No groups yet.')),
    h('p', { class: 'muted small a-groups-note' }, t('Sharing with a group shares with everyone in it. People who join later get access too.')));
  if (!current) return h('div', { class: 'a-groups' }, side);
  const [g, users] = await Promise.all([get(`/api/admin/groups/${encodeURIComponent(current.id)}`), get('/api/admin/users')]);
  const byId = new Map(users.map((u) => [u.id, u]));
  const outside = users.filter((u) => !g.members.some((m) => m.id === u.id));
  const pick = h('select', { 'aria-label': t('Add people to {group}', { group: g.id }) },
    h('option', { value: '' }, t('Add someone to {group}…', { group: g.id })),
    outside.map((u) => h('option', { value: u.id }, `${u.displayName} (${u.id})`)));
  const add = async () => {
    if (!pick.value) return;
    await post(`/api/admin/groups/${encodeURIComponent(g.id)}/members`, { user: pick.value }).then(() => { toast(t('Added to {group}', { group: g.id })); rerender(); },
      (e) => { pick.value = ''; showError(e); });
  };
  pick.addEventListener('change', add);
  const remove = (m) => async () => {
    await del(`/api/admin/groups/${encodeURIComponent(g.id)}/members/${encodeURIComponent(m.id)}`).then(() => { toast(t('Removed from {group}', { group: g.id })); rerender(); }, showError);
  };
  const renameGroup = async () => {
    const id = (await promptDialog(t('Rename group'), t('Group name (letters, digits and . _ -)'), g.id, t('Rename')))?.trim();
    if (!id || id === g.id) return;
    await patch(`/api/admin/groups/${encodeURIComponent(g.id)}`, { id }).then(() => { toast(t('Group renamed')); navigate(`/admin/groups?group=${encodeURIComponent(id)}`); }, showError);
  };
  const deleteGroup = async () => {
    if (await confirmDialog(t('Delete group'), t('Delete group "{name}"? Shares with this group are removed.', { name: g.id }), t('Delete'), true)) {
      await del(`/api/admin/groups/${encodeURIComponent(g.id)}`).then(() => { toast(t('Group deleted')); navigate('/admin/groups'); }, showError);
    }
  };
  return h('div', { class: 'a-groups' }, side, h('div', { class: 'a-stack' },
    h('section', { class: 'a-card flush' },
      h('div', { class: 'a-group-head' }, h('span', { class: 'a-tile lg' }, icon('users')),
        h('div', { class: 'grow' }, h('h2', { dir: 'auto' }, g.id), h('small', { class: 'muted' }, t('{n} people', { n: g.members.length }))),
        h('button', { class: 'btn', type: 'button', onclick: renameGroup }, icon('edit'), t('Rename…')),
        h('button', { class: 'btn danger-outline', type: 'button', onclick: deleteGroup }, icon('trash'), t('Delete group…'))),
      outside.length ? h('label', { class: 'a-add' }, icon('userPlus'), pick) : null,
      g.members.length ? h('table', { class: 'data-table a-table' },
        h('thead', {}, h('tr', {}, h('th', {}, t('Member')), h('th', { class: 'col-email' }, t('Email')), h('th', { class: 'col-actions' }, h('span', { class: 'sr-only' }, t('Actions'))))),
        h('tbody', {}, g.members.map((m) => {
          const u = byId.get(m.id);
          return h('tr', { class: u?.disabled ? 'dim' : '' }, h('td', {}, person(m.id, m.displayName, m.avatar, [m.id, u?.isAdmin && t('Administrator'), u?.disabled && t('Disabled')].filter(Boolean).join(' · '))),
            h('td', { class: 'col-email' }, h('span', { dir: 'ltr' }, u?.email || '—')),
            h('td', { class: 'col-actions' }, h('button', { class: 'btn ghost', type: 'button', onclick: remove(m) }, t('Remove'))));
        }))) : h('p', { class: 'muted a-empty' }, t('Nobody is in this group yet.'))),
    h('section', { class: 'a-card flush' },
      h('div', { class: 'a-head pad' }, h('h2', {}, t('Shared with {group}', { group: g.id })), h('span', { class: 'count' }, String(g.shares.length)),
        h('div', { class: 'grow' }), h('small', { class: 'muted' }, t('Removed when the group is deleted'))),
      g.shares.length ? h('ul', { class: 'a-rows' }, g.shares.map((s) => h('li', {}, fileIcon({ name: s.name, isDir: s.isDir, mime: s.mime }),
        h('strong', { class: 'grow', dir: 'auto' }, shownName(s.name)), h('span', { class: 'muted' }, t('Shared by {name}', { name: s.ownerName })),
        h('span', { class: 'pill quiet' }, s.canEdit ? t('Can edit') : t('Can view'))))) : h('p', { class: 'muted a-empty' }, t('Nothing is shared with this group.')))));
}

// ---------------------------------------------------------------- storage

async function storagePage() {
  const s = await get('/api/admin/storage');
  const other = s.caches + s.leftovers + s.uploads;
  const cloudy = s.files + s.versions + s.trash + other;
  const parts = [['files', t('Files'), s.files], ['versions', t('Versions'), s.versions], ['trash', t('Deleted files'), s.trash], ['other', t('Previews, leftovers, uploads'), other]];
  let bar = null, legend = [];
  if (s.disk) {
    const used = s.disk.total - s.disk.free;
    const notOurs = Math.max(0, used - cloudy);
    const all = [...parts, ['foreign', t('Not Cloudy’s'), notOurs]];
    const pct = (n) => `${(n / s.disk.total) * 100}%`;
    bar = h('div', { class: 'a-volume', role: 'img', 'aria-label': t('{free} free of {total}', { free: formatSize(s.disk.free), total: formatSize(s.disk.total) }) },
      all.map(([k, , n]) => h('span', { class: `seg-${k}`, style: { width: pct(n) } })),
      s.reserve ? h('i', { class: 'reserve', style: { insetInlineStart: pct(s.disk.total - s.reserve) }, title: t('Free space to keep') }) : null);
    legend = [...all, ['free', t('Free'), s.disk.free]].map(([k, label, n]) => h('div', {}, h('span', { class: `key seg-${k}` }), h('small', {}, label), h('strong', {}, formatSize(n))));
    if (s.reserve) legend.push(h('div', { class: 'kept' }, h('span', { class: 'key reserve' }), h('small', {}, t('Kept free')), h('strong', {}, formatSize(s.reserve))));
  }
  const total = (k) => s.users.reduce((n, u) => n + u[k], 0);
  return [
    card(h('div', { class: 'a-head-row' }, h('h2', {}, t('Data volume')), h('code', {}, s.dataDir), s.disk && h('span', { class: 'muted small' }, formatSize(s.disk.total)), h('div', { class: 'grow' }),
      s.disk ? (s.disk.free > s.reserve ? status('ok', t('Writable')) : status('warn', t('Below the free space to keep'))) : status('off', t('Size unknown'))),
      bar ?? h('p', { class: 'muted' }, t('This storage does not say how big it is.')),
      legend.length ? h('div', { class: 'a-legend-grid' }, legend) : null),
    h('div', { class: 'a-grid wide-left' },
      h('section', { class: 'a-card flush' },
        h('div', { class: 'a-head pad' }, h('h2', {}, t('Usage by user')), h('div', { class: 'grow' }), h('small', { class: 'muted' }, t('Totals include deleted files and versions, like quotas'))),
        h('div', { class: 'table-wrap' }, h('table', { class: 'data-table a-table num-table' },
          h('thead', {}, h('tr', {}, h('th', {}, t('User')), h('th', { class: 'n' }, t('Files')), h('th', { class: 'n col-v' }, t('Versions')), h('th', { class: 'n col-d' }, t('Deleted')), h('th', {}, t('Total')))),
          h('tbody', {}, s.users.map((u) => {
            const pct = u.quota ? u.used / u.quota : 0;
            return h('tr', {}, h('td', {}, person(u.id, u.name, null)), h('td', { class: 'n' }, formatSize(u.files)), h('td', { class: 'n col-v' }, formatSize(u.versions)), h('td', { class: 'n col-d' }, formatSize(u.trash)),
              h('td', { class: 'col-storage' }, u.quota ? h('div', { class: `a-bar ${pct >= 0.9 ? 'full' : ''}` }, h('span', { style: { width: `${Math.min(100, pct * 100)}%` } })) : null,
                h('small', { class: pct >= 0.9 ? 'warn-text' : 'muted' }, u.quota ? t('{used} of {quota}', { used: formatSize(u.used), quota: formatSize(u.quota) }) : t('{used} · no quota', { used: formatSize(u.used) }))));
          })),
          h('tfoot', {}, h('tr', {}, h('th', {}, t('All users · {n}', { n: s.users.length })), h('th', { class: 'n' }, formatSize(total('files'))), h('th', { class: 'n col-v' }, formatSize(total('versions'))),
            h('th', { class: 'n col-d' }, formatSize(total('trash'))), h('th', {}, formatSize(total('used')))))))),
      h('div', { class: 'a-stack' },
        card(h('div', { class: 'a-head-row' }, h('h2', {}, t('Kept for a while')), h('div', { class: 'grow' }), h('a', { class: 'a-link', href: '/admin/settings' }, t('Retention'), icon('right'))),
          h('ul', { class: 'a-services' },
            keptRow('trash', t('Deleted files'), s.trashDays ? t('Removed after {n} days', { n: s.trashDays }) : t('Removed at once'), s.trash),
            keptRow('history', t('Versions'), t('Up to {n} per file', { n: s.maxVersions }), s.versions),
            keptRow('box', t('Leftovers'), t('Files the database doesn’t know, set aside by the daily sweep, deleted after 30 days'), s.leftovers),
            keptRow('image', t('Previews and thumbnails'), t('Made again when needed'), s.caches))),
        card(null, h('ul', { class: 'a-services' }, keptRow('database', t('Database'), t('PostgreSQL, on its own volume'), s.database))))),
  ];
}
const keptRow = (ic, name, sub, size) => h('li', {}, h('span', { class: 'a-tile' }, icon(ic)), h('div', { class: 'grow' }, h('strong', {}, name), h('small', {}, sub)), h('strong', { class: 'nowrap' }, formatSize(size)));

// ---------------------------------------------------------------- sharing

async function sharingPage(ctx, rerender) {
  const [{ policy, counts }, links] = await Promise.all([get('/api/admin/sharing'), get('/api/admin/links')]);
  const save = async (change) => {
    Object.assign(policy, await put('/api/admin/sharing', { ...policy, ...change }));
    toast(t('Sharing rules saved'));
  };
  const rule = (title, help, control) => h('div', { class: 'a-rule' }, h('div', { class: 'grow' }, h('strong', {}, title), h('small', {}, help)), control);
  const active = links.filter((l) => !l.expired && !l.trashed);
  let q = '', owner = '', type = '';
  const tbody = h('tbody');
  const none = h('p', { class: 'muted a-empty', hidden: true }, active.length ? t('No link matches.') : t('No public links on this server.'));
  const draw = () => {
    const rows = active.filter((l) => (!q || `${l.name} ${l.ownerName} ${l.owner} ${l.label}`.toLowerCase().includes(q))
      && (!owner || l.owner === owner) && (!type || (type === 'upload') === l.canEdit));
    tbody.replaceChildren(...rows.map((l) => h('tr', {},
      h('td', {}, h('div', { class: 'a-item' }, fileIcon({ name: l.name, isDir: l.isDir, mime: l.mime }),
        h('div', { class: 'who' }, h('strong', { dir: 'auto' }, shownName(l.name)), h('small', { dir: 'auto' }, [l.atTop ? t('My files') : shownName(l.location), l.label].filter(Boolean).join(' · '))))),
      h('td', { class: 'col-owner' }, person(l.owner, l.ownerName, null)),
      h('td', {}, l.canEdit ? h('span', { class: 'role up' }, icon('upload'), t('Upload')) : h('span', { class: 'role' }, icon('eye'), t('View'))),
      h('td', { class: 'nowrap' }, l.hasPassword ? h('span', { class: 'state ok' }, icon('lock'), t('Password')) : h('span', { class: 'state warn' }, icon('lock'), t('None'))),
      h('td', { class: 'nowrap col-exp' }, l.expiresAt ? day(l.expiresAt) : t('Never')),
      h('td', { class: 'nowrap col-created' }, when(l.createdAt)),
      h('td', { class: 'col-actions' }, h('button', { class: 'btn', type: 'button', onclick: async () => {
        if (!(await confirmDialog(t('Revoke link'), t('The link to "{name}" stops working at once. {owner} sees it gone from their sharing.', { name: shownName(l.name), owner: l.ownerName }), t('Revoke'), true))) return;
        await del(`/api/admin/links/${l.id}`).then(() => { toast(t('Link revoked')); rerender(); }, showError);
      } }, t('Revoke'))))));
    none.hidden = rows.length > 0;
  };
  draw();
  const owners = [...new Map(active.map((l) => [l.owner, l.ownerName])).entries()];
  const summary = [
    t('{n} without a password', { n: active.filter((l) => !l.hasPassword).length }),
    t('{n} upload link(s)', { n: active.filter((l) => l.canEdit).length }),
    t('{n} never expire', { n: active.filter((l) => !l.expiresAt).length }),
  ].join(' · ');
  return [
    h('section', { class: 'a-card a-rules' },
      rule(t('Allow public links'), t('Off removes “Create link” for everyone. Existing links stop working until it is on again; nothing is deleted.'),
        switchControl(policy.publicLinks, t('Allow public links'), async (on) => {
          if (!on && !(await confirmDialog(t('Turn public links off?'), t('{n} link(s) stop working at once. They work again when you turn links back on.', { n: counts.links }), t('Turn off'), true))) return false;
          await save({ publicLinks: on });
        })),
      rule(t('Require a password'), t('For new links and changed passwords. Existing links keep their settings.'),
        switchControl(policy.requirePassword, t('Require a password'), (on) => save({ requirePassword: on }))),
      rule(t('Longest expiry'), t('New links must expire within this time.'),
        selectBox(t('Longest expiry'), [[0, t('No limit')], [7, t('7 days')], [30, t('30 days')], [90, t('90 days')], [365, t('1 year')]], policy.maxExpiryDays,
          (v) => save({ maxExpiryDays: Number(v) }))),
      rule(t('Allow upload links'), t('Links that let anyone add files to a folder. Off: existing upload links still show their files but take none.'),
        switchControl(policy.uploadLinks, t('Allow upload links'), (on) => save({ uploadLinks: on })))),
    h('div', { class: 'a-toolbar' }, h('h2', {}, t('Active public links')), h('span', { class: 'count' }, String(active.length)), h('small', { class: 'muted' }, summary), h('div', { class: 'grow' }),
      searchBox(t('Search name or owner'), (v) => { q = v; draw(); }),
      selectBox(t('Owner'), [['', t('Everyone')], ...owners], '', (v) => { owner = v; draw(); }),
      selectBox(t('Type'), [['', t('All')], ['view', t('View')], ['upload', t('Upload')]], '', (v) => { type = v; draw(); })),
    h('div', { class: 'a-card flush' }, h('div', { class: 'table-wrap' }, h('table', { class: 'data-table a-table' },
      h('thead', {}, h('tr', {}, h('th', {}, t('Shared item')), h('th', { class: 'col-owner' }, t('Owner')), h('th', {}, t('Type')), h('th', {}, t('Password')),
        h('th', { class: 'col-exp' }, t('Expires')), h('th', { class: 'col-created' }, t('Created')), h('th', { class: 'col-actions' }, h('span', { class: 'sr-only' }, t('Actions'))))),
      tbody)), none),
    h('p', { class: 'a-foot' }, icon('info'), t('Revoking a link stops it at once; the owner sees it gone from their sharing. Shares with people and groups are not listed here.')),
  ];
}

// ---------------------------------------------------------------- devices

async function devicesPage(ctx, rerender) {
  const d = await get('/api/admin/devices');
  const kind = (name) => (/iphone|ipad|android|pixel|galaxy|phone/i.test(name) ? 'phone' : /mac|windows|linux|desktop|pc/i.test(name) ? 'laptop' : 'devices');
  return [
    h('div', { class: 'a-card flush' },
      h('div', { class: 'a-head pad' }, h('h2', {}, t('Signed-in apps')), h('span', { class: 'count' }, String(d.devices.length)), h('div', { class: 'grow' }),
        h('small', { class: 'muted' }, d.deviceDays ? t('Signed out after {n} days without use', { n: d.deviceDays }) : t('Stay signed in until signed out'))),
      d.devices.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'data-table a-table' },
        h('thead', {}, h('tr', {}, h('th', {}, t('Device')), h('th', {}, t('Person')), h('th', { class: 'col-created' }, t('Signed in')), h('th', {}, t('Last used')), h('th', { class: 'col-actions' }, h('span', { class: 'sr-only' }, t('Actions'))))),
        h('tbody', {}, d.devices.map((x) => {
          const name = x.name.replace(/^App: /, '');
          return h('tr', {}, h('td', {}, h('div', { class: 'a-item' }, h('span', { class: 'a-tile' }, icon(kind(name))), h('strong', { dir: 'auto' }, name))),
            h('td', {}, person(x.user, x.userName, null)), h('td', { class: 'nowrap col-created' }, when(x.createdAt)), h('td', { class: 'nowrap' }, x.lastUsedAt ? when(x.lastUsedAt) : t('Not since signing in')),
            h('td', { class: 'col-actions' }, h('button', { class: 'btn', type: 'button', onclick: async () => {
              if (!(await confirmDialog(t('Sign out this device?'), t('{device} of {name} is signed out. It can sign in again with the password.', { device: name, name: x.userName }), t('Sign out'), true))) return;
              await del(`/api/admin/devices/${x.id}`).then(() => { toast(t('Device signed out')); rerender(); }, showError);
            } }, t('Sign out'))));
        })))) : h('p', { class: 'muted a-empty' }, t('No phone or computer is signed in.'))),
    h('div', { class: 'a-card flush' },
      h('div', { class: 'a-head pad' }, h('h2', {}, t('Browser sign-ins')), h('div', { class: 'grow' }), h('small', { class: 'muted' }, t('A browser sign-in lasts {n} days', { n: d.sessionDays }))),
      d.browsers.length ? h('table', { class: 'data-table a-table' },
        h('thead', {}, h('tr', {}, h('th', {}, t('Person')), h('th', {}, t('Browsers')), h('th', {}, t('Last sign-in')), h('th', { class: 'col-actions' }, h('span', { class: 'sr-only' }, t('Actions'))))),
        h('tbody', {}, d.browsers.map((b) => h('tr', {}, h('td', {}, person(b.user, b.userName, null)), h('td', {}, num(b.count)), h('td', { class: 'nowrap' }, when(b.lastSignIn)),
          h('td', { class: 'col-actions' }, b.user !== ctx.me.id && h('button', { class: 'btn', type: 'button', onclick: async () => {
            if (!(await confirmDialog(t('Sign out of every browser?'), t('{name} is signed out in every browser. Their apps stay signed in.', { name: b.userName }), t('Sign out'), true))) return;
            await post(`/api/admin/users/${encodeURIComponent(b.user)}/browsers/signout`).then(() => { toast(t('Signed out')); rerender(); }, showError);
          } }, t('Sign out browsers'))))))) : h('p', { class: 'muted a-empty' }, t('Nobody is signed in in a browser.'))),
  ];
}

// ---------------------------------------------------------------- security

async function securityPage(ctx, rerender) {
  const [s, users] = await Promise.all([get('/api/admin/security'), get('/api/admin/users')]);
  const rule = s.policy.requireTwoStep;
  const setRule = async (next) => {
    const saved = await withPasswordDialog({
      title: t('Enter your password to confirm'), okLabel: t('Save'), label: t('Your own password'),
      intro: h('p', {}, next === 'off' ? t('Two-step verification becomes optional again.')
        : t('People without it are asked to set it up when they next sign in on the web. Phone and computer apps can’t sign in for them until they have.')),
      submit: (adminPassword) => put('/api/admin/security', { requireTwoStep: next, adminPassword }),
    }).catch((e) => { showError(e); return null; });
    if (saved) { toast(t('Security rules saved')); rerender(); }
    return !!saved;
  };
  const without = s.counts.users - s.counts.withTwoStep;
  const adminsWithout = s.counts.admins - s.counts.adminsWithTwoStep;
  const kv = (title, help, value) => h('div', { class: 'a-rule' }, h('div', { class: 'grow' }, h('strong', {}, title), h('small', {}, help)), h('strong', { class: 'nowrap' }, value));

  // Events, with filters and "Load more".
  const f = { kind: '', user: '', days: '7' };
  const tbody = h('tbody');
  const more = h('button', { class: 'btn', type: 'button', hidden: true }, t('Load more'));
  const exportLink = h('a', { class: 'btn', download: '' }, icon('download'), t('Export CSV'));
  const query = (extra = {}) => new URLSearchParams(Object.entries({ ...f, ...extra }).filter(([, v]) => v)).toString();
  let lastId = 0;
  // A filter change starts a new list: answers to earlier loads (and "Load more" of the old list) are dropped.
  let seq = 0;
  const load = async (append) => {
    const mine = append ? seq : ++seq;
    const hadMore = !more.hidden;
    if (!append) more.hidden = true; // "Load more" would continue the old list
    let r;
    try { r = await get(`/api/admin/events?${query(append ? { before: lastId } : {})}`); } catch (e) {
      if (mine !== seq) return;
      more.hidden = !hadMore; // the old list stays
      throw e;
    }
    if (mine !== seq) return;
    const rows = r.events.map((e) => {
      const ev = eventInfo(e);
      const who = e.actor ?? e.subject;
      return h('tr', {}, h('td', { class: 'nowrap' }, when(e.at)),
        h('td', {}, h('div', { class: 'a-item' }, h('span', { class: `a-tile ${e.level === 'warning' ? 'warn' : ''}` }, icon(ev.icon)), h('span', {}, ev.label))),
        h('td', {}, who ? person(who, e.actor ? e.actorName : e.subjectName, null) : '—'),
        h('td', { class: 'mono col-ip' }, e.ip || '—'),
        h('td', { class: 'col-detail', dir: 'auto' }, [e.detail && t(e.detail), e.actor && e.subject && e.subject !== e.actor && t('For {name}', { name: e.subjectName || e.subject })].filter(Boolean).join(' · ') || '—'));
    });
    if (append) tbody.append(...rows); else tbody.replaceChildren(...rows);
    if (!append && !rows.length) tbody.replaceChildren(h('tr', {}, h('td', { colspan: 5, class: 'muted' }, t('No events match.'))));
    lastId = r.events.at(-1)?.id ?? lastId;
    more.hidden = !r.more;
    exportLink.href = `/api/admin/events?${query({ format: 'csv' })}`;
  };
  // One page at a time: a second click asked for the same page again, and its events stood there twice.
  more.onclick = async () => {
    more.disabled = true;
    try { await load(true); } catch (e) { showError(e); } finally { more.disabled = false; }
  };
  await load(false);
  const filterChanged = (k) => async (v) => {
    const was = f[k];
    f[k] = v;
    try { await load(false); } catch (e) { if (f[k] === v) f[k] = was; throw e; }
  };
  return [
    h('div', { class: 'a-grid three' },
      card(h('div', { class: 'a-head-row' }, h('h2', {}, t('Sign-in protection')), h('div', { class: 'grow' }), h('span', { class: 'pill quiet' }, icon('lock'), t('Built in'))),
        kv(t('Per address'), t('Sign-ins from one address pause after this many wrong passwords.'), t('{n} / {m} min', { n: s.signInLimits.perAddress, m: s.signInLimits.minutes })),
        kv(t('Per account'), t('New devices are refused for the account; browsers already used keep their own count.'), t('{n} / {m} min', { n: s.signInLimits.perAccount, m: s.signInLimits.minutes }))),
      card(h('div', { class: 'a-head-row' }, h('h2', {}, t('Sessions and devices')), h('div', { class: 'grow' }), h('a', { class: 'a-link', href: '/admin/settings' }, t('Edit in Settings'), icon('right'))),
        kv(t('Browser sign-in lasts'), t('Applies from the next sign-in.'), t('{n} days', { n: s.sessionDays })),
        kv(t('Unused devices signed out after'), t('Phones and computers; 0 = never.'), s.deviceDays ? t('{n} days', { n: s.deviceDays }) : t('Never'))),
      card(h('div', { class: 'a-head-row' }, h('h2', {}, t('Two-step verification')), h('div', { class: 'grow' }), h('small', { class: 'muted' }, t('{n} of {m} people use it', { n: s.counts.withTwoStep, m: s.counts.users }))),
        h('div', { class: 'a-rule' }, h('div', { class: 'grow' }, h('strong', {}, t('Require for administrators')),
          h('small', {}, adminsWithout ? t('{n} administrator(s) would be asked to set it up at their next sign-in.', { n: adminsWithout }) : t('Administrators without it are asked to set it up at their next sign-in.'))),
          switchControl(rule !== 'off', t('Require for administrators'), (on) => setRule(on ? 'admins' : 'off'))),
        h('div', { class: 'a-rule' }, h('div', { class: 'grow' }, h('strong', {}, t('Require for everyone')),
          h('small', {}, t('{n} people would have to set it up. An authenticator app or a passkey counts. Apps sign in once it is set up on the web.', { n: without }))),
          switchControl(rule === 'everyone', t('Require for everyone'), (on) => setRule(on ? 'everyone' : 'admins'))))),
    h('div', { class: 'a-card flush' },
      h('div', { class: 'a-head pad wrap' }, h('h2', {}, t('Security events')), h('div', { class: 'grow' }),
        selectBox(t('Event'), [['', t('All')], ['signin', t('Sign-ins')], ['account', t('Account changes')], ['admin', t('Administration')]], '', filterChanged('kind')),
        selectBox(t('User'), [['', t('Everyone')], ...users.map((u) => [u.id, u.displayName])], '', filterChanged('user')),
        selectBox(t('Time'), [['1', t('Last 24 hours')], ['7', t('Last 7 days')], ['30', t('Last 30 days')], ['90', t('Last 90 days')]], '7', filterChanged('days')),
        exportLink),
      h('div', { class: 'table-wrap' }, h('table', { class: 'data-table a-table' },
        h('thead', {}, h('tr', {}, h('th', {}, t('Time')), h('th', {}, t('Event')), h('th', {}, t('User')), h('th', { class: 'col-ip' }, t('Address')), h('th', { class: 'col-detail' }, t('Details')))),
        tbody)),
      h('div', { class: 'a-more' }, more)),
    h('p', { class: 'a-foot' }, icon('shield'), t('Events are kept for 90 days. They never include passwords, codes or link passwords.')),
  ];
}

// ---------------------------------------------------------------- email

async function emailPage(ctx, rerender) {
  const mail = await get('/api/admin/mail');
  return [
    h('div', { class: 'a-card' }, mailCard(mail, ctx, rerender)),
    card(t('What Cloudy sends'), h('ul', { class: 'a-bullets' },
      h('li', {}, t('Password reset links, when someone asks for one on the sign-in page')),
      h('li', {}, t('Invitations you send from Users')),
      h('li', {}, t('A note when something is shared with someone (they can turn it off in their settings)')),
      h('li', {}, t('A security notice when a password or email address changes')))),
  ];
}

// ---------------------------------------------------------------- jobs

async function jobsPage(ctx, rerender) {
  const { jobs, failed } = await get('/api/admin/jobs');
  setBadge('jobs', failed.length || '', true);
  const daily = new Set(['update-check', 'leftovers']);
  const next = jobs[0]?.next;
  const lastRun = jobs.map((j) => j.last?.at).filter(Boolean).sort().at(-1);
  const ic = { sessions: 'signIn', devices: 'phone', 'unfinished-uploads': 'upload', uploads: 'upload', storage: 'hardDrive', office: 'text', thumbnails: 'image',
    'password-resets': 'key', invitations: 'mail', trash: 'trash', hashes: 'fingerprint', media: 'camera', events: 'shield', 'update-check': 'updates', leftovers: 'box' };
  const run = (j) => async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const r = await post(`/api/admin/jobs/${j.key}/run`);
      toast(r.ok ? t('{job} finished', { job: t(j.label) }) : t('{job} failed', { job: t(j.label) }), r.ok ? 'info' : 'error');
      rerender();
    } catch (err) { showError(err); btn.disabled = false; }
  };
  const rows = [];
  for (const j of jobs) {
    const bad = j.last && !j.last.ok;
    rows.push(h('tr', { class: bad ? 'failed' : '' },
      h('td', {}, h('div', { class: 'a-item' }, h('span', { class: 'a-tile' }, icon(ic[j.key] ?? 'jobs')), h('div', { class: 'who' }, h('strong', {}, t(j.label)), h('small', {}, t(j.what))))),
      h('td', { class: 'col-runs' }, daily.has(j.key) ? t('Daily') : t('Hourly')),
      h('td', { class: 'nowrap' }, j.running ? t('Running…') : when(j.last?.at)),
      h('td', { class: 'nowrap col-took' }, j.last ? took(j.last.ms) : '—'),
      h('td', { class: 'nowrap col-next' }, j.next ? when(j.next) : '—'),
      h('td', { class: 'nowrap' }, j.running ? status('info', t('Running')) : !j.last ? status('off', t('Not run yet')) : j.last.ok ? status('ok', t('OK')) : status('bad', t('Failed'))),
      h('td', { class: 'col-actions' }, h('button', { class: `btn ${bad ? '' : 'ghost'}`, type: 'button', disabled: j.running, onclick: run(j) }, icon('restore'), bad ? t('Retry') : t('Run now')))));
    if (bad) rows.push(h('tr', { class: 'failed detail' }, h('td', { colspan: 7 }, h('div', { class: 'a-error' }, icon('xCircle'),
      h('div', {}, h('strong', {}, t(j.last.error || 'Failed')), h('small', {}, t('Nothing is lost: the job runs again at the next hour. Retry runs it now.')))))));
  }
  return [
    h('div', { class: 'a-stats' },
      stat('jobs', t('Jobs'), String(jobs.length), t('{h} hourly · {d} daily', { h: jobs.length - daily.size, d: daily.size })),
      stat('timer', t('Last run'), lastRun ? new Date(lastRun).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) : '—', lastRun ? when(lastRun) : t('Not yet')),
      stat('xCircle', t('Failed in 24 h'), String(failed.length), failed.length ? failed.map((x) => t(x)).join(', ') : t('None'), failed.length ? 'bad' : ''),
      stat('clock', t('Next run'), next ? new Date(next).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) : '—',
        next ? t('In {n} minutes', { n: Math.max(0, Math.round((new Date(next) - Date.now()) / 60000)) }) : '')),
    h('div', { class: 'a-card flush' }, h('div', { class: 'table-wrap' }, h('table', { class: 'data-table a-table jobs-table' },
      h('thead', {}, h('tr', {}, h('th', {}, t('Job')), h('th', { class: 'col-runs' }, t('Runs')), h('th', {}, t('Last run')), h('th', { class: 'col-took' }, t('Took')),
        h('th', { class: 'col-next' }, t('Next run')), h('th', {}, t('Status')), h('th', { class: 'col-actions' }, h('span', { class: 'sr-only' }, t('Actions'))))),
      h('tbody', {}, rows)))),
    h('p', { class: 'a-foot' }, icon('info'), t('Jobs run inside the Cloudy server. What they did is kept since the last start; failures are also in Logs.')),
  ];
}

// ---------------------------------------------------------------- backup (guidance only: Cloudy makes no backups itself)

async function backupPage() {
  const s = await get('/api/admin/storage').catch(() => null);
  const step = (n, title, ...kids) => h('li', {}, h('span', { class: 'a-step' }, String(n)), h('div', { class: 'grow' }, h('strong', {}, title), kids));
  return [
    h('div', { class: 'notice info' }, icon('info'), h('div', {}, h('strong', {}, t('Cloudy does not make backups by itself.')), ' ',
      t('Back up its two volumes with the tools you use for the rest of the host: the steps below give a copy you can restore.'))),
    s && h('div', { class: 'a-stats two' },
      stat('database', t('Database'), formatSize(s.database), t('The db-data volume (/var/lib/cloudy/db)')),
      stat('hardDrive', t('Files'), formatSize(s.files + s.versions + s.trash), t('The app-data volume ({dir})', { dir: s.dataDir }))),
    h('div', { class: 'a-grid two' },
      card(t('Back up'), h('ol', { class: 'a-steps' },
        step(1, t('Dump the database while Cloudy runs'), command('docker exec -u node cloudy pg_dump -h /run/cloudy -U cloudy cloudy > cloudy.sql'),
          h('small', {}, t('Use your PUID instead of node if you changed it, e.g. -u 1001.'))),
        step(2, t('Then copy the files volume'), h('p', {}, t('Right after the dump, at a quiet time. A file uploaded in between is in the copy but not in the dump, which only costs space; the other order leaves the database pointing at files the copy lacks.'))),
        step(3, t('Keep both together'), h('p', {}, t('Take one before every update: the database only moves forward, and this backup is the way back.'))))),
      card(t('Restore'), h('div', { class: 'notice warn' }, icon('warning'), t('Restoring replaces everything on this server with the backup.')),
        h('ol', { class: 'a-steps' },
          step(1, t('Put the files back into the files volume, then start Cloudy'), command('docker compose up -d')),
          step(2, t('Replace the database with the dump'),
            command("docker exec -u node cloudy psql -h /run/cloudy -U cloudy -d postgres -c 'DROP DATABASE cloudy WITH (FORCE)' -c 'CREATE DATABASE cloudy'"),
            command('docker exec -i -u node cloudy psql -h /run/cloudy -U cloudy -d cloudy -1 -q -o /dev/null < cloudy.sql')),
          step(3, t('Restart'), command('docker compose restart'))),
        h('p', { class: 'muted small' }, t('Copied both volumes while Cloudy was stopped? Put both back and start it: nothing else is needed.')))),
  ];
}

// ---------------------------------------------------------------- logs

async function logsPage(ctx, rerender, main) {
  const f = { q: '', level: '', source: '' };
  let follow = true, lastId = 0, timer = null;
  const tbody = h('tbody');
  const countsEl = h('div', { class: 'a-counts' });
  const line = (l) => h('tr', { class: `lv-${l.level}` }, h('td', { class: 'mono nowrap' }, new Date(l.at).toLocaleString(locale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })),
    h('td', {}, h('span', { class: `lv ${l.level}` }, icon(l.level === 'error' ? 'xCircle' : l.level === 'warning' ? 'warning' : 'info'), t(l.level === 'error' ? 'Error' : l.level === 'warning' ? 'Warning' : 'Info'))),
    h('td', { class: 'mono' }, l.source), h('td', { class: 'msg', dir: 'ltr' }, l.message));
  const query = (extra) => new URLSearchParams(Object.entries({ ...f, ...extra }).filter(([, v]) => v)).toString();
  const exportLink = h('a', { class: 'btn', download: '' }, icon('download'), t('Export'));
  // A filter change starts a new list: earlier answers are dropped, and the follow tick waits while it loads (it
  // would ask for lines after 0 and add them all again).
  let seq = 0, reloading = false;
  const load = async (more) => {
    const mine = more ? seq : ++seq;
    if (!more) reloading = true;
    let r;
    try {
      r = await get(`/api/admin/logs?${query(more ? { after: lastId } : {})}`);
    } finally {
      if (!more && mine === seq) reloading = false;
    }
    if (mine !== seq) return;
    const rows = r.lines.slice().reverse().map(line);
    if (more) tbody.prepend(...rows); else tbody.replaceChildren(...rows);
    if (!more && !rows.length) tbody.replaceChildren(h('tr', { class: 'none' }, h('td', { colspan: 4, class: 'muted' }, t('No lines match.'))));
    if (more && rows.length) tbody.querySelector('tr.none')?.remove();
    lastId = r.lines.at(-1)?.id ?? (more ? lastId : 0);
    countsEl.replaceChildren(
      h('span', { class: 'lv error' }, icon('xCircle'), t('{n} errors', { n: r.counts.error })),
      h('span', { class: 'lv warning' }, icon('warning'), t('{n} warnings', { n: r.counts.warning })),
      h('span', { class: 'lv info' }, icon('info'), t('{n} info', { n: r.counts.info })),
      h('small', { class: 'muted' }, t('The last {n} lines since the start · newest first', { n: num(r.counts.error + r.counts.warning + r.counts.info) })));
    exportLink.href = `/api/admin/logs?${query({ format: 'text' })}`;
  };
  const reload = () => load(false).catch(showError);
  const filterChanged = (k) => async (v) => {
    const was = f[k];
    f[k] = v;
    try { await load(false); } catch (e) { if (f[k] === v) f[k] = was; throw e; }
  };
  const tick = () => {
    timer = setTimeout(async () => {
      if (!tbody.isConnected) return; // the page was left
      if (follow && !reloading) await load(true).catch(() => {});
      tick();
    }, 3000);
  };
  await load(false);
  tick();
  let typing;
  return [
    h('div', { class: 'a-toolbar' },
      searchBox(t('Filter messages'), (v) => { f.q = v; clearTimeout(typing); typing = setTimeout(reload, 250); }),
      selectBox(t('Level'), [['', t('All levels')], ['error', t('Errors')], ['warning', t('Warnings')], ['info', t('Info')]], '', filterChanged('level')),
      selectBox(t('Source'), [['', t('All sources')], ...['server', 'security', 'jobs', 'email', 'office', 'thumbnails', 'database'].map((s) => [s, s])], '', filterChanged('source')),
      h('div', { class: 'grow' }),
      h('span', { class: 'a-follow' }, switchControl(true, t('Follow new lines'), (on) => { follow = on; }), t('Follow new lines')),
      exportLink),
    countsEl,
    h('div', { class: 'a-card flush' }, h('div', { class: 'table-wrap' }, h('table', { class: 'data-table a-table logs-table' },
      h('thead', {}, h('tr', {}, h('th', {}, t('Time')), h('th', {}, t('Level')), h('th', {}, t('Source')), h('th', {}, t('Message')))), tbody))),
    h('p', { class: 'a-foot' }, icon('shield'), t('Passwords, tokens, link passwords and file contents are never written to the log, so exports are safe to share. Older lines:'), ' ', h('code', {}, 'docker logs cloudy')),
  ];
}

// ---------------------------------------------------------------- updates

/** Release notes are Markdown: paragraphs, "- " lists, **bold** and `code` (built as elements, never as HTML). */
function notes(md) {
  const inline = (text) => text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter(Boolean).map((part) =>
    part.startsWith('**') ? h('strong', {}, part.slice(2, -2)) : part.startsWith('`') ? h('code', {}, part.slice(1, -1)) : part);
  const out = [];
  for (const block of md.split(/\n\s*\n/)) {
    const lines = block.split('\n');
    if (lines[0].trim().startsWith('- ')) {
      const items = [];
      for (const l of lines) l.trim().startsWith('- ') ? items.push(l.trim().slice(2)) : (items[items.length - 1] += ` ${l.trim()}`);
      out.push(h('ul', {}, items.map((i) => h('li', {}, inline(i)))));
    } else if (/^#+ /.test(lines[0])) out.push(h('h3', {}, inline(lines[0].replace(/^#+ /, ''))), ...(lines.length > 1 ? [h('p', {}, inline(lines.slice(1).join(' ')))] : []));
    else out.push(h('p', {}, inline(lines.map((l) => l.trim()).join(' '))));
  }
  return out;
}

async function updatesPage(ctx, rerender) {
  const u = await get('/api/admin/updates');
  const latest = u.releases?.[0];
  const checkNow = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const r = await post('/api/admin/updates/check');
      toast(r.error ? t('Could not check: {error}', { error: r.error }) : t('Checked'), r.error ? 'error' : 'info');
      rerender();
    } catch (err) { showError(err); btn.disabled = false; }
  };
  const state = !u.check ? status('off', t('Update check is off'))
    : u.upToDate === true ? status('ok', t('Up to date'))
      : u.upToDate === false ? status('warn', t('Version {v} is available', { v: u.latest }))
        : status('off', t('Not checked yet'));
  return [
    h('div', { class: 'a-stats three' },
      stat('hardDrive', t('Installed'), u.installed, t('Running since {when}', { when: when(u.startedAt) })),
      stat('updates', t('Latest release'), u.latest ?? '—', latest ? t('Released {date} · checked {when}', { date: day(latest.date), when: when(u.checkedAt) }) : u.checkedAt ? t('Checked {when}', { when: when(u.checkedAt) }) : t('Not checked yet')),
      h('div', { class: 'a-stat' }, state,
        h('p', { class: 'muted small' }, t('Once a day Cloudy reads the project’s public change log on GitHub. Nothing about your server is sent.')),
        u.error && h('p', { class: 'warn-text small' }, t('Last check failed: {error}', { error: u.error })),
        h('div', { class: 'row' }, h('span', { class: 'a-follow' }, switchControl(u.check, t('Check once a day'), async (on) => { await put('/api/admin/updates', { check: on }); toast(on ? t('Update check on') : t('Update check off')); rerender(); }), t('Check once a day')),
          h('button', { class: 'btn ghost', type: 'button', onclick: checkNow }, icon('restore'), t('Check now'))))),
    h('div', { class: 'a-grid wide-left' },
      latest ? card(h('div', { class: 'a-head-row' }, h('h2', {}, t('What’s new in {v}', { v: latest.version })), h('span', { class: 'muted small' }, day(latest.date)), h('div', { class: 'grow' }),
          h('a', { class: 'a-link', href: 'https://github.com/Fahed-Alhammadi/Cloudy/blob/main/CHANGELOG.md', target: '_blank', rel: 'noopener noreferrer' }, t('All release notes'), icon('external'))),
        h('div', { class: 'a-notes' }, notes(latest.notes)),
        u.releases.length > 1 && h('ul', { class: 'a-older' }, u.releases.slice(1).map((r) => h('li', {}, h('strong', {}, r.version), h('span', { class: 'grow muted' }, firstLine(r.notes)), h('span', { class: 'muted small nowrap' }, day(r.date))))))
        : card(t('Release notes'), h('p', { class: 'muted' }, u.check ? t('They appear here after the first check.') : t('Turn the update check on to see them here.'))),
      card(t('How to update'), h('p', { class: 'muted' }, t('Cloudy never changes your host. Run these in the folder with your docker-compose.yml:')),
        h('ol', { class: 'a-steps' },
          h('li', {}, h('span', { class: 'a-step' }, '1'), h('div', { class: 'grow' }, h('strong', {}, t('Back up first')), h('p', {}, t('The database only moves forward. A backup is the way back.'), ' ', h('a', { href: '/admin/backup' }, t('Backup'))))),
          h('li', {}, h('span', { class: 'a-step' }, '2'), h('div', { class: 'grow' }, h('strong', {}, t('Pull the new image and restart')), command('docker compose pull && docker compose up -d'))),
          h('li', {}, h('span', { class: 'a-step' }, '3'), h('div', { class: 'grow' }, h('strong', {}, t('Check it is back')), h('p', {}, t('This page shows the new version within a minute. Your .env keeps working.'))))),
        h('div', { class: 'notice info' }, icon('info'), h('span', {}, t('To stay on one version, use'), ' ', h('code', {}, `cloudy:${u.installed}`), ' ', t('in place of'), ' ', h('code', {}, ':latest'), '.')))),
  ];
}
const firstLine = (md) => (/\*\*([^*]+)\*\*/.exec(md)?.[1] ?? md.split('\n')[0]).replace(/[.:]\s*$/, '');

// ---------------------------------------------------------------- settings (limits and the update check)

async function settingsPage(ctx, rerender) {
  const [limits, u] = await Promise.all([get('/api/admin/limits'), get('/api/admin/updates')]);
  return [
    h('div', { class: 'a-card' }, limitsCard(limits, ctx, rerender)),
    card(t('Update check'), h('div', { class: 'a-rule' }, h('div', { class: 'grow' }, h('strong', {}, t('Look for a new version once a day')),
      h('small', {}, t('Reads the project’s public change log on GitHub. Turn it off on servers without internet access.'))),
    switchControl(u.check, t('Look for a new version once a day'), async (on) => { await put('/api/admin/updates', { check: on }); toast(on ? t('Update check on') : t('Update check off')); }))),
  ];
}

// ---------------------------------------------------------------- user dialog (create, edit)

const GB = 1024 ** 3;

/** `own`: the administrator's own account, which they can neither disable nor take the administrator role from. */
async function userDialog(user, groups, rerender, own) {
  const isNew = !user;
  const f = {
    id: h('input', { type: 'text', required: true, value: user?.id ?? '', disabled: !isNew, pattern: isNew ? '[A-Za-z0-9][A-Za-z0-9._@\\-]{0,63}' : null, maxlength: 64 }),
    displayName: h('input', { type: 'text', value: user?.displayName ?? '' }),
    email: h('input', { type: 'email', value: user?.email ?? '' }),
    password: h('input', { type: 'password', autocomplete: 'new-password', minlength: 8, required: isNew, placeholder: isNew ? '' : t('Leave empty to keep') }),
    quota: h('input', { type: 'number', min: 0, step: 0.5, value: user?.quotaBytes ? +(user.quotaBytes / GB).toFixed(2) : '', placeholder: t('Unlimited'), title: t('Empty or 0 = unlimited') }),
    isAdmin: h('input', { type: 'checkbox', checked: !!user?.isAdmin, disabled: own }),
    disabled: h('input', { type: 'checkbox', checked: !!user?.disabled, disabled: own }),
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
      user?.twoFactor && h('label', { class: 'check' }, f.resetTwoFactor, t('Reset two-step verification (lost phone)')),
      user?.passkeys > 0 && h('label', { class: 'check' }, f.removePasskeys, t('Remove all passkeys ({n})', { n: user.passkeys })),
      user?.avatar && h('label', { class: 'check' }, f.removeAvatar, t('Remove profile picture')),
      !isNew && h('label', { class: 'check' }, f.disabled, t('Disabled')),
      own && h('p', { class: 'muted small wide' }, t('Administrator and Disabled can’t be changed for your own account.')),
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
      const sensitive = isNew ? madeAdmin : madeAdmin || !!f.password.value || f.resetTwoFactor.checked || f.removePasskeys.checked || newEmail;
      try {
        if (sensitive) {
          let failure = null;
          const confirmed = await withPasswordDialog({
            title: t('Enter your password to confirm'), okLabel: isNew ? t('Create') : t('Save'), label: t('Your own password'),
            intro: h('p', {}, isNew ? t('Creating an administrator needs your own password.')
              : t('Setting someone’s password or email address, resetting their two-step verification, removing their passkeys or making them an administrator needs your own password.')),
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
  /** The buttons stay off while one of them works: a second click sent a second test, or asked for the password again. */
  const busy = async (fn) => {
    const buttons = [...form.querySelectorAll('button')];
    buttons.forEach((b) => { b.disabled = true; });
    try { await fn(); } finally { buttons.forEach((b) => { b.disabled = false; }); }
  };
  /** After "Save and send test": the form is what is stored now, so the next test sends without saving (and asking) again. */
  const stored = async () => {
    mail = await get('/api/admin/mail');
    f.password.value = '';
    f.password.placeholder = mail?.hasPassword ? t('Unchanged') : '';
    for (const k of ['host', 'port', 'security', 'user', 'fromName', 'fromEmail']) if (mail) f[k].value = mail[k] ?? '';
  };
  const form = h('form', { class: 'card form-grid first', onsubmit: (e) => {
    e.preventDefault();
    return busy(async () => {
      try {
        if (!(await save())) return;
        toast(f.host.value.trim() ? t('Email settings saved') : t('Email turned off')); rerender();
      } catch (err) { showError(err); }
    });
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
      h('button', { class: 'btn', type: 'button', onclick: () => busy(async () => {
        const to = await promptDialog(t('Send test email'), t('Send to'), ctx.me.email || '', t('Send'));
        if (!to) return;
        try {
          if (changed()) {
            if (!(await save())) return;
            await stored();
          }
          status.textContent = t('Sending…');
          const r = await post('/api/admin/mail/test', { to });
          status.textContent = t('Test email sent to {to}.', { to: r.to });
          toast(t('Test email sent'));
        } catch (err) { status.textContent = t(err.message); showError(err); }
      }) }, t('Save and send test')),
      h('button', { class: 'btn primary', type: 'submit' }, t('Save'))),
  );
  return form;
}

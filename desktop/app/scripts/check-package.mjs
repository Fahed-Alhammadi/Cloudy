#!/usr/bin/env node
// Installs and opens a packaged Cloudy as a user would, against a throwaway Cloudy server (.github/workflows/desktop.yml,
// jobs check-*). Run it only on a machine without Cloudy: a CI runner or a throwaway test machine.
//   CLOUDY_TEST_URL=http://localhost:8080 CLOUDY_TEST_USER=admin CLOUDY_TEST_PASSWORD=… \
//     node desktop/app/scripts/check-package.mjs --kind windows|deb|appimage|mac --version X.Y.Z --dir DIR [--out FILE]
// DIR holds the packages. Two rounds, each as a new Cloudy user:
//   new      the package is installed, starts, signs in, syncs a file in both directions, shows version X.Y.Z, still runs
//   update   the public version is installed, signs in and syncs; the package is installed over it; then the sign-in,
//            the folder, the settings and the files are still there, it syncs both ways, and it is X.Y.Z
// Only when all of it worked FILE gets the SHA-256 of the packages, taken before anything was opened
// (scripts/github-release.sh publishes no package without it).
// Options: --before DIR      packages of the version before instead of the public ones
//          --signed          Mac: must have a Developer ID signature, notarized and stapled (a release)
//          --apps DIR        Mac: where the app goes (default /Applications)
//          --pictures DIR    where a picture of the window goes when something fails
// Linux needs a display, a session bus with an unlocked keyring, WebKitWebDriver, and sudo for the .deb.
// Mac: its web view cannot be driven, so the sign-in is put into the app's settings file instead of typed.
// Not checked here: the updater's own download (windows-update-test.mjs, README.md "Updates").
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { FEED, appKey, download } from './check-feed.mjs';
import { devTools, webDriver } from './check-window.mjs';
import { checkSignature } from './update-signature.mjs';

const { values: o } = parseArgs({ options: {
  kind: { type: 'string' }, version: { type: 'string' }, dir: { type: 'string' }, out: { type: 'string' }, before: { type: 'string' },
  signed: { type: 'boolean', default: false }, apps: { type: 'string', default: '/Applications' }, pictures: { type: 'string' },
} });
const env = process.env;
const server = { url: env.CLOUDY_TEST_URL, user: env.CLOUDY_TEST_USER, password: env.CLOUDY_TEST_PASSWORD };
if (!o.kind || !/^\d+\.\d+\.\d+$/.test(o.version ?? '') || !o.dir || !server.url || !server.user || !server.password) {
  console.error('usage: CLOUDY_TEST_URL, _USER and _PASSWORD set, check-package.mjs --kind windows|deb|appimage|mac --version X.Y.Z --dir DIR (see the top of this file)');
  process.exit(2);
}

const home = homedir();
const work = mkdtempSync(join(tmpdir(), 'cloudy-check-'));
const logFile = join(work, 'cloudy.log');
const log = openSync(logFile, 'a');
const step = (s) => console.log(`${new Date().toISOString().slice(11, 19)}  ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const need = (ok, what) => { if (!ok) throw new Error(what); };
const sum = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const run = (cmd, ...args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.error || r.status !== 0) throw new Error(`${[cmd, ...args].join(' ')}: ${r.error?.message ?? `exit ${r.status}`}\n${r.stdout ?? ''}${r.stderr ?? ''}`);
  return `${r.stdout}${r.stderr}`;
};

// ---- the four kinds: names, install, start, what they leave

const x64 = process.arch === 'x64';
const kinds = {
  windows: () => {
    const root = join(env.LOCALAPPDATA, 'Cloudy');
    const program = join(root, 'cloudy.exe');
    const ps = (cmd) => run('pwsh', '-NoProfile', '-Command', cmd).trim();
    // Where the installer writes down its folder. The key above it is shared with other apps of the publisher.
    const { publisher } = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8')).bundle;
    const has = (key) => spawnSync('reg', ['query', key], { stdio: 'ignore' }).status === 0;
    const note = `HKCU\\Software\\${publisher}\\Cloudy`;
    return {
      program,
      names: (v) => [`Cloudy_${v}_x64-setup.exe`],
      platform: 'windows-x86_64-nsis',
      // Silent. Over a running Cloudy the installer ends it first, so the update round leaves it running.
      install: ([file]) => { run(file, '/S'); need(existsSync(program), 'the installer left no cloudy.exe'); },
      installsOverRunning: true,
      version: () => ps(`(Get-Item '${program}').VersionInfo.ProductVersion`),
      pids: () => ps(`(Get-Process cloudy -ErrorAction SilentlyContinue | Where-Object Path -eq '${program}').Id -join ' '`).split(' ').filter(Boolean).map(Number),
      kill: (pid) => spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }),
      uninstall: async () => {
        const un = join(root, 'uninstall.exe');
        const noted = has(note);
        if (existsSync(un)) run(un, '/S');
        for (let i = 0; i < 30 && existsSync(program); i++) await sleep(1000); // it goes on after its first process ended
        need(!existsSync(program), 'the uninstaller left cloudy.exe');
        spawnSync('reg', ['delete', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'Cloudy', '/f'], { stdio: 'ignore' });
        need(noted, `the installer wrote no ${note}: this check looks at the wrong key`);
        for (let i = 0; i < 30 && has(note); i++) await sleep(1000); // removed after cloudy.exe (hooks.nsh)
        need(!has(note), `the uninstaller left ${note}`);
      },
      // Its name there: secrets.rs. On Linux the keyring is the throwaway desktop's own (check-desktop.sh).
      forget: (id) => spawnSync('cmdkey', [`/delete:${id}.io.cloudy.desktop`], { stdio: 'ignore' }),
      leaves: [root, join(env.LOCALAPPDATA, 'io.cloudy.desktop'), join(env.APPDATA, 'Cloudy'), join(env.APPDATA, 'io.cloudy.desktop'), join(home, 'Cloudy')],
      window: async (start) => {
        const port = 9222;
        // In CI the workflow sets the port in the registry: Cloudy has administrator rights there, WebView2 then ignores this
        // variable, and with the variable there it does not look into the registry either.
        const args = env.CI ? {} : { WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` };
        start(args);
        return devTools(port, 10).catch(() => { start(args); return devTools(port, 60); });
      },
    };
  },
  deb: () => ({
    ...linux('/usr/bin/cloudy'),
    names: (v) => [`Cloudy_${v}_${x64 ? 'amd64' : 'arm64'}.deb`],
    platform: `linux-${x64 ? 'x86_64' : 'aarch64'}-deb`,
    install: ([file]) => run('sudo', 'apt-get', 'install', '-y', file),
    update: ([file]) => run('sudo', 'dpkg', '-i', file), // what the updater runs: it brings no new packages along
    version: () => run('dpkg-query', '-W', '-f', '${Version}', 'cloudy').trim(),
    uninstall: async () => { run('sudo', 'apt-get', 'remove', '-y', 'cloudy'); need(!existsSync('/usr/bin/cloudy'), 'the package left /usr/bin/cloudy'); },
  }),
  appimage: () => {
    const program = join(work, 'Cloudy.AppImage');
    return {
      ...linux(program),
      names: (v) => [`Cloudy_${v}_${x64 ? 'amd64' : 'aarch64'}.AppImage`],
      platform: `linux-${x64 ? 'x86_64' : 'aarch64'}-appimage`,
      // Over the old file, by a rename: the update does the same.
      install: ([file]) => { copyFileSync(file, `${program}.new`); chmodSync(`${program}.new`, 0o755); renameSync(`${program}.new`, program); },
      version: () => null, // only the window knows it
      uninstall: async () => rmSync(program, { force: true }),
    };
  },
  mac: () => {
    const app = join(o.apps, 'Cloudy.app');
    const program = join(app, 'Contents', 'MacOS', 'cloudy');
    const plist = (key) => run('/usr/libexec/PlistBuddy', '-c', `Print :${key}`, join(app, 'Contents', 'Info.plist')).trim();
    // Own data and home folders also in CI: the app never looks into the real ones.
    const data = join(work, 'data');
    const place = join(work, 'home');
    let team = null;
    let stapled = false; // the app itself holds Apple's ticket: in the update file; in the dmg the dmg holds it
    const looks = () => {
      const id = plist('CFBundleIdentifier');
      need(id === 'io.cloudy.desktop' || !env.CI, `the app is ${id}`);
      need(id !== 'io.cloudy.desktop' || env.CI, 'this is the real Cloudy: it is opened only on a CI runner, never on a Mac somebody uses');
      run('codesign', '--verify', '--deep', '--strict', app);
    };
    return {
      program, data, place,
      names: (v) => [`Cloudy-${v}-mac.dmg`, `Cloudy-${v}-mac.app.tar.gz`],
      platform: 'darwin-aarch64-app',
      // A new install comes from the dmg, an update from the .app.tar.gz, as for users.
      install: ([dmg]) => {
        stapled = false;
        const at = join(work, 'dmg');
        run('hdiutil', 'attach', '-nobrowse', '-readonly', '-mountpoint', at, dmg);
        try {
          need(readlinkSync(join(at, 'Applications')) === '/Applications', 'the dmg has no link to Applications');
          run('ditto', join(at, 'Cloudy.app'), app);
        } finally { spawnSync('hdiutil', ['detach', '-force', at], { stdio: 'ignore' }); }
        looks();
        if (o.signed) { run('xcrun', 'stapler', 'validate', dmg); run('spctl', '--assess', '--type', 'open', '--context', 'context:primary-signature', '-vv', dmg); }
      },
      unpack: (file) => {
        stapled = true;
        const to = mkdtempSync(join(work, 'unpack-'));
        run('tar', '-xzf', file, '-C', to);
        rmSync(app, { recursive: true, force: true });
        run('ditto', join(to, 'Cloudy.app'), app);
        looks();
      },
      // The version before says who signs Cloudy; another team would lose the Keychain items and Gatekeeper's trust.
      teamOf: () => /^TeamIdentifier=(.+)$/m.exec(run('codesign', '-dvv', app))?.[1],
      setTeam: (t) => { team = t; },
      signature: () => {
        if (!o.signed) { step('signature: valid; not a release, so not notarized'); return; }
        const about = run('codesign', '-dvv', app);
        need(/^Authority=Developer ID Application: /m.test(about) && /flags=\S*runtime/.test(about) && /^Timestamp=/m.test(about), `not a Developer ID signature with the hardened runtime and a timestamp:\n${about}`);
        need(!team || about.includes(`TeamIdentifier=${team}\n`), `not signed by the team of the version before (${team})`);
        if (stapled) run('xcrun', 'stapler', 'validate', app);
        const gate = run('spctl', '--assess', '--type', 'execute', '-vv', app);
        need(gate.includes('source=Notarized Developer ID'), `Gatekeeper: ${gate}`);
        step(`signature: Developer ID, notarized, ticket on the ${stapled ? 'app' : 'dmg'}`);
      },
      version: () => plist('CFBundleShortVersionString'),
      start: () => run('open', '-n', '--stdout', logFile, '--stderr', logFile, '--env', `CLOUDY_USER_DATA=${data}`, '--env', `CLOUDY_HOME=${place}`, app),
      pids: () => execFileSync('ps', ['-axo', 'pid=,comm='], { encoding: 'utf8' }).split('\n').filter((l) => l.trim().replace(/^\d+ +/, '') === program).map((l) => parseInt(l, 10)),
      kill: (pid, hard) => { try { process.kill(pid, hard ? 'SIGKILL' : 'SIGTERM'); } catch {} },
      uninstall: async () => {
        spawnSync('pluginkit', ['-r', join(app, 'Contents', 'PlugIns', 'CloudyFinder.appex')], { stdio: 'ignore' });
        rmSync(app, { recursive: true, force: true });
      },
      leaves: [app, data, place],
    };
  },
};

function linux(program) {
  const at = (name, ...rest) => join(env[name] || join(home, ...rest));
  const share = at('XDG_DATA_HOME', '.local', 'share');
  const config = at('XDG_CONFIG_HOME', '.config');
  return {
    program,
    // By name: an AppImage runs from where it unpacked itself.
    pids: () => readdirSync('/proc').filter((p) => /^\d+$/.test(p)).filter((p) => {
      try { return readFileSync(`/proc/${p}/comm`, 'utf8') === 'cloudy\n' && !/^State:\s+Z/m.test(readFileSync(`/proc/${p}/status`, 'utf8')); } catch { return false; }
    }).map(Number),
    kill: (pid, hard) => { try { process.kill(pid, hard ? 'SIGKILL' : 'SIGTERM'); } catch {} },
    leaves: [program, join(share, 'io.cloudy.desktop'), join(config, 'Cloudy'), join(config, 'autostart', 'Cloudy.desktop'), join(at('XDG_CACHE_HOME', '.cache'), 'io.cloudy.desktop'), join(home, 'Cloudy')],
    window: (start) => webDriver({ program, env, port: 4455, log, showAgain: () => start({}) }),
  };
}

need(kinds[o.kind], `--kind ${o.kind}?`);
const app = kinds[o.kind]();
const start = app.start ?? ((extra) => spawn(app.program, [], { env: { ...env, ...extra }, stdio: ['ignore', log, log], detached: true }).on('error', (e) => step(`start: ${e.message}`)).unref());

// ---- waiting and looking

let pid = null; // of the Cloudy that must keep running
const running = () => { need(app.pids().includes(pid), 'Cloudy stopped running'); };
/** Waits until `f` gives something; ends at once when Cloudy is gone. */
async function until(what, seconds, f) {
  for (const end = Date.now() + seconds * 1000; ;) {
    const v = await f();
    if (v) return v;
    if (pid) running();
    need(Date.now() < end, `after ${seconds} s still not: ${what}`);
    await sleep(500);
  }
}
const started = async () => { pid = await until('Cloudy runs', 60, () => app.pids()[0]); };

async function stop() {
  pid = null;
  for (const hard of [false, true]) {
    for (const p of app.pids()) app.kill(p, hard);
    for (let i = 0; i < 20 && app.pids().length; i++) await sleep(500);
  }
  need(!app.pids().length, 'Cloudy could not be stopped');
}

let win = null;
async function openWindow() {
  win = await app.window(start);
  await started();
}
async function closeWindow() { const w = win; win = null; await w?.close(); }

const js = JSON.stringify;
const fill = (name, value) => until(`a field "${name}"`, 60, () => win.run(`(() => { const i = document.querySelector('input[name=${name}]'); if (!i) return false; i.value = ${js(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`));
const press = (text) => until(`a button "${text}"`, 60, () => win.run(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === ${js(text)} && !x.disabled && x.getClientRects().length); b?.click(); return !!b; })()`));
const call = (name, ...args) => win.run(`await window.cloudy.call(${[name, ...args].map(js).join(', ')})`);
const account = async () => (await call('state')).accounts[0];

// ---- the server's side

async function api(token, method, path, body) {
  const r = await fetch(new URL(path, server.url), { method, headers: { 'X-Cloudy-Request': '1', 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: body && js(body), signal: AbortSignal.timeout(30_000) });
  need(r.ok, `server: ${method} ${path.split('?')[0]}: HTTP ${r.status} ${r.ok ? '' : (await r.text()).slice(0, 200)}`);
  return r;
}
const signIn = async (user, password) => (await api(null, 'POST', '/api/auth/token', { user, password, deviceName: 'package check' })).json();

/** A new user on the server, with what a round needs to look at its files. */
async function newUser(round) {
  const { token: admin } = await signIn(server.user, server.password);
  const id = `check-${round}-${randomBytes(3).toString('hex')}`;
  const password = randomBytes(12).toString('hex');
  await api(admin, 'POST', '/api/admin/users', { id, password });
  await api(admin, 'POST', '/api/auth/revoke');
  const { token, user } = await signIn(id, password);
  return {
    id, password, token, rootId: user.rootId, files: new Map(),
    list: async () => (await (await api(token, 'GET', `/api/nodes/${user.rootId}`)).json()).children,
    read: async (node) => (await api(token, 'GET', `/api/nodes/${node}/download`)).text(),
    add: (name, content) => api(token, 'POST', `/api/nodes/${user.rootId}/files`, { name, content }),
  };
}

/** One new file in each direction; then both sides hold exactly the files of this round. */
async function syncs(user, folder, label) {
  const [up, down] = [`from this computer, ${label}.txt`, `from the server, ${label}.txt`];
  for (const name of [up, down]) user.files.set(name, `${name} ${randomBytes(8).toString('hex')}\n`);
  writeFileSync(join(folder, up), user.files.get(up));
  await until(`"${up}" is on the server`, 120, async () => {
    const node = (await user.list()).find((n) => n.name === up);
    return node && (await user.read(node.id)) === user.files.get(up);
  });
  await user.add(down, user.files.get(down));
  await until(`"${down}" is on this computer`, 120, () => existsSync(join(folder, down)) && readFileSync(join(folder, down), 'utf8') === user.files.get(down));
  const want = [...user.files.keys()].sort().join(' | ');
  need((await user.list()).map((n) => n.name).sort().join(' | ') === want, 'the server holds other files than expected');
  need(readdirSync(folder).filter((n) => !n.startsWith('.')).sort().join(' | ') === want, `this computer holds other files than expected: ${readdirSync(folder)}`);
  for (const [name, text] of user.files) need(readFileSync(join(folder, name), 'utf8') === text, `"${name}" changed`);
  step(`${label}: a file went up, a file came down`);
}

// ---- signing in

const accounts = []; // their ids: each has an entry in the system's secret store

/** Through the window, as a user does. Returns the account as the app shows it. */
async function signInByHand(user) {
  await fill('server', server.url);
  await press('Continue');
  await fill('user', user.id);
  await fill('password', user.password);
  await press('Sign in');
  await press('Start syncing');
  const a = await until('signed in and up to date', 120, async () => {
    const a = await account();
    return a?.signedIn && a.configured && a.statusText === 'Up to date' && a;
  });
  need(!a.sessionOnly, 'the sign-in is kept only until Cloudy quits (no keyring?)');
  need(a.folder === join(home, 'Cloudy', user.id), `the folder is ${a.folder}`);
  accounts.push(a.id);
  step(`signed in as ${user.id}, folder ${a.folder}`);
  return a;
}

/** Mac: the same settings the app writes itself, with the sign-in in them. */
function signInByFile(user) {
  const folder = join(app.place, 'Cloudy', user.id);
  for (const d of [folder, app.data]) mkdirSync(d, { recursive: true });
  const token = Buffer.from(user.token).toString('base64');
  writeFileSync(join(app.data, 'settings.json'), js({ version: 2, openAtLogin: false, autoUpdate: false, theme: 'dark',
    accounts: [{ id: randomBytes(6).toString('hex'), server: server.url, user: user.id, token, tokenEncrypted: false, rootId: user.rootId, folder, excluded: [], paused: false }] }), { mode: 0o600 });
  return folder;
}
const settings = () => JSON.parse(readFileSync(join(app.data, 'settings.json'), 'utf8'));

// ---- the rounds

/** The version the window shows, and the texts that come with the package. */
async function showsVersion(version) {
  need((await call('state')).version === version, `the app says it is ${(await call('state')).version}, not ${version}`);
  await win.run(`document.querySelector('[data-key="nav:settings"]').click()`);
  await until(`Settings shows "Version ${version}"`, 30, () => win.run(`document.body.innerText.includes(${js(`Version ${version}`)})`));
  need((await call('legalText', 'license')).includes('MIT License'), 'About has no license text');
  step(`the window shows Version ${version}`);
}
const isVersion = (v) => { const is = app.version(); need(is === null || is === v || is === `${v}.0`, `installed: ${is}, expected ${v}`); };

async function newInstall(files) {
  const user = await newUser('new');
  app.install(files);
  isVersion(o.version);
  app.signature?.();
  const program = sum(app.program);
  step(`${o.version} installed`);
  const since = Date.now();
  if (app.window) {
    await openWindow();
    await syncs(user, (await signInByHand(user)).folder, 'new install');
    await showsVersion(o.version);
  } else {
    const folder = signInByFile(user);
    start({});
    await started();
    await syncs(user, folder, 'new install');
  }
  await sleep(Math.max(0, 30_000 - (Date.now() - since)));
  running();
  step('still running after 30 s');
  await closeWindow();
  await stop();
  await app.uninstall();
  return program;
}

async function updateInstall(files, old, program) {
  const user = await newUser('update');
  if (app.unpack) app.unpack(old.files[0]); else app.install(old.files);
  isVersion(old.version);
  if (app.teamOf) app.setTeam(app.teamOf());
  step(`version before: ${old.version} installed`);
  let folder;
  let id;
  if (app.window) {
    await openWindow();
    ({ folder, id } = await signInByHand(user));
    await call('setTheme', 'dark');
    await syncs(user, folder, 'version before');
    await closeWindow();
  } else {
    folder = signInByFile(user);
    start({});
    await started();
    await syncs(user, folder, 'version before');
  }
  if (!app.installsOverRunning) await stop();
  pid = null;

  if (app.unpack) app.unpack(files[1]); else (app.update ?? app.install)(files);
  isVersion(o.version);
  app.signature?.();
  need(sum(app.program) === program, 'the update left another program than a new install');
  need(!app.pids().length, 'the version before still runs');
  step(`${o.version} installed over ${old.version}`);

  // First as a user starts it, without anything that drives the window: signed in, it only syncs.
  start({});
  await started();
  await syncs(user, folder, 'after the update');
  if (app.window) {
    await stop();
    await openWindow();
    const a = await until('up to date', 120, async () => { const a = await account(); return a?.statusText === 'Up to date' && a; });
    need(a.id === id && a.signedIn && !a.sessionOnly && a.user === user.id && a.folder === folder, `the account changed: ${js({ ...a, activity: undefined })}`);
    need((await call('state')).theme === 'dark', 'the settings are gone');
    need(a.conflicts === 0 && a.problems.length === 0, 'the app lists conflicts or problems');
    await showsVersion(o.version);
    await closeWindow();
  } else {
    const s = settings();
    need(s.accounts.length === 1 && s.accounts[0].user === user.id && s.accounts[0].folder === folder && s.accounts[0].token && s.theme === 'dark', 'the settings changed');
  }
  step('sign-in, folder, settings and files are still there');
  await stop();
  await app.uninstall();
}

/** The version before: from --before, else the public release, checked with the key installed apps trust. */
async function versionBefore() {
  if (o.before) {
    const dir = resolve(o.before);
    const version = /(\d+\.\d+\.\d+)/.exec(readdirSync(dir).find((f) => /^Cloudy[-_]/.test(f)) ?? '')?.[1];
    need(version, `no Cloudy package in ${dir}`);
    return { version, files: [join(dir, app.names(version).at(-1))] };
  }
  const feed = JSON.parse(await download(FEED));
  const newer = feed.version.localeCompare(o.version, 'en', { numeric: true }) > 0;
  need(!newer, `the public version ${feed.version} is newer than ${o.version}`);
  const { url, signature } = feed.platforms[app.platform];
  const data = await download(url);
  checkSignature({ data, signature, pubkey: appKey(), version: feed.version });
  const file = join(work, app.names(feed.version).at(-1));
  writeFileSync(file, data);
  return { version: feed.version, files: [file] };
}

const clean = () => { for (const p of app.leaves) rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); };

let mine = false; // from here on what is installed is ours to remove
let ok = false;
try {
  const there = app.leaves.filter(existsSync);
  need(!there.length && !app.pids().length, `Cloudy is installed or has data here: ${there.join(', ') || 'it runs'}. Not touching it.`);
  const files = app.names(o.version).map((n) => join(resolve(o.dir), n));
  for (const f of files) need(existsSync(f), `${f} is missing`);
  const sums = files.map((f) => `${sum(f)}  ${f.split(/[\\/]/).at(-1)}\n`).join('');
  const old = await versionBefore();
  mine = true;
  const program = await newInstall(files);
  clean();
  await updateInstall(files, old, program);
  clean();
  if (o.out) writeFileSync(o.out, sums);
  process.stdout.write(sums);
  ok = true;
} catch (e) {
  console.error(`::error::${o.kind} ${o.version}: ${e.message.split('\n')[0]}`);
  console.error(e.stack);
  if (win && o.pictures) await win.picture(join(o.pictures, `${o.kind}.png`)).catch(() => {});
  if (win) console.error('the window says:', await win.run('document.body.innerText').catch((x) => x.message));
  console.error(`--- what Cloudy wrote\n${readFileSync(logFile, 'utf8').slice(-8000)}`);
} finally {
  try {
    await closeWindow().catch(() => {});
    if (mine) {
      await stop();
      for (const id of accounts) app.forget?.(id);
      if (!ok) await app.uninstall().catch((e) => console.error(e.message));
      clean();
    }
    rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  } catch (e) { console.error(`left behind: ${e.message}`); }
  step(ok ? 'PASSED' : 'FAILED');
  process.exit(ok ? 0 : 1);
}

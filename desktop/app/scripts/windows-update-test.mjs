// Updater test on the Windows test VM (claude-win-vm): installs an older Cloudy from its GitHub release, signs in,
// lets it find and download the newest release by itself, presses "Restart and update" and checks that the new
// version comes back signed in and still uploads. Then it removes everything it made.
//
// Needs the VM's GUI helper (C:\tools\gui-helper) and Playwright (C:\tools\playwright), and a Cloudy server the VM
// can reach (tunnelled from the Linux VM). Run it over SSH, from the project copy:
//   node desktop\app\scripts\windows-update-test.mjs --from 3.0.4 --server http://127.0.0.1:18086 --user admin --password-file C:\work\Cloudy\_vm\testpw
// Options: --port 9222 (WebView DevTools, 127.0.0.1 only), --keep (leave the install for a look; clean up by hand).
// It refuses to run next to an existing Cloudy install or another session's C:\work\_gui.lock.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { attach, pageOf } from 'file:///C:/tools/playwright/webview.mjs';

const { values: o } = parseArgs({ options: {
  from: { type: 'string' }, server: { type: 'string' }, user: { type: 'string' }, 'password-file': { type: 'string' },
  port: { type: 'string', default: '9222' }, keep: { type: 'boolean', default: false },
} });
for (const k of ['from', 'server', 'user', 'password-file']) if (!o[k]) throw new Error(`--${k} is needed (see the top of this file)`);

const REPO = 'https://github.com/Fahed-Alhammadi/Cloudy/releases';
const port = Number(o.port);
const env = process.env;
const exe = join(env.LOCALAPPDATA, 'Cloudy', 'cloudy.exe');
const leftovers = [join(env.LOCALAPPDATA, 'io.cloudy.desktop'), join(env.APPDATA, 'Cloudy'), join(env.APPDATA, 'io.cloudy.desktop'), join(env.USERPROFILE, 'Cloudy')];
const vm = 'C:\\work\\Cloudy\\_vm';
const shots = join(vm, 'shots');
const lock = 'C:\\work\\_gui.lock';
mkdirSync(shots, { recursive: true });

const step = (s) => console.log(`${new Date().toISOString().slice(11, 19)}  ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Runs PowerShell in the signed-in desktop session (the GUI helper) and returns its output.
const desk = (script, timeout = 120) => execFileSync('pwsh', ['-NoProfile', '-File', 'C:\\tools\\gui-helper\\gui.ps1', '-Timeout', String(timeout)],
  { input: script, encoding: 'utf8' }).trim();
const ps = (cmd) => execFileSync('pwsh', ['-NoProfile', '-Command', cmd], { encoding: 'utf8' }).trim();
// Starts Cloudy in the desktop with its WebView DevTools port. A signed-in Cloudy starts in the tray without a window,
// so without its WebView and port: starting cloudy.exe once more (it hands that to the running app and quits) opens it.
async function startWithPort() {
  const id = Number(desk(`(Start-GuiApp -Path '${exe}' -WebViewDebugPort ${port}).Pid`));
  try { return { id, browser: await attach(port, { timeout: 8_000 }) }; } catch {}
  desk(`(Start-GuiApp -Path '${exe}').Pid`);
  return { id, browser: await attach(port) };
}

// ---- refuse to touch anything that isn't ours
if (existsSync(exe) || leftovers.some(existsSync)) throw new Error(`Cloudy is installed or has data here already (${[exe, ...leftovers].filter(existsSync).join(', ')}): not touching it.`);
if (existsSync(lock)) throw new Error(`${lock} exists: another GUI test runs (${readFileSync(lock, 'utf8').trim()}).`);
writeFileSync(lock, `Cloudy: windows-update-test.mjs, pid ${process.pid}`);

let pid = null;
let ok = false;
try {
  const latest = await (await fetch(`${REPO}/latest/download/latest.json`)).json();
  const to = latest.version;
  step(`update ${o.from} -> ${to} (newest release)`);
  if (to === o.from) throw new Error(`--from ${o.from} is already the newest release: nothing to update to.`);

  // ---- install the old version, silently, like a user who never touched the defaults
  const setup = join(vm, `Cloudy_${o.from}_x64-setup.exe`);
  if (!existsSync(setup)) {
    const r = await fetch(`${REPO}/download/desktop-${o.from}/Cloudy_${o.from}_x64-setup.exe`);
    if (!r.ok) throw new Error(`download of ${o.from} failed: HTTP ${r.status}`);
    writeFileSync(setup, Buffer.from(await r.arrayBuffer()));
  }
  const inst = spawnSync(setup, ['/S'], { stdio: 'inherit' });
  if (inst.status !== 0 || !existsSync(exe)) throw new Error(`installer of ${o.from} failed (exit ${inst.status})`);
  step(`installed ${ps(`(Get-Item '${exe}').VersionInfo.ProductVersion`)}`);

  // ---- start it in the desktop with its DevTools port, sign in through the window
  let { id: started, browser } = await startWithPort();
  pid = started;
  let page = await pageOf(browser, (p) => !p.url().includes('flyout'));
  await page.getByLabel('Server address').fill(o.server);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('input[name=user]').fill(o.user);
  await page.locator('input[name=password]').fill(readFileSync(o['password-file'], 'utf8').trim());
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('button', { name: 'Start syncing' }).click({ timeout: 30_000 });
  await page.getByText('Up to date').first().waitFor({ timeout: 300_000 });
  step('signed in, first sync done');

  // ---- the app looks for the new version by itself and downloads it
  await page.locator('[data-key="nav:settings"]').click();
  const ready = page.getByText(/^Cloudy \S+ is ready to install$/);
  await ready.waitFor({ timeout: 300_000 });
  const offered = await ready.textContent();
  if (!offered.includes(` ${to} `)) throw new Error(`the app offers "${offered}", expected ${to} (a release came out during the test?)`);
  await page.screenshot({ path: join(shots, `update-1-ready-${o.from}.png`) });
  step(`${to} downloaded and ready`);
  await page.getByRole('button', { name: 'Restart and update' }).click();
  await browser.close().catch(() => {});

  // ---- the new version starts by itself
  const start = Date.now();
  let newPid = null;
  while (Date.now() - start < 120_000) {
    const ids = ps(`(Get-Process cloudy -ErrorAction SilentlyContinue).Id -join ','`).split(',').filter(Boolean).map(Number);
    newPid = ids.find((id) => id !== pid) ?? null;
    if (newPid && ps(`(Get-Item '${exe}').VersionInfo.ProductVersion`).startsWith(to)) break;
    await sleep(1000);
  }
  if (!newPid) throw new Error(`no new Cloudy process within 120 s (old pid ${pid} ${ps(`[bool](Get-Process -Id ${pid} -ErrorAction SilentlyContinue)`)})`);
  pid = newPid;
  const version = ps(`(Get-Item '${exe}').VersionInfo.ProductVersion`);
  step(`restarted as pid ${pid} after ${Math.round((Date.now() - start) / 1000)} s, cloudy.exe is ${version}`);
  if (!version.startsWith(to)) throw new Error(`cloudy.exe is ${version}, expected ${to}`);

  // ---- the app the updater started is still signed in and syncing: a new file reaches the server
  const name = `after-update-${Date.now()}.txt`;
  const folder = join(env.USERPROFILE, 'Cloudy', o.user);
  writeFileSync(join(folder, name), `written after the update to ${to}\n`);
  const api = (path, init = {}) => fetch(new URL(path, o.server), { ...init, headers: { 'X-Cloudy-Request': '1', ...init.headers } });
  const { token } = await (await api('/api/auth/token', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user: o.user, password: readFileSync(o['password-file'], 'utf8').trim(), deviceName: 'windows-update-test' }) })).json();
  const auth = { Authorization: `Bearer ${token}` };
  let found = false;
  for (let i = 0; i < 60 && !found; i++) {
    found = (await (await api(`/api/search?q=${encodeURIComponent(name)}`, { headers: auth })).json()).some((n) => n.name === name);
    if (!found) await sleep(1000);
  }
  await api('/api/auth/revoke', { method: 'POST', headers: auth });
  if (!found) throw new Error(`${name} did not reach the server within 60 s after the update`);
  rmSync(join(folder, name));
  step(`${to}: the restarted app is signed in and uploaded a new file`);

  // ---- the updater starts the app without the DevTools port: start it once more with it, to look at the window
  spawnSync('taskkill', ['/PID', String(pid), '/F'], { stdio: 'ignore' });
  await sleep(2000);
  ({ id: started, browser } = await startWithPort());
  pid = started;
  page = await pageOf(browser, (p) => !p.url().includes('flyout'));
  await page.locator('[data-key="nav:settings"]').click();
  await page.getByText(`Version ${to}`).first().waitFor({ timeout: 60_000 });
  await page.screenshot({ path: join(shots, `update-2-after-${to}.png`) });
  step(`${to}: Settings shows Version ${to}`);
  await browser.close().catch(() => {});
  ok = true;
} finally {
  if (o.keep) step('--keep: Cloudy stays installed; clean up by hand');
  else {
    // ---- leave nothing behind: app, data, sync folder, saved sign-in
    if (pid) spawnSync('taskkill', ['/PID', String(pid), '/F'], { stdio: 'ignore' });
    const un = join(env.LOCALAPPDATA, 'Cloudy', 'uninstall.exe');
    if (existsSync(un)) spawnSync(un, ['/S'], { stdio: 'ignore' });
    await sleep(5000);
    for (const p of leftovers) rmSync(p, { recursive: true, force: true });
    // An SSH session can't see Credential Manager: the desktop session removes Cloudy's saved sign-in.
    desk(`cmdkey /list | Select-String 'Target:' | ForEach-Object { ($_ -replace '.*target=', '').Trim() } | Where-Object { $_ -like '*.io.cloudy.desktop' } | ForEach-Object { cmdkey /delete:$_ | Out-Null }`);
    const left = [exe, ...leftovers].filter(existsSync);
    step(left.length ? `left behind: ${left.join(', ')}` : 'cleaned up: app, data, sync folder and saved sign-in removed');
  }
  rmSync(lock, { force: true });
  step(ok ? 'PASSED' : 'FAILED');
  process.exitCode = ok ? 0 : 1;
}

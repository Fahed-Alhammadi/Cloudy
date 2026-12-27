// Screenshots of the desktop app for the README and the website, taken on the Windows test VM (claude-win-vm):
// installs the newest release, signs in to a throwaway server with the fictional demo account (ios/appstore/seed.py),
// waits for the first sync, and photographs the window's pages and the tray menu in the light theme. Then it removes everything it made.
//
// Same needs as windows-update-test.mjs: the VM's GUI helper and Playwright, and a server tunnelled to the VM.
//   node desktop\app\scripts\windows-screenshots.mjs --server http://localhost:18096 --user sarah --password-file C:\work\Cloudy\_vm\pics-pw
// The pictures land in C:\work\Cloudy\_vm\shots\desktop-*.png; copy the good ones into Website/screenshots/desktop/.
// Never point it at a real server or account.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { attach, pageOf } from 'file:///C:/tools/playwright/webview.mjs';

const { values: o } = parseArgs({ options: {
  server: { type: 'string' }, user: { type: 'string' }, 'password-file': { type: 'string' },
  port: { type: 'string', default: '9222' }, width: { type: 'string', default: '1100' }, height: { type: 'string', default: '760' },
} });
for (const k of ['server', 'user', 'password-file']) if (!o[k]) throw new Error(`--${k} is needed (see the top of this file)`);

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
const desk = (script, timeout = 120) => execFileSync('pwsh', ['-NoProfile', '-File', 'C:\\tools\\gui-helper\\gui.ps1', '-Timeout', String(timeout)],
  { input: script, encoding: 'utf8' }).trim();
const ps = (cmd) => execFileSync('pwsh', ['-NoProfile', '-Command', cmd], { encoding: 'utf8' }).trim();
async function startWithPort() {
  const id = Number(desk(`(Start-GuiApp -Path '${exe}' -WebViewDebugPort ${port}).Pid`));
  try { return { id, browser: await attach(port, { timeout: 8_000 }) }; } catch {}
  desk(`(Start-GuiApp -Path '${exe}').Pid`);
  return { id, browser: await attach(port) };
}

if (existsSync(exe) || leftovers.some(existsSync)) throw new Error(`Cloudy is installed or has data here already (${[exe, ...leftovers].filter(existsSync).join(', ')}): not touching it.`);
if (existsSync(lock)) throw new Error(`${lock} exists: another GUI test runs (${readFileSync(lock, 'utf8').trim()}).`);
writeFileSync(lock, `Cloudy: windows-screenshots.mjs, pid ${process.pid}`);

let pid = null;
let ok = false;
try {
  const version = (await (await fetch(`${REPO}/latest/download/latest.json`)).json()).version;
  const setup = join(vm, `Cloudy_${version}_x64-setup.exe`);
  if (!existsSync(setup)) {
    const r = await fetch(`${REPO}/download/desktop-${version}/Cloudy_${version}_x64-setup.exe`);
    if (!r.ok) throw new Error(`download of ${version} failed: HTTP ${r.status}`);
    writeFileSync(setup, Buffer.from(await r.arrayBuffer()));
  }
  const inst = spawnSync(setup, ['/S'], { stdio: 'inherit' });
  if (inst.status !== 0 || !existsSync(exe)) throw new Error(`installer of ${version} failed (exit ${inst.status})`);
  step(`installed ${version}`);

  const started = await startWithPort();
  pid = started.id;
  const browser = started.browser;
  const page = await pageOf(browser, (p) => !p.url().includes('flyout'));
  await page.getByLabel('Server address').fill(o.server);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('input[name=user]').fill(o.user);
  await page.locator('input[name=password]').fill(readFileSync(o['password-file'], 'utf8').trim());
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('button', { name: 'Start syncing' }).click({ timeout: 30_000 });
  await page.getByText('Up to date').first().waitFor({ timeout: 300_000 });
  step('signed in, first sync done');

  // The light theme, and the window drawn at twice the pixels so that the pictures stay sharp.
  await page.locator('[data-key="nav:settings"]').click();
  await page.locator('[data-key="theme:light"]').check();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: Number(o.width), height: Number(o.height), deviceScaleFactor: 2, mobile: false });
  const shoot = async (name) => {
    await page.evaluate(() => document.fonts.ready);
    await sleep(1500);
    // Straight from DevTools: Playwright's own screenshot ignores the emulated pixel ratio on an attached WebView.
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(shots, `desktop-${name}.png`), Buffer.from(data, 'base64'));
    step(`took desktop-${name}.png`);
  };

  await page.locator('[data-key="nav:overview"]').click();
  await page.getByText('Everything is up to date').first().waitFor({ timeout: 120_000 });
  await shoot('overview');
  await page.locator('[data-key="nav:settings"]').click();
  await page.locator('[data-key="tab:sync"]').click();
  await shoot('settings-sync');
  await page.locator('[data-key="tab:general"]').click();
  await shoot('settings-general');
  for (const name of ['folders', 'activity', 'transfers']) {
    const nav = page.locator(`[data-key="nav:${name}"]`);
    if (await nav.count()) { await nav.click(); await shoot(name); }
  }
  await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});

  // The menu at the tray icon: a real click on the icon (on the taskbar or among the hidden icons) opens it.
  // Windows may close the hidden icons again before the click: a few tries. (The helper counts an exception as a failure
  // even when the script catches it, so the elements are looked for without Find-GuiElement.)
  desk(`$root = [Windows.Automation.AutomationElement]::RootElement
$all = [Windows.Automation.Condition]::TrueCondition
function Named($in, $name) {
  foreach ($e in $in.FindAll('Descendants', $all)) {
    if ($e.Current.Name -like $name -and $e.Current.BoundingRectangle.Width -gt 0) { return $e }
  }
}
foreach ($try in 1..5) {
  $bars = @($root.FindAll('Children', $all))
  $bar = $bars | Where-Object { $_.Current.ClassName -eq 'Shell_TrayWnd' } | Select-Object -First 1
  $icon = Named $bar '*Cloudy: *'
  if (-not $icon) {
    $more = Named $bar '*idden*'
    if ($more) { Invoke-GuiElement $more; Start-Sleep -Milliseconds 800 }
    foreach ($w in @($root.FindAll('Children', $all))) {
      if (($w.Current.Name + $w.Current.ClassName) -like '*verflow*') { $icon = Named $w '*Cloudy: *' }
    }
  }
  if ($icon) { break }
  Start-Sleep 1
}
if (-not $icon) { throw 'no Cloudy icon in the tray' }
Invoke-GuiClick $icon`);
  const menu = await pageOf(browser, (p) => p.url().includes('flyout'));
  await menu.getByText('Open Cloudy').first().waitFor({ timeout: 15_000 });
  await sleep(1500);
  const size = await menu.evaluate(() => ({ width: 380, height: Math.ceil(document.getElementById('panel').scrollHeight) }));
  const mc = await menu.context().newCDPSession(menu);
  await mc.send('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: 2, mobile: false });
  await sleep(800);
  const { data } = await mc.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(shots, 'desktop-menu.png'), Buffer.from(data, 'base64'));
  step(`took desktop-menu.png (${size.width} x ${size.height})`);
  await browser.close().catch(() => {});
  ok = true;
} finally {
  if (pid) spawnSync('taskkill', ['/PID', String(pid), '/F'], { stdio: 'ignore' });
  const un = join(env.LOCALAPPDATA, 'Cloudy', 'uninstall.exe');
  if (existsSync(un)) spawnSync(un, ['/S'], { stdio: 'ignore' });
  await sleep(5000);
  for (const p of leftovers) rmSync(p, { recursive: true, force: true });
  desk(`cmdkey /list | Select-String 'Target:' | ForEach-Object { ($_ -replace '.*target=', '').Trim() } | Where-Object { $_ -like '*.io.cloudy.desktop' } | ForEach-Object { cmdkey /delete:$_ | Out-Null }`);
  const left = [exe, ...leftovers].filter(existsSync);
  step(left.length ? `left behind: ${left.join(', ')}` : 'cleaned up: app, data, sync folder and saved sign-in removed');
  rmSync(lock, { force: true });
  step(ok ? 'DONE' : 'FAILED');
  process.exitCode = ok ? 0 : 1;
}

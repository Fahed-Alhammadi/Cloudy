// Updates from GitHub releases. Only the desktop app has releases, tagged desktop-X.Y.Z (titled vX.Y.Z). The newest one
// is read from releases/latest/download/latest.yml (a plain download: no GitHub API, so no hourly request limit),
// then electron-updater reads the latest*.yml of that release (generic provider).
// macOS (zip), Windows (NSIS installer) and Linux (AppImage, .deb) download in the background, check the SHA-512 and
// install on restart or quit. Windows and Linux downloads must also match the release's signed update-signatures.json
// (updateSignature.ts); macOS updates are checked by Squirrel against the Developer ID. Development builds only report.
import { existsSync, rmSync } from 'node:fs';
import { app, net } from 'electron';
import type { AppUpdater } from 'electron-updater';
import { versionFromLatestYml } from './latestVersion.ts';
import { verifyUpdate } from './updateSignature.ts';

export const REPO = 'Fahed-Alhammadi/Cloudy';
const DAY = 24 * 3600 * 1000;

export type UpdateState =
  | { state: 'idle' | 'checking' }
  /** up to date; `checkedAt` changes on every check so a manual check is visibly acknowledged */
  | { state: 'none'; checkedAt: number }
  | { state: 'downloading' | 'ready'; version: string; percent?: number }
  /** newer version, but this build can't install it (development run, .tar.gz): link to the release page */
  | { state: 'available'; version: string; url: string }
  | { state: 'error'; message: string };

function newer(a: string, b: string): boolean {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  return false;
}

/** Newest published desktop release (the one GitHub marks as Latest), or null when there is none yet. */
export async function latestRelease(): Promise<{ tag: string; version: string; url: string } | null> {
  const res = await net.fetch(`https://github.com/${REPO}/releases/latest/download/latest.yml`, { cache: 'no-store' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub: HTTP ${res.status}`);
  const version = versionFromLatestYml(await res.text());
  if (!version) throw new Error('GitHub: the release has no readable latest.yml');
  return { tag: `desktop-${version}`, version, url: `https://github.com/${REPO}/releases/tag/desktop-${version}` };
}

export class Updater {
  state: UpdateState = { state: 'idle' };
  private onChange: (s: UpdateState) => void;
  private busy = false;
  /** last GitHub answer, reused for 30 s so repeated clicks on "Check" don't each ask again */
  private last: { at: number; rel: Awaited<ReturnType<typeof latestRelease>> } | null = null;

  /** electron-updater, loaded only when there is something to download (~17 ms and ~2.5 MB less at start-up). */
  private updater: AppUpdater | null = null;

  /** Is the daily check switched on? (Settings; a check the user asks for always runs.) */
  private automatic: () => boolean;

  constructor(onChange: (s: UpdateState) => void, automatic: () => boolean = () => true) {
    this.onChange = onChange;
    this.automatic = automatic;
  }

  private async autoUpdater(): Promise<AppUpdater> {
    if (this.updater) return this.updater;
    const { autoUpdater } = await import('electron-updater');
    autoUpdater.autoDownload = true;
    // macOS updates are verified by Squirrel against the running app's signature. Windows builds are unsigned and
    // Linux has no signature check: there a download is installed only after verifyUpdate() and when the user asks.
    autoUpdater.autoInstallOnAppQuit = process.platform === 'darwin';
    autoUpdater.on('download-progress', (p) => {
      if (this.state.state === 'downloading') this.set({ ...this.state, percent: Math.round(p.percent) });
    });
    return (this.updater = autoUpdater);
  }

  private set(s: UpdateState): void {
    this.state = s;
    this.onChange(s);
  }

  /** Checks a minute after the start, then once a day, while automatic updates are switched on. */
  start(): void {
    const tick = () => {
      if (this.automatic()) void this.check();
    };
    setTimeout(tick, 60_000);
    setInterval(tick, DAY);
  }

  /** Can this build replace itself? (packaged, and not a .tar.gz or a dev run) */
  get canInstall(): boolean {
    if (!app.isPackaged) return false;
    if (process.platform === 'linux') return !!process.env.APPIMAGE || existsSync(`${process.resourcesPath}/package-type`);
    return true;
  }

  async check(): Promise<void> {
    if (this.busy || this.state.state === 'ready') return;
    this.busy = true;
    this.set({ state: 'checking' });
    // Keep "Checking…" on screen for a moment: a check that answers in 100 ms otherwise looks like a dead button.
    const visible = new Promise((r) => setTimeout(r, 700));
    try {
      const rel = this.last && Date.now() - this.last.at < 30_000 ? this.last.rel : await latestRelease();
      this.last = { at: Date.now(), rel };
      await visible;
      if (!rel || !newer(rel.version, app.getVersion())) return this.set({ state: 'none', checkedAt: Date.now() });
      if (!this.canInstall) return this.set({ state: 'available', version: rel.version, url: rel.url });
      const autoUpdater = await this.autoUpdater();
      const feed = `https://github.com/${REPO}/releases/download/${rel.tag}`;
      autoUpdater.setFeedURL({ provider: 'generic', url: feed });
      this.set({ state: 'downloading', version: rel.version, percent: 0 });
      const found = await autoUpdater.checkForUpdates();
      if (!found?.isUpdateAvailable || !found.downloadPromise) return this.set({ state: 'none', checkedAt: Date.now() });
      const files = await found.downloadPromise;
      if (process.platform !== 'darwin') {
        try {
          await verifyUpdate(feed, found.updateInfo.version, files, (url) => net.fetch(url));
        } catch (e) {
          for (const f of files) rmSync(f, { force: true });
          throw e;
        }
      }
      this.set({ state: 'ready', version: rel.version });
    } catch (e: any) {
      await visible;
      this.set({ state: 'error', message: e?.message ?? String(e) });
    } finally {
      this.busy = false;
    }
  }

  install(): void {
    if (this.state.state === 'ready') this.updater?.quitAndInstall();
  }
}

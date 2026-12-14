// Bundles the main process and preload with esbuild into out/, copies the window (src/ui) and icons, and writes the
// license texts shown in Settings → About (out/legal).
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { build } from 'esbuild';
import { writeNotices } from './notices.mjs';

const production = process.env.NODE_ENV !== 'development';
rmSync('out', { recursive: true, force: true });
mkdirSync('out', { recursive: true });

const common = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  sourcemap: !production,
  minify: production,
  logLevel: 'warning',
  external: ['electron', 'electron-updater'],
  // import('electron-updater') (loaded only when an update is found) becomes a plain require(): Node's ESM loader
  // would not see the CommonJS getter exports of electron-updater.
  supported: { 'dynamic-import': false },
};
await build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'out/main.cjs' });
await build({ ...common, entryPoints: ['src/preload/preload.ts'], outfile: 'out/preload.cjs' });
cpSync('src/ui', 'out/ui', { recursive: true });
cpSync('assets/icons', 'out/icons', { recursive: true });
writeNotices();
console.log('Built to out/');

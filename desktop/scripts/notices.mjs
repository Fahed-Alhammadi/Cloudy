// Writes out/legal/LICENSE.txt (Cloudy's own MIT license, the repository's LICENSE) and out/legal/third-party.txt (the
// license of every piece of third-party code or font the app ships), shown in Settings → About. Run by build.mjs.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to
whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE,
ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

const licenseFile = (dir) => readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.|$)/i.test(f));

export function writeNotices(out = 'out/legal') {
  mkdirSync(out, { recursive: true });
  copyFileSync('../LICENSE', path.join(out, 'LICENSE.txt'));

  const parts = [];
  const add = (name, license, text) => parts.push(`${name}\n${license}\n\n${text.trim()}\n`);

  const electron = JSON.parse(readFileSync('node_modules/electron/package.json', 'utf8'));
  add(`Electron ${electron.version}`, 'MIT License', readFileSync('node_modules/electron/LICENSE', 'utf8') +
    '\n\nElectron includes Chromium, Node.js and other components under their own licenses. Their full list comes with ' +
    'Cloudy in the file LICENSES.chromium.html, in the app\'s folder (on a Mac: Cloudy.app → Contents → Resources).');

  // Packages the app loads at run time: the dependencies (not devDependencies) of package.json, and theirs, found the
  // way Node finds them (the nearest node_modules folder up from the package that asks). No npm call: on Windows npm
  // is a .cmd file that execFileSync cannot start.
  const dirs = [];
  const visit = (from, name) => {
    for (let at = from; ; at = path.dirname(at)) {
      const dir = path.join(at, 'node_modules', name);
      if (existsSync(path.join(dir, 'package.json'))) {
        if (dirs.includes(dir)) return;
        dirs.push(dir);
        const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
        for (const dep of Object.keys(pkg.dependencies ?? {})) visit(dir, dep);
        return;
      }
      if (path.dirname(at) === at) throw new Error(`${name} (needed by ${from}) is not installed`);
    }
  };
  const root = path.resolve('.');
  for (const dep of Object.keys(JSON.parse(readFileSync('package.json', 'utf8')).dependencies ?? {})) visit(root, dep);
  for (const dir of [...new Set(dirs)].sort()) {
    const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const file = licenseFile(dir);
    const author = typeof pkg.author === 'string' ? pkg.author : pkg.author?.name;
    if (!file && !(pkg.license === 'MIT' && author)) throw new Error(`${pkg.name} has no license file: add its text by hand in scripts/notices.mjs`);
    // A package without a license file (lazy-val): its package.json names the MIT License and the author.
    const text = file ? readFileSync(path.join(dir, file), 'utf8')
      : `This package ships no license file. Its package.json names the MIT License and ${author} as the author.\n\n${MIT}`;
    add(`${pkg.name} ${pkg.version}`, `${pkg.license ?? 'see below'} License`.replace(/ License License$/, ' License'), text);
  }

  add('Inter (font)', 'SIL Open Font License 1.1', readFileSync('src/ui/fonts/Inter/LICENSE.txt', 'utf8'));
  add('IBM Plex Sans Arabic (font)', 'SIL Open Font License 1.1', readFileSync('src/ui/fonts/OFL.txt', 'utf8'));
  add('Lucide (icons)', 'ISC License', readFileSync('legal/lucide-LICENSE.txt', 'utf8'));

  writeFileSync(path.join(out, 'third-party.txt'),
    'Cloudy for desktop includes the following third-party software and fonts.\n\n' + parts.join('\n' + '-'.repeat(60) + '\n\n'));
  if (!existsSync(path.join(out, 'third-party.txt'))) throw new Error('notices not written');
}

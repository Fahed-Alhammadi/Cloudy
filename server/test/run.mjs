// `npm test`: runs every test/*.test.ts with node --test. The files are listed here, not by a glob in package.json:
// npm on Windows runs scripts through cmd.exe, which handed the quoted glob to Node in a form that matched nothing,
// and node --test then reported 0 tests and exited 0. Finding no tests is a failure here.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
const files = readdirSync(dir).filter((f) => f.endsWith('.test.ts')).sort().map((f) => join(dir, f));
if (!files.length) {
  console.error(`No test files found in ${dir}`);
  process.exit(1);
}
const r = spawnSync(process.execPath, ['--test', ...process.argv.slice(2), ...files], { stdio: 'inherit' });
process.exit(r.status ?? 1);

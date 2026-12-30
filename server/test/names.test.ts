// File names on the way out: downloads, ZIP archives, "(2)" names and file types. Run: npm test
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dataDir = await mkdtemp(path.join(tmpdir(), 'cloudy-test-'));
process.env.DATA_DIR = dataDir;
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const { pool } = await import('../src/db.ts');
const { splitName, mimeOf } = await import('../src/files.ts');
const { contentDisposition } = await import('../src/download.ts');
const { mailText } = await import('../src/mailtext.ts');
after(async () => { await pool.end().catch(() => {}); await rm(dataDir, { recursive: true, force: true }); });

/** The name a browser takes from filename* (RFC 5987: charset'language'value, exactly three parts). */
function nameFromHeader(h: string): string {
  const v = /filename\*=([^;]+)/.exec(h)![1];
  const parts = v.split("'");
  assert.equal(parts.length, 3, `filename* must split into 3 parts: ${v}`);
  return decodeURIComponent(parts[2]);
}

test('download names keep apostrophes and non-ASCII letters', () => {
  for (const name of ["L'été.jpg", "Café d'Anna (final).pdf", 'نسخة.docx', 'a*b.txt', 'nginx.conf']) {
    assert.equal(nameFromHeader(contentDisposition('attachment', name)), name);
  }
});

test('"(2)" goes before the extension, never inside a folder name', () => {
  assert.deepEqual(splitName('report.pdf'), ['report', '.pdf']);
  assert.deepEqual(splitName('backup.tar.gz'), ['backup', '.tar.gz']);
  assert.deepEqual(splitName('nginx.conf'), ['nginx', '.conf']);
  assert.deepEqual(splitName('Photos 2024.06', true), ['Photos 2024.06', '']);
  assert.deepEqual(splitName('Makefile'), ['Makefile', '']);
  assert.deepEqual(splitName('.env'), ['.env', '']);
  assert.deepEqual(splitName('v1.2 final notes'), ['v1.2 final notes', '']);
});

test('camera and TV videos are videos', () => {
  for (const n of ['clip.ts', 'a.mts', 'a.m2ts', 'a.3gp', 'a.avi', 'a.mpg', 'a.wmv']) assert.match(mimeOf(n), /^video\//, n);
  assert.equal(mimeOf('x.jfif'), 'image/jpeg');
  assert.equal(mimeOf('nginx.conf'), 'text/plain');
});

test('an email shows characters that disguise a name as a mark', () => {
  assert.equal(mailText('shareSubject', { who: 'Ann', name: 'photo\u202Egpj.exe' }), 'Ann shared "photo\uFFFDgpj.exe" with you');
});

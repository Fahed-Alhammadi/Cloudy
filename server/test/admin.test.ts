// Administration helpers that need no database: release notes from CHANGELOG.md, version order, and what the
// log keeps out of its lines.  Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compareVersions, parseChangelog } from '../src/updates.ts';
import { scrub } from '../src/activity.ts';
import { needsTwoStep, checkLinkRules } from '../src/policy.ts';

test('versions compare by number, not by text', () => {
  assert.equal(compareVersions('2.10.0', '2.9.9'), 1);
  assert.equal(compareVersions('2.5.0', '2.5.0'), 0);
  assert.equal(compareVersions('1.0', '1.0.1'), -1);
});

test('release notes: the newest sections, newest first, with their date', () => {
  const md = '# Changes\n\n## 2.4.0 (2026-12-04)\n\n**Docker secrets.** Text.\n\n## 2.5.0 (2026-12-06)\n\n- one\n- two\n\n## 2.3.1 (2026-12-01)\nOld.\n';
  const r = parseChangelog(md, 2);
  assert.deepEqual(r.map((x) => x.version), ['2.5.0', '2.4.0']);
  assert.equal(r[0].date, '2026-12-06');
  assert.equal(r[0].notes, '- one\n- two');
  assert.match(r[1].notes, /^\*\*Docker secrets\.\*\*/);
});

test('the project\'s own CHANGELOG.md parses', () => {
  const text = readFileSync(new URL('../../CHANGELOG.md', import.meta.url), 'utf8');
  const r = parseChangelog(text);
  assert.ok(r.length >= 3);
  assert.ok(r.every((x) => /^\d+\.\d+\.\d+$/.test(x.version) && x.notes.length > 0));
  for (let i = 1; i < r.length; i++) assert.equal(compareVersions(r[i - 1].version, r[i].version), 1);
});

test('log lines never keep passwords, tokens or link secrets', () => {
  const line = scrub('login password=hunter2 token: abc123 {"password":"x y"} Authorization: Bearer eyJhbGciOi.x.y /reset#AbCdEfGhIjKlMnOp /s/AbCdEfGhIjKl');
  for (const secret of ['hunter2', 'abc123', 'eyJhbGciOi', 'AbCdEfGhIjKlMnOp', '/s/AbCdEfGhIjKl']) assert.ok(!line.includes(secret), `${secret} in ${line}`);
  assert.equal(scrub('Cloudy 2.5.0 listening on :8080'), 'Cloudy 2.5.0 listening on :8080');
});

test('with the default rules nothing extra is required', () => {
  assert.equal(needsTwoStep({ is_admin: true, totp_enabled: false }), false);
  assert.doesNotThrow(() => checkLinkRules({ hasPassword: false, expiresAt: null, canEdit: true, isNew: true }));
});

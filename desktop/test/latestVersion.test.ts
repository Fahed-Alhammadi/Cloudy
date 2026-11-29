// The update check reads the newest version from the release's latest.yml (src/main/latestVersion.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { versionFromLatestYml } from '../src/main/latestVersion.ts';

test('reads the version electron-builder writes', () => {
  const yml = "version: 1.7.4\nfiles:\n  - url: App-1.7.4-win-x64.exe\n    sha512: abc==\n    size: 1\npath: App-1.7.4-win-x64.exe\nreleaseDate: '2026-11-28T17:57:22.996Z'\n";
  assert.equal(versionFromLatestYml(yml), '1.7.4');
  assert.equal(versionFromLatestYml("version: '2.10.0'\r\npath: x\r\n".replace(/\r/g, '')), '2.10.0');
});

test('anything else is not a version', () => {
  assert.equal(versionFromLatestYml(''), null);
  assert.equal(versionFromLatestYml('<html>Not Found</html>'), null);
  assert.equal(versionFromLatestYml('  version: 1.0.0'), null); // a nested key, not the file's version
  assert.equal(versionFromLatestYml('version: 1.0.0-beta.1'), null); // pre-releases are not offered
});

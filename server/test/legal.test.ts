// The web app's About → Software license shows public/legal/LICENSE.txt: it must stay the repository's LICENSE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('public/legal/LICENSE.txt is the repository LICENSE', () => {
  const here = (p: string) => new URL(p, import.meta.url);
  assert.equal(readFileSync(here('../public/legal/LICENSE.txt'), 'utf8'), readFileSync(here('../../LICENSE'), 'utf8'));
});

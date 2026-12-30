// The packaged server files (dist/functions) are what runs online. They must always match the source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// @ts-ignore plain JS helper
import { stale, FUNCTIONS } from '../scripts/bundle-functions.mjs';

test('packaged server files match the source code', async () => {
  assert.deepEqual(await stale(), [], 'run: npm run build:functions');
});
test('packaged server files hold no keys and only load the four known libraries', () => {
  for (const fn of FUNCTIONS) {
    const src = readFileSync(`dist/functions/${fn}.js`, 'utf8');
    assert.doesNotMatch(src, /sk-ant-[A-Za-z0-9]|reign_(live|test)_[A-Za-z0-9]{8}|shpat_[a-f0-9]{8}|sb_secret_|eyJhbGciOi/);
    const libs = [...src.matchAll(/["'](npm:[^"']+)["']/g)].map((m) => m[1]);
    for (const l of libs) assert.match(l, /^npm:(postgres@3\.4\.5|imapflow@1\.0\.171|nodemailer@6\.9\.16|postal-mime@2\.4\.3)$/, l);
    assert.doesNotMatch(src, /from\s*["']https?:/);
  }
});

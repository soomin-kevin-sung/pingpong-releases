import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readme } from './format.mjs';
import { describe, origin } from './release.mjs';

const original = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
function fixture(v, beta) {
  return describe({tag_name:'v'+v, draft:false, prerelease:beta, published_at:'2026-12-24T12:13:14Z',
    assets:['pingpong-'+v+'-windows-x64-setup.exe','pingpong-update-v4.json'].map(name =>
      ({name, browser_download_url:origin+'/releases/download/v'+v+'/'+name, state:'uploaded', size:321}))});
}

test('updates installer, release link, channel and instructions together; repeated runs do not change the file', () => {
  const beta = readme(original, fixture('0.1.18', true));
  assert(beta.includes('0.1.18 베타'));
  assert(beta.includes('/download/v0.1.18/pingpong-0.1.18-windows-x64-setup.exe'));
  assert(beta.includes('/tag/v0.1.18)'));
  const next = readme(beta, fixture('0.1.19', false));
  assert(!next.includes('베타') && !next.includes('0.1.18'));
  assert(next.includes('0.1.19 정식') && next.includes('/tag/v0.1.19)'));
  assert(next.includes('/download/v0.1.19/pingpong-0.1.19-windows-x64-setup.exe'));
  assert.equal(readme(next, fixture('0.1.19', false)), next);
  assert.equal(readme(next, fixture('0.1.18', true)), beta);
  assert.equal(next.slice(next.indexOf('## 친구와')), original.slice(original.indexOf('## 친구와')));
});
test('rejects missing or repeated markers instead of damaging hand-written instructions', () => {
  for (const bad of [original.replace('pingpong:download', 'missing'), original + original]) {
    assert.throws(() => readme(bad, fixture('0.1.18', true)), /section/);
  }
});

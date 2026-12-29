import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readme } from './format.mjs';
import { describe, origin } from './release.mjs';

const original = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
function fixture(v, beta, mac = false) {
  const names = ['pingpong-'+v+'-windows-x64-setup.exe'];
  const legacy = v === '0.1.18' || v === '0.1.19';
  if (legacy || !beta) names.push('pingpong-update-v4.json');
  if (!legacy) names.push('pingpong-update-v5.json');
  if (mac) names.push('pingpong-'+v+'-macos-arm64.zip','pingpong-macos-arm64.json');
  return describe({tag_name:'v'+v, draft:false, prerelease:beta, published_at:'2026-12-24T12:13:14Z',
    assets:names.map(name =>
      ({name, browser_download_url:origin+'/releases/download/v'+v+'/'+name, state:'uploaded', size:321}))});
}

test('removes a Mac link only when no verified Mac download is available', () => {
  const dual = readme(original, fixture('0.1.18', true, true));
  assert.equal(readme(dual, fixture('0.1.18', true, true)), dual);
  assert(dual.includes('/download/v0.1.18/pingpong-0.1.18-macos-arm64.zip'));
  assert(dual.includes('Apple Silicon') && dual.includes('공증') && dual.includes('알 수 없는 게시자'));
  const next = readme(dual, fixture('0.1.19', false));
  assert(!next.includes('macos-arm64') && !next.includes('Apple Silicon'));
  assert.equal(readme(next, fixture('0.1.18', true, true)), dual);
});

test('shows separate versions, channels and release notes when the Mac build is older', () => {
  const current = fixture('0.1.19', true);
  current.macFallback = fixture('0.1.18', false, true);
  const page = readme(original, current);
  assert(page.includes('v0.1.19 베타') && page.includes('v0.1.18 정식'));
  assert(page.includes('/download/v0.1.19/pingpong-0.1.19-windows-x64-setup.exe'));
  assert(page.includes('/download/v0.1.18/pingpong-0.1.18-macos-arm64.zip'));
  assert(page.includes('/tag/v0.1.18)') && page.includes('/tag/v0.1.19)'));
  assert(!page.includes('0.1.19-macos') && page.includes('공증'));
  assert.equal(readme(page, current), page);
  const modern = readme(page, fixture('0.1.20', true, true));
  assert(!modern.includes('0.1.18') && modern.includes('정식판 사용자는 새 정식판만'));
  assert(!modern.includes('자동으로 설치되지 않습니다'));
  assert(readme(modern, fixture('0.1.21', false)).includes('정식판 사용자는 새 정식판만'));
});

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

import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import { downloadData, newest, origin, project, published, verifyRelease } from './release.mjs';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 3072 });
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const latest = { id: 4, draft: false, published_at: '2026-01-04T00:00:00Z', prerelease: true };
const earlier = { ...latest, id: 3, published_at: '2026-01-03T00:00:00Z', prerelease: false };

test('publication date wins across channels, with a deterministic tie break', () => {
  const invalid = [{ ...latest, draft: true, id: 10 }, { ...latest, published_at: null },
    { ...latest, published_at: 'not a date' }];
  assert.throws(() => newest(invalid), /No published/);
  assert.equal(newest([...invalid, earlier, { ...latest, id: 2 }, latest]), latest);
  const regular = { ...earlier, published_at: '2026-01-05T00:00:00Z' };
  assert.equal(newest([latest, regular]), regular);
});

test('checks every API page and fails closed on listing errors', async () => {
  let page = 0;
  assert.deepEqual(await published(async url => {
    assert.equal(url, 'https://api.github.com/repos/' + project + '/releases?per_page=100&page=' + ++page);
    return Response.json(page === 1 ? Array(100).fill(earlier) : [latest]);
  }), latest);
  assert.equal(page, 2);
  await assert.rejects(published(async () => new Response(null, { status: 503 })), /listing failed/);
  await assert.rejects(published(async () => Response.json({})), /Invalid release list/);
});

test('authenticates the repository API only and filters private drafts', async () => {
  const listing = await published(async (url, options) => {
    assert.equal(new URL(url).origin, 'https://api.github.com');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer test-token');
    return Response.json([{...latest, draft: true}, earlier]);
  }, 'test-token');
  assert.deepEqual(listing, earlier);
  await published(async (_, options) => {
    assert.equal(options.headers.Authorization, undefined);
    return Response.json([latest]);
  });
});

// All assets and signatures are generated in memory. No release access is required.
function signed(manifest) {
  const signature = sign('sha256', Buffer.from(JSON.stringify(manifest)), privateKey).toString('base64');
  return Buffer.from(JSON.stringify({ manifest, signature }));
}
function fixture(changes = {}, mac) {
  const exe = Buffer.from('mock installer');
  const manifest = { schema: 4, product: 'pingpong', channel: 'stable', platform: 'windows-x64',
    version: '1.2.3', min_supported_version: '1.0.0', size: exe.length,
    sha256: hash(exe).toUpperCase(), index_sha256: 'A'.repeat(64), ...changes };
  const meta = signed(manifest);
  const asset = (name, data) => ({ name, state: 'uploaded', size: data.length, digest: 'sha256:' + hash(data),
    browser_download_url: origin + '/releases/download/v1.2.3/' + name });
  const installer = asset('pingpong-1.2.3-windows-x64-setup.exe', exe);
  const metadata = asset('pingpong-update-v4.json', meta);
  const release = { ...latest, tag_name: 'v1.2.3', assets: [installer, metadata] };
  const files = new Map([[metadata.browser_download_url, meta], [installer.browser_download_url, exe]]);
  const fetcher = async url => {
    assert(files.has(url), 'Unexpected download');
    return new Response(files.get(url));
  };
  const result = { release, installer, metadata, meta, exe, check: () => verifyRelease(release, fetcher, publicKey) };
  if (mac) {
    const zip = Buffer.from('mock zip');
    const receipt = signed({ schema: 1, product: 'pingpong', platform: 'macos-arm64', version: '1.2.3',
      size: zip.length, sha256: hash(zip).toUpperCase(), ...mac });
    const archive = asset('pingpong-1.2.3-macos-arm64.zip', zip);
    const proof = asset('pingpong-macos-arm64.json', receipt);
    release.assets.push(archive, proof);
    files.set(archive.browser_download_url, zip);
    files.set(proof.browser_download_url, receipt);
    Object.assign(result, { zip, receipt, archive, proof });
  }
  return result;
}

test('dual releases yield both verified sizes and old releases keep their original feed', async () => {
  const dual = fixture({}, {});
  const base = { version:'1.2.3', beta:true, published:latest.published_at, size:dual.exe.length };
  assert.deepEqual(downloadData(await fixture().check()), base);
  assert.deepEqual(downloadData(await dual.check()), { ...base, mac:{ arch:'arm64', size:dual.zip.length } });
  dual.release.prerelease = false;
  assert.equal((await dual.check()).beta, false);
});

test('rejects missing, duplicated, misdirected or mismatched Mac assets', async () => {
  for (const key of ['proof', 'archive']) {
    const f = fixture({}, {});
    f.release.assets = f.release.assets.filter(a => a !== f[key]);
    await assert.rejects(f.check(), /Incomplete/);
    f.release.assets.push(f[key], f[key]);
    await assert.rejects(f.check(), /ambiguous/);
    f.release.assets.pop();
    f[key].browser_download_url = 'https://example.invalid/other';
    await assert.rejects(f.check(), /Unexpected asset link/);
  }
  for (const change of [{schema:2}, {product:'other'}, {platform:'macos-x64'}, {version:'1.2.4'},
    {size:999}, {sha256:'B'.repeat(64)}, {extra:1}]) {
    await assert.rejects(fixture({}, change).check());
  }
});

test('independent verification of both signatures and both downloads is required', async () => {
  const f = fixture({}, {});
  f.receipt[f.receipt.length - 3] = f.receipt.at(-3) === 65 ? 66 : 65;
  delete f.proof.digest;
  await assert.rejects(f.check(), /Invalid macOS receipt signature/);
  const g = fixture({}, {});
  g.zip[0] ^= 1;
  delete g.archive.digest;
  await assert.rejects(g.check(), /macOS download does not match/);
  const h = fixture({}, {});
  h.exe[0] ^= 1;
  delete h.installer.digest;
  await assert.rejects(h.check(), /Installer does not match/);
});

test('verifies a beta and regular release, even when GitHub provides no digests', async () => {
  const f = fixture();
  assert.equal((await f.check()).beta, true);
  f.release.prerelease = false;
  for (const asset of f.release.assets) delete asset.digest;
  assert.equal((await f.check()).beta, false);
});

test('rejects drafts, invalid tags, missing, duplicated and misdirected assets', async () => {
  const { release, installer, metadata, check } = fixture();
  let calls = 0;
  for (const patch of [{ draft: true }, { published_at: null }, { tag_name: 'v01.2.3' },
    { assets: [installer] }, { assets: [installer, metadata, metadata] }]) {
    await assert.rejects(verifyRelease({ ...release, ...patch }, () => { calls++; }, publicKey));
  }
  assert.equal(calls, 0);
  installer.browser_download_url = 'https://example.invalid/installer.exe';
  await assert.rejects(check(), /Unexpected asset link/);
});

test('valid signatures cannot override release constraints', async () => {
  for (const change of [{ schema: 3 }, { version: '1.2.4' }, { min_supported_version: '2.0.0' },
    { size: 1 }, { sha256: 'B'.repeat(64) }, { index_sha256: 'invalid' }, { extra: 1 }]) {
    await assert.rejects(fixture(change).check());
  }
});

test('detects signature, installer, digest and transport errors independently', async () => {
  const f = fixture();
  f.meta[f.meta.length - 3] = f.meta.at(-3) === 65 ? 66 : 65;
  f.metadata.digest = 'sha256:' + hash(f.meta);
  await assert.rejects(f.check(), /signature verification failed/);
  const g = fixture();
  g.exe[0] ^= 1;
  await assert.rejects(g.check(), /GitHub digest mismatch/);
  delete g.installer.digest;
  await assert.rejects(g.check(), /Installer does not match/);
  g.metadata.size++;
  await assert.rejects(g.check(), /Truncated/);
  g.metadata.size -= 2;
  await assert.rejects(g.check(), /Oversized/);
});

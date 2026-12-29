import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import { checkFeeds, describe, downloadData, newest, origin, project, published,
  verifyCompatibility, verifyRelease, verifiedDownloads } from './release.mjs';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 3072 });
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const latest = { id: 4, draft: false, assets:[], published_at: '2026-01-04T00:00:00Z', prerelease: true };
const earlier = { ...latest, id: 3, published_at: '2026-01-03T00:00:00Z', prerelease: false };

test('publication date wins across channels, with a deterministic tie break', () => {
  const invalid = [{ ...latest, draft: true, id: 10 }, { ...latest, published_at: null },
    { ...latest, published_at: 'not a date' }];
  assert.throws(() => newest(invalid), /No published/);
  const edited = {...earlier, tag_name:'v0.1.18', updated_at:'2026-03-15T00:00:00Z'};
  assert.equal(newest([...invalid, edited, { ...latest, id: 2 }, latest]), latest);
  const regular = { ...earlier, published_at: '2026-01-05T00:00:00Z' };
  assert.equal(newest([latest, regular]), regular);
});

test('checks every API page and fails closed on listing errors', async () => {
  let page = 0;
  assert.deepEqual(await published(async url => {
    assert.equal(url, 'https://api.github.com/repos/' + project + '/releases?per_page=100&page=' + ++page);
    return Response.json(page === 1 ? Array(100).fill(earlier) : [latest]);
  }), {current:latest});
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
  assert.deepEqual(listing, {current:earlier});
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
function fixture(changes = {}, mac, version = '1.2.3', beta = true) {
  const exe = Buffer.from('mock installer');
  const legacy = ['0.1.17','0.1.18','0.1.19'].includes(version);
  const manifest = { schema: legacy ? 4 : 5, product: 'pingpong', channel: beta && !legacy ? 'beta' : 'stable',
    platform: 'windows-x64', version, min_supported_version: '0.1.13', size: exe.length,
    sha256: hash(exe).toUpperCase(), index_sha256: 'A'.repeat(64), ...changes };
  const meta = signed(manifest);
  const asset = (name, data) => ({ name, state: 'uploaded', size: data.length, digest: 'sha256:' + hash(data),
    browser_download_url: origin + '/releases/download/v' + version + '/' + name });
  const installer = asset('pingpong-' + version + '-windows-x64-setup.exe', exe);
  const metadata = asset(legacy ? 'pingpong-update-v4.json' : 'pingpong-update-v5.json', meta);
  const release = { ...latest, prerelease:beta, tag_name:'v' + version, assets: [installer, metadata] };
  const files = new Map([[metadata.browser_download_url, meta], [installer.browser_download_url, exe]]);
  const fetcher = async url => {
    assert(files.has(url), 'Unexpected download');
    return new Response(files.get(url));
  };
  const result = { release, installer, metadata, meta, exe, fetcher, files, asset,
    check: () => verifyRelease(release, fetcher, publicKey) };
  if (!legacy && !beta) {
    const compat = signed({...manifest, schema:4,channel:'stable'});
    const offer = asset('pingpong-update-v4.json', compat);
    release.assets.push(offer);
    files.set(offer.browser_download_url, compat);
  }
  if (mac) {
    const zip = Buffer.from('mock zip');
    const receipt = signed({ schema: 1, product: 'pingpong', platform: 'macos-arm64', version,
      size: zip.length, sha256: hash(zip).toUpperCase(), ...mac });
    const archive = asset('pingpong-' + version + '-macos-arm64.zip', zip);
    const proof = asset('pingpong-macos-arm64.json', receipt);
    release.assets.push(archive, proof);
    files.set(archive.browser_download_url, zip);
    files.set(proof.browser_download_url, receipt);
    Object.assign(result, { zip, receipt, archive, proof });
  }
  return result;
}

function catalog({both = false, change = false} = {}) {
  const current = fixture({}, both ? {} : undefined, '1.2.4');
  const previous = fixture({}, {}, '0.1.18');
  Object.assign(previous.release, {id:earlier.id, published_at:earlier.published_at});
  let listing = 0;
  const check = () => verifiedDownloads(async (url, options) => {
    if (url.startsWith('https://api.github.com/')) {
      assert.equal(options.headers.Authorization, 'Bearer test-token');
      if (++listing > 1 && change) previous.release.updated_at = '2026-01-05T00:00:00Z';
      return Response.json([current.release, {...previous.release, id:5, draft:true}, previous.release]);
    }
    assert.equal(options.headers, undefined);
    return (url.includes('/v1.2.4/') ? current : previous).fetcher(url);
  }, 'test-token', publicKey);
  return {current, previous, check};
}

test('a Windows-only beta preserves the last verified Mac release without offering it as an update', async () => {
  const f = catalog();
  const data = downloadData(await f.check());
  assert.equal(data.version, '1.2.4');
  assert.equal(data.beta, true);
  assert(!Object.hasOwn(data, 'mac'));
  assert.deepEqual(data.macFallback, {version:'0.1.18', beta:true, arch:'arm64', size:f.previous.zip.length});
  const dual = catalog({both:true});
  dual.previous.release.assets.pop();
  const paired = downloadData(await dual.check());
  assert(!Object.hasOwn(paired, 'macFallback'));
  assert.deepEqual(paired.mac, {arch:'arm64', size:dual.current.zip.length});
});

test('rejects incomplete, altered and changing fallback releases', async () => {
  const partial = catalog();
  partial.previous.release.assets.pop();
  await assert.rejects(partial.check(), /Incomplete/);
  const altered = catalog();
  altered.previous.zip[0] ^= 1;
  delete altered.previous.archive.digest;
  await assert.rejects(altered.check(), /macOS download does not match/);
  await assert.rejects(catalog({change:true}).check(), /Release changed/);
});

test('dual releases yield both verified sizes and old releases keep their original feed', async () => {
  const dual = fixture({}, {});
  const base = { version:'1.2.3', beta:true, published:latest.published_at, size:dual.exe.length };
  assert.deepEqual(downloadData(await fixture().check()), base);
  assert.deepEqual(downloadData(await dual.check()), { ...base, mac:{ arch:'arm64', size:dual.zip.length } });
  dual.release.prerelease = false;
  await assert.rejects(dual.check(), /Need exactly one pingpong-update-v4/);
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
  const regular = fixture({}, undefined, '1.2.4', false);
  for (const asset of regular.release.assets) delete asset.digest;
  assert.equal((await regular.check()).beta, false);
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

function publicReleases(...records) {
  const files = new Map(records.flatMap(r => [...r.files]));
  return verifiedDownloads(async url => {
    if (url.startsWith('https://api.github.com/')) return Response.json(records.map(r => r.release));
    assert(files.has(url), 'Unexpected release download');
    return new Response(files.get(url));
  }, undefined, publicKey);
}

test('v4 stays out of the feeds, beta follows the newest numeric release and stable never follows beta', async () => {
  const legacy = fixture({}, {}, '0.1.18');
  const first = fixture({}, undefined, '0.1.20');
  const stable = fixture({}, undefined, '0.1.21', false);
  const next = fixture({}, undefined, '0.1.100');
  const draft = fixture({}, undefined, '1.0.0', false);
  draft.release.draft = true;
  const feeds = async (...items) => (await publicReleases(...items)).feeds;
  assert.deepEqual(await feeds(legacy), {});
  const initial = await feeds(first, legacy, draft);
  assert.deepEqual(initial, {beta:first.meta});
  const regular = await feeds(first, stable, legacy, draft);
  assert.deepEqual(regular, {stable:stable.meta, beta:stable.meta});
  const mixed = await feeds(first, stable, legacy, draft, next);
  assert.deepEqual(mixed, {stable:stable.meta, beta:next.meta});
  checkFeeds(initial, {}, publicKey);
  checkFeeds(regular, initial, publicKey);
  checkFeeds(mixed, regular, publicKey);
  checkFeeds(mixed, mixed, publicKey);
  assert.throws(() => checkFeeds(regular, mixed, publicKey), /roll back/);
  assert.throws(() => checkFeeds(initial, regular, publicKey), /remove/);
  assert.throws(() => checkFeeds({stable:first.meta, beta:first.meta}, {}, publicKey), /must not offer/);
  assert.throws(() => checkFeeds({beta:legacy.meta}, {}, publicKey), /schema/);
});

test('a changed release at the same version, wrong channel or bad second installer blocks publication', async () => {
  const beta = fixture({}, undefined, '0.1.20');
  const previous = {beta:beta.meta};
  const changed = fixture({min_supported_version:'0.1.18'}, undefined, '0.1.20');
  const relabeled = fixture({}, undefined, '0.1.20', false);
  assert.throws(() => checkFeeds({beta:changed.meta}, previous, publicKey), /same version/);
  assert.throws(() => checkFeeds({beta:relabeled.meta,stable:relabeled.meta}, previous, publicKey), /same version/);
  const stable = fixture({}, undefined, '0.1.21', false);
  stable.exe[0] ^= 1;
  await assert.rejects(publicReleases(beta, stable), /GitHub digest mismatch/);
  await assert.rejects(fixture({channel:'beta'}, undefined, '0.1.21', false).check(), /channel mismatch/);
  await assert.rejects(fixture({channel:'stable'}).check(), /channel mismatch/);
  await assert.rejects(fixture({schema:4,channel:'stable'}).check(), /schema/);
});

test('archive is scoped and pinned, and a legacy forwarding file cannot replace the download receipt', async () => {
  for (const version of ['0.1.18','0.1.19']) {
    const old = fixture({}, {}, version);
    const original = old.asset('pingpong-original-v4.json', old.meta);
    old.release.assets.push(original);
    old.files.set(original.browser_download_url, old.meta);
    const staged = describe(old.release);
    assert.equal(staged.metadata.url, original.browser_download_url);
    assert.equal(staged.compatibility.url, old.metadata.browser_download_url);
    old.release.assets = old.release.assets.filter(a => a !== old.metadata);
    assert.equal(describe(old.release).compatibility, undefined);
    await assert.rejects(old.check(), /Wrong original/);
    const bad = fixture({version:'0.1.20'}, undefined, version);
    await assert.rejects(bad.check(), /versions differ/);
  }
  const other = fixture({}, undefined, '0.1.17');
  other.release.assets.push(other.asset('pingpong-original-v4.json', other.meta));
  await assert.rejects(other.check(), /Unexpected archived/);
});

test('the legacy bridge must match the signed first beta including its minimum, size and both hashes', () => {
  const verifyBridge = (legacy, target, key) => verifyCompatibility(legacy, target, key, true);
  const target = fixture({}, undefined, '0.1.20').meta;
  const base = {...JSON.parse(target).manifest, schema:4,channel:'stable'};
  verifyBridge(signed(base), target, publicKey);
  for (const change of [{sha256:'C'.repeat(64)}, {index_sha256:'B'.repeat(64)}, {version:'0.1.21'},
    {min_supported_version:'0.1.14'}, {channel:'beta'}, {schema:5}, {size:1}]) {
    assert.throws(() => verifyBridge(signed({...base, ...change}), target, publicKey));
  }
  const tampered = signed(base);
  tampered[tampered.length-3] = tampered.at(-3) === 65 ? 66 : 65;
  assert.throws(() => verifyBridge(tampered, target, publicKey), /signature/);
  assert.throws(() => verifyBridge(signed(base), fixture({}, undefined, '0.1.20', false).meta, publicKey), /target/);
});

test('only a new stable release must include an identical v4 compatibility offer', async () => {
  const regular = fixture({}, undefined, '0.1.21', false);
  await regular.check();
  const old = regular.release.assets.pop();
  await assert.rejects(regular.check(), /Need exactly one pingpong-update-v4/);
  const different = signed({...JSON.parse(regular.meta).manifest, schema:4, min_supported_version:'0.1.20'});
  regular.files.set(old.browser_download_url, different);
  regular.release.assets.push(regular.asset(old.name, different));
  await assert.rejects(regular.check(), /Compatibility file does not match/);
  const beta = fixture({}, undefined, '0.1.20');
  beta.release.assets.push(beta.asset(old.name, different));
  await assert.rejects(beta.check(), /Never attach v4/);
});

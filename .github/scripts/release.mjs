import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const project = 'soomin-kevin-sung/pingpong-releases';
export const origin = 'https://github.com/' + project;
const publicKey = createPublicKey(readFileSync(new URL('updater-public.pem', import.meta.url)));
const maxBytes = 256 * 1024 * 1024;
const macAsset = a => /macos|\.(dmg|pkg)$/i.test(a.name);
const legacyName = 'pingpong-update-v4.json';
const originalName = 'pingpong-original-v4.json';
const channelName = 'pingpong-update-v5.json';
const firstChannelVersion = '0.1.20';
// During the one-time transition, the legacy filename may point to a newer
// installer. Only these archived receipts can describe the original downloads.
const originals = new Map([
  ['v0.1.18', 'cfa87112547402068ca7e198fab1272d89edc58aa4d29c44ef198a15517794a0'],
  ['v0.1.19', '0d926055f44bd380cc614cab68cedb04174d6b74a795b380e6e899c81ad5a9ac'],
]);
const part = '(?:0|[1-9][0-9]{0,4})';
const triplet = new RegExp('^' + [part,part,part].join('\\.') + '$');

function versionCode(value) {
  assert.equal(typeof value, 'string');
  assert(triplet.test(value) && value.trim() === value, 'Invalid version');
  return value.split('.').reduce((n, field) => {
    assert(+field < 65535, 'Version field out of range');
    return n * 65536 + Number(field);
  }, 0);
}

export function newest(releases) {
  // The API list is not ordered by publication date. Never use /releases/latest:
  // that endpoint excludes beta builds and can point at an older release.
  const visible = releases.filter(r => r.draft === false && Number.isFinite(Date.parse(r.published_at)));
  assert(visible.length, 'No published releases');
  return visible.sort((a,b) => Date.parse(b.published_at) - Date.parse(a.published_at) || b.id - a.id)[0];
}

export function describe(r) {
  const tag = r.tag_name;
  assert.equal(typeof tag, 'string');
  assert(tag.startsWith('v') && r.draft === false && Number.isFinite(Date.parse(r.published_at)), 'Not a published vX.Y.Z release');
  assert.equal(typeof r.prerelease, 'boolean');
  const version = tag.slice(1);
  assert(versionCode(version) > 0, 'Not an installable release');
  const file = 'pingpong-' + version + '-windows-x64-setup.exe';
  function asset(name, limit) {
    const matches = r.assets.filter(a => a.name === name);
    assert.equal(matches.length, 1, 'Need exactly one ' + name);
    const a = matches[0];
    const url = origin + '/releases/download/' + tag + '/' + name;
    assert.equal(a.browser_download_url, url, 'Unexpected asset link');
    assert.equal(a.state, 'uploaded', 'Upload incomplete');
    assert(Number.isSafeInteger(a.size) && a.size > 0 && a.size <= limit, 'Invalid asset size');
    return { url, size: a.size, digest: a.digest };
  }
  const installer = asset(file, maxBytes);
  const schema = versionCode(version) >= versionCode(firstChannelVersion) ? 5 : 4;
  const archived = r.assets.some(a => a.name === originalName);
  if (archived) assert(originals.has(tag) && r.prerelease, 'Unexpected archived receipt');
  const metadata = asset(archived ? originalName : schema === 5 ? channelName : legacyName, 2048);
  // Legacy clients also query releases/latest. Only a regular release may
  // offer v4 there. A beta bridge belongs on the older, archived tags only.
  const hasLegacy = r.assets.some(a => a.name === legacyName);
  if (schema === 5 && r.prerelease) assert(!hasLegacy, 'Never attach v4 to a new beta');
  const compatibility = (archived && hasLegacy) || (schema === 5 && !r.prerelease)
    ? asset(legacyName, 2048) : undefined;
  const archive = 'pingpong-' + version + '-macos-arm64.zip';
  const receipt = 'pingpong-macos-arm64.json';
  const macFiles = r.assets.filter(macAsset);
  let mac;
  if (macFiles.length) {
    assert.equal(macFiles.length, 2, 'Incomplete or ambiguous macOS assets');
    mac = { installer: asset(archive, maxBytes), metadata: asset(receipt, 2048) };
  }
  return { tag, version, beta: r.prerelease, published: r.published_at, schema, archived, compatibility,
    release: origin + '/releases/tag/' + tag, installer, metadata, mac };
}

function signedManifest(bytes, schema, key) {
  assert(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 2048, 'Wrong metadata length');
  const { manifest: m, signature } = JSON.parse(bytes.toString('utf8'));
  assert.equal(m.schema, schema, 'Unexpected update schema');
  assert(m.channel === 'stable' || (schema === 5 && m.channel === 'beta'), 'Invalid channel');
  assert(versionCode(m.version) > 0, 'Invalid version');
  assert(versionCode(m.min_supported_version) <= versionCode(m.version), 'Invalid minimum version');
  assert(Number.isSafeInteger(m.size) && m.size > 0 && m.size <= maxBytes, 'Invalid installer size');
  for (const hash of [m.sha256, m.index_sha256])
    assert(typeof hash === 'string' && /^[A-F0-9]{64}$/.test(hash), 'Bad hash');
  assert(typeof signature === 'string' && /^[A-Za-z0-9+/]{512}$/.test(signature), 'Bad signature encoding');
  const expected = {schema, product:'pingpong', channel:m.channel, platform:'windows-x64',
    version:m.version, min_supported_version:m.min_supported_version, size:m.size,
    sha256:m.sha256, index_sha256:m.index_sha256};
  assert(bytes.equals(Buffer.from(JSON.stringify({manifest:expected,signature}))), 'Non-canonical or unsupported metadata');
  assert(verify('sha256', Buffer.from(JSON.stringify(expected)), key, Buffer.from(signature,'base64')),
    'Release signature verification failed');
  return m;
}

export function verifyMetadata(bytes, release, key = publicKey) {
  assert.equal(bytes.length, release.metadata.size, 'Wrong metadata length');
  if (release.archived) assert.equal(createHash('sha256').update(bytes).digest('hex'),
    originals.get(release.tag), 'Wrong original v4 receipt');
  const schema = versionCode(release.version) >= versionCode(firstChannelVersion) ? 5 : 4;
  const m = signedManifest(bytes, schema, key);
  assert.equal(m.version, release.version, 'Release and metadata versions differ');
  assert.equal(m.size, release.installer.size, 'Installer length differs from manifest');
  if (schema === 5) assert.equal(m.channel, release.beta ? 'beta' : 'stable', 'Release channel mismatch');
  return m.sha256.toLowerCase();
}

export function verifyCompatibility(legacy, target, key = publicKey, bridge = false) {
  const m = signedManifest(target, 5, key);
  if (bridge) assert(m.version === firstChannelVersion && m.channel === 'beta', 'Unexpected bridge target');
  else assert.equal(m.channel, 'stable', 'Unexpected compatibility target');
  assert.deepEqual(signedManifest(legacy, 4, key), {...m, schema:4, channel:'stable'},
    'Compatibility file does not match signed v5 metadata');
}

async function download(asset, fetcher, keep = false) {
  const response = await fetcher(asset.url, { signal:AbortSignal.timeout(120000) });
  assert.equal(response.status, 200, 'Asset not downloadable: ' + response.status);
  const hash = createHash('sha256');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    assert(size <= asset.size, 'Oversized download');
    hash.update(chunk);
    if (keep) chunks.push(chunk);
  }
  assert.equal(size, asset.size, 'Truncated download');
  const digest = hash.digest('hex');
  if (asset.digest != null) assert.equal(asset.digest, 'sha256:' + digest, 'GitHub digest mismatch');
  return keep ? Buffer.concat(chunks) : digest;
}

export async function verifyRelease(r, fetcher = fetch, key = publicKey) {
  const info = describe(r);
  const data = await download(info.metadata, fetcher, true);
  const digest = verifyMetadata(data, info, key);
  if (info.schema === 5 && !info.beta) {
    verifyCompatibility(await download(info.compatibility, fetcher, true), data, key);
  }
  const actual = await download(info.installer, fetcher);
  assert.equal(actual, digest, 'Installer does not match signed SHA-256');
  if (info.mac) {
    // The Mac download has a separate receipt and is never an input to a Windows feed.
    const bytes = await download(info.mac.metadata, fetcher, true);
    const {manifest, signature} = JSON.parse(bytes.toString('utf8'));
    assert.equal(typeof signature, 'string');
    assert(/^[A-Za-z0-9+/]{512}$/.test(signature), 'Bad macOS signature encoding');
    assert(typeof manifest.sha256 === 'string' && /^[A-F0-9]{64}$/.test(manifest.sha256));
    const expected = {schema:1, product:'pingpong', platform:'macos-arm64',
      version:info.version, size:info.mac.installer.size, sha256:manifest.sha256};
    assert(bytes.equals(Buffer.from(JSON.stringify({manifest:expected,signature}))), 'Wrong macOS receipt');
    assert(verify('sha256', Buffer.from(JSON.stringify(expected)), key, Buffer.from(signature,'base64')),
      'Invalid macOS receipt signature');
    assert.equal(await download(info.mac.installer, fetcher), expected.sha256.toLowerCase(),
      'macOS download does not match signed SHA-256');
  }
  return {...info, envelope:data};
}

export function downloadData(info) {
  const data = {version:info.version, beta:info.beta, published:info.published,
    size:info.installer.size};
  if (info.mac) data.mac = {arch:'arm64',size:info.mac.installer.size};
  // The desktop updater treats mac as an asset of the top-level version.
  // A previous Mac release is a website download only.
  if (info.macFallback) {
    const previous = info.macFallback;
    data.macFallback = {version:previous.version, beta:previous.beta,
      arch:'arm64', size:previous.mac.installer.size};
  }
  return data;
}

function targets(releases) {
  const current = newest(releases);
  const result = {current};
  const visible = releases.filter(r => r.draft === false && Number.isFinite(Date.parse(r.published_at)));
  const mac = visible.filter(r => r.assets.some(macAsset));
  if (!current.assets.some(macAsset) && mac.length) result.previousMac = newest(mac);

  // Web links follow publication date. Desktop offers follow numeric version.
  // A newer stable installer also graduates users of the preceding beta.
  let bridge;
  for (const r of visible) {
    if (r.assets.some(a => a.name === originalName)) {
      assert(originals.has(r.tag_name), 'Unexpected archived receipt');
      result[r.tag_name] = r;
    }
    if (r.tag_name === 'v' + firstChannelVersion) bridge = r;
    if (!r.tag_name?.startsWith('v') || !triplet.test(r.tag_name.slice(1))) continue;
    const code = versionCode(r.tag_name.slice(1));
    if (code < versionCode(firstChannelVersion)) continue;
    for (const channel of r.prerelease ? ['beta'] : ['stable','beta']) {
      if (!result[channel] || code > versionCode(result[channel].tag_name.slice(1))) result[channel] = r;
    }
  }
  if (bridge && [...originals.keys()].some(tag => result[tag])) result.bridge = bridge;
  return result;
}

export async function published(fetcher = fetch, token) {
  const results = [];
  const headers = {Accept:'application/vnd.github+json','Cache-Control':'no-cache'};
  // Hosted runners can exhaust the shared anonymous quota. Authenticate only
  // the fixed API endpoint, never the public installer or its redirects.
  if (token) headers.Authorization = 'Bearer ' + token;
  for (let page = 1; ; ++page) {
    const url = 'https://api.github.com/repos/' + project + '/releases?per_page=100&page=' + page;
    const res = await fetcher(url, {redirect:'error', signal:AbortSignal.timeout(20000), headers});
    assert.equal(res.status,200,'Release listing failed: ' + res.status);
    const items = await res.json();
    assert(Array.isArray(items), 'Invalid release list');
    results.push(...items);
    if (items.length < 100) return targets(results);
  }
}

export async function verifiedDownloads(fetcher = fetch, token, key = publicKey) {
  const before = await published(fetcher, token);
  const checked = new Map();
  function check(r) {
    if (!checked.has(r)) checked.set(r, verifyRelease(r, fetcher, key));
    return checked.get(r);
  }
  const info = await check(before.current);
  if (before.previousMac) {
    const previous = await check(before.previousMac);
    assert(previous.mac && previous.tag !== info.tag, 'Invalid previous Mac release');
    info.macFallback = previous;
  }
  const feeds = {};
  for (const channel of ['stable', 'beta']) {
    if (before[channel]) feeds[channel] = (await check(before[channel])).envelope;
  }
  for (const tag of originals.keys()) {
    if (!before[tag]) continue;
    const original = await check(before[tag]);
    if (!original.compatibility) continue; // The replacement is not yet uploaded.
    const bytes = await download(original.compatibility, fetcher, true);
    if (bytes.equals(original.envelope)) continue;
    assert(before.bridge, 'Missing beta release for bridge');
    verifyCompatibility(bytes, (await check(before.bridge)).envelope, key, true);
  }
  const after = await published(fetcher, token);
  assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort(), 'Release selection changed during verification');
  for (const source of Object.keys(before)) {
    for (const field of ['id','tag_name','prerelease','updated_at','published_at'])
      assert.equal(after[source][field], before[source][field], 'Release changed during verification');
  }
  return {...info, feeds};
}

// Validate both previous and proposed files together, before any file is written.
// Never reserialize the signed bytes or allow a new signature to reuse a version.
export function checkFeeds(feeds, previous = {}, key = publicKey) {
  const seen = new Map();
  function check(bytes, channel) {
    const m = signedManifest(bytes, 5, key);
    if (channel === 'stable') assert.equal(m.channel, 'stable', 'Stable feed must not offer a beta');
    assert(versionCode(m.version) >= versionCode(firstChannelVersion), 'Invalid feed version');
    if (seen.has(m.version)) assert(seen.get(m.version).equals(bytes), 'Changed update for the same version');
    seen.set(m.version, bytes);
    return versionCode(m.version);
  }
  const next = {};
  for (const channel of ['stable', 'beta']) {
    if (feeds[channel]) next[channel] = check(feeds[channel], channel);
    if (previous[channel]) assert(next[channel] >= check(previous[channel], channel),
      'Refuse to remove or roll back the ' + channel + ' feed');
  }
  if (next.stable) assert(next.beta >= next.stable, 'Beta feed cannot trail stable');
}

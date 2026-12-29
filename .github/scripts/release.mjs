import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const project = 'soomin-kevin-sung/pingpong-releases';
export const origin = 'https://github.com/' + project;
const publicKey = createPublicKey(readFileSync(new URL('updater-public.pem', import.meta.url)));
const maxBytes = 256 * 1024 * 1024;
const macAsset = a => /macos|\.(dmg|pkg)$/i.test(a.name);
const metaName = 'pingpong-update-v4.json';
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
  const metadata = asset(metaName, 2048);
  const archive = 'pingpong-' + version + '-macos-arm64.zip';
  const receipt = 'pingpong-macos-arm64.json';
  const macFiles = r.assets.filter(macAsset);
  let mac;
  if (macFiles.length) {
    assert.equal(macFiles.length, 2, 'Incomplete or ambiguous macOS assets');
    mac = { installer: asset(archive, maxBytes), metadata: asset(receipt, 2048) };
  }
  return { tag, version, beta: r.prerelease, published: r.published_at,
    release: origin + '/releases/tag/' + tag, installer, metadata, mac };
}

export function verifyMetadata(bytes, release, key = publicKey) {
  // Match the desktop updater's v4 byte format. GitHub, not the signed
  // compatibility channel, distinguishes a beta from a regular release.
  assert(bytes.length <= 2048 && bytes.length === release.metadata.size, 'Wrong metadata length');
  const { manifest: m, signature } = JSON.parse(bytes.toString('utf8'));
  assert.equal(m.version, release.version, 'Release and metadata versions differ');
  assert(versionCode(m.min_supported_version) <= versionCode(m.version), 'Invalid minimum version');
  assert.equal(m.size, release.installer.size, 'Installer length differs from manifest');
  assert(/^[A-F0-9]{64}$/.test(m.sha256) && /^[A-F0-9]{64}$/.test(m.index_sha256), 'Bad hash');
  assert(typeof signature === 'string' && /^[A-Za-z0-9+/]{512}$/.test(signature), 'Bad signature encoding');
  const expected = {schema:4, product:'pingpong', channel:'stable', platform:'windows-x64',
    version:m.version, min_supported_version:m.min_supported_version, size:m.size,
    sha256:m.sha256, index_sha256:m.index_sha256};
  assert(bytes.equals(Buffer.from(JSON.stringify({manifest:expected,signature}))), 'Non-canonical or unsupported metadata');
  assert(verify('sha256', Buffer.from(JSON.stringify(expected)), key, Buffer.from(signature,'base64')),
    'Release signature verification failed');
  return m.sha256.toLowerCase();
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
  const actual = await download(info.installer, fetcher);
  assert.equal(actual, digest, 'Installer does not match signed SHA-256');
  if (info.mac) {
    // Separate download receipt. The Windows v4 update format remains unchanged.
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
  return info;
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
  if (current.assets.some(macAsset)) return {current};
  // Inspect all published tags, independent of pagination and beta status.
  // Partial Mac assets are an error, never a reason to skip verification.
  const prior = releases.filter(r => r.draft === false && Number.isFinite(Date.parse(r.published_at))
    && r.assets.some(macAsset));
  return prior.length ? {current, previousMac:newest(prior)} : {current};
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
  const info = await verifyRelease(before.current, fetcher, key);
  if (before.previousMac) {
    const previous = await verifyRelease(before.previousMac, fetcher, key);
    assert(previous.mac && previous.tag !== info.tag, 'Invalid previous Mac release');
    info.macFallback = previous;
  }
  const after = await published(fetcher, token);
  for (const source of ['current', 'previousMac']) {
    assert.equal(after[source]?.id, before[source]?.id, 'Release selection changed during verification');
    assert.equal(after[source]?.updated_at, before[source]?.updated_at, 'Release changed during verification');
  }
  return info;
}

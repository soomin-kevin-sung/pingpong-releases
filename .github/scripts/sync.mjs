import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { readme } from './format.mjs';
import { published, verifyRelease } from './release.mjs';

async function select() {
  const candidate = await published(fetch, process.env.RELEASE_LIST_TOKEN);
  const info = await verifyRelease(candidate);
  const latest = await published(fetch, process.env.RELEASE_LIST_TOKEN);
  assert.equal(latest.id, candidate.id, 'A newer release was published during verification');
  assert.equal(latest.updated_at, candidate.updated_at, 'Release changed during verification');
  return info;
}

// GitHub may still be processing uploads at the time of the publish event.
let info;
for (const delay of [0, 8, 24, 45]) {
  if (delay) await sleep(delay * 1000);
  try {
    info = await select();
    break;
  } catch (err) {
    if (!process.env.GITHUB_ACTIONS || delay === 45) throw err;
    console.warn('Retrying after failed verification:', err.message);
  }
}

const before = readFileSync('README.md', 'utf8');
const after = readme(before, info);
const data = { version: info.version, beta: info.beta, published: info.published,
  size: info.installer.size };
console.log('Verified signed v4 metadata and Windows installer SHA-256:', data);
if (before !== after) writeFileSync('README.md', after);
writeFileSync('.github/download.json', JSON.stringify(data, null, 2) + '\n');

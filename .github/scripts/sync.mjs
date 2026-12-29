import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { readme } from './format.mjs';
import { checkFeeds, verifiedDownloads, downloadData } from './release.mjs';

// GitHub may still be processing uploads at the time of the publish event.
let info;
for (const delay of [0, 8, 24, 45]) {
  if (delay) await sleep(delay * 1000);
  try {
    info = await verifiedDownloads(fetch, process.env.RELEASE_LIST_TOKEN);
    break;
  } catch (err) {
    if (!process.env.GITHUB_ACTIONS || delay === 45) throw err;
    console.warn('Retrying after failed verification:', err.message);
  }
}

const before = readFileSync('README.md', 'utf8');
const after = readme(before, info);
const data = downloadData(info);
const directory = '.github/updates/windows-x64';
const previous = {};
for (const channel of ['stable', 'beta']) {
  const file = directory + '/' + channel + '.json';
  if (existsSync(file)) previous[channel] = readFileSync(file);
}
checkFeeds(info.feeds, previous);
console.log('Verified signed release metadata and downloads:', data);
for (const [channel, bytes] of Object.entries(info.feeds)) {
  if (previous[channel]?.equals(bytes)) continue;
  mkdirSync(directory, {recursive:true});
  writeFileSync(directory + '/' + channel + '.json', bytes);
}
if (before !== after) writeFileSync('README.md', after);
writeFileSync('.github/download.json', JSON.stringify(data, null, 2) + '\n');

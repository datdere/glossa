// Writes latest.json, which the app's updater reads, from the signed files of a release.
// Run: node scripts/latest-json.mjs <folder> <version> <owner/repo>
// Without signed files (no signing key in the build) it writes nothing.
import fs from 'fs';
import path from 'path';
const [dir, version, repo] = process.argv.slice(2);
const base = `https://github.com/${repo}/releases/download/v${version}/`;
const files = fs.readdirSync(dir);
const platforms = {};
function add(keys, test) {
  const file = files.find(f => test.test(f));
  if (!file || !files.includes(file + '.sig')) return;
  const entry = { signature: fs.readFileSync(path.join(dir, file + '.sig'), 'utf8').trim(), url: base + encodeURIComponent(file) };
  for (const k of keys) platforms[k] = entry;
}
add(['windows-x86_64'], /_x64-setup\.exe$/);
add(['darwin-aarch64', 'darwin-x86_64'], /\.app\.tar\.gz$/); // one universal app for both
if (!Object.keys(platforms).length) { console.log('no signed update files: latest.json not written'); process.exit(0); }
const latest = { version, notes: `Glossa ${version}`, pub_date: new Date().toISOString(), platforms };
fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify(latest, null, 2) + '\n');
console.log('latest.json for', Object.keys(platforms).join(', '));

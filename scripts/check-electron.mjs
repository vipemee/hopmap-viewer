// The Electron that is shipped (CR-S3). It is a development dependency, so "npm audit --omit=dev" does not look at it.
// Fails when it has a known advisory; a newer patch release of the same major version is only a warning.
//   npm run check:electron
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** npm answers with an exit code of its own ("npm audit" with 1 when there is anything): only the JSON counts. */
function npm(args) {
  try {
    return JSON.parse(execSync(`npm ${args} --json`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64e6 }));
  } catch (e) {
    return JSON.parse(e.stdout);
  }
}

const { version } = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8')).packages['node_modules/electron'];
const audit = npm('audit');
if (!audit.vulnerabilities) throw new Error('npm audit gave no answer: ' + JSON.stringify(audit).slice(0, 300));
// Its own advisories are objects; those of the packages that only download it are names.
const own = (audit.vulnerabilities.electron?.via ?? []).filter((v) => typeof v === 'object');
for (const v of own) console.log(`::error::Electron ${version}: ${v.title} (${v.severity}) ${v.url}`);

const major = version.split('.')[0];
const newest = [npm(`view electron@${major} version`)].flat().at(-1);
if (newest !== version) console.log(`::warning::Electron ${version} is shipped, ${newest} is out: npm install --save-dev electron@^${newest}`);
if (!own.length) console.log(`Electron ${version}: no known advisory`);
process.exit(own.length ? 1 : 0);

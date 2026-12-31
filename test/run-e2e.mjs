// All end-to-end tests at the same time, each in the real app with a userData folder of its own:
//   npm run test:e2e            (npm run test:e2e -- pairing: only those whose name has "pairing")
// Arguments that start with -- are given to Electron.
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const electron = createRequire(import.meta.url)('electron'); // the path of the program
const args = process.argv.slice(2);
const flags = args.filter((a) => a.startsWith('--')), wanted = args.filter((a) => !a.startsWith('--'));
const tests = readdirSync(import.meta.dirname)
  .filter((n) => /^e2e-.*\.cjs$/.test(n) && n !== 'e2e-app.cjs' && (!wanted.length || wanted.some((w) => n.includes(w))));
if (!tests.length) throw new Error('no such test: ' + wanted.join(' '));

const run = (name) => new Promise((resolve) => {
  const started = Date.now();
  const p = spawn(electron, [...flags, path.join(import.meta.dirname, name)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { out += d; });
  p.on('close', (code) => {
    console.log(`\n===== ${name}: ${code === 0 ? 'passed' : 'FAILED'} in ${Math.round((Date.now() - started) / 1000)} s\n${out.trim()}`);
    resolve(code === 0);
  });
});
const passed = await Promise.all(tests.map(run));
process.exit(passed.every(Boolean) ? 0 : 1);

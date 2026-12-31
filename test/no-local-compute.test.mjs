// V-C8 guard (PHASES.md section 9): the viewer READS what the phone supplies; the names of the old local computations must not come back.
// Run: node test/no-local-compute.test.mjs (plain Node, no crypto)
import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FORBIDDEN = [
  'motionVerdict', 'motionThresholds', 'vehicleSpeedMps', 'walkingSpeedMps',   // the motion check (V-C2)
  'analyzePhases', 'PHASE_CAT', 'accuracyByCategory', 'phase-accuracy',         // phase building and the accuracy column (V-C3, V-C6)
  'motionsOf', 'MOTION_COLORS',                                                 // motion derived from movement (V-C4)
  'findStillPeriods', 'stillLabel', 'STILL_MIN_MS', 'GAP_MAX_SPEED_MPS', 'GAP_MAX_MS',   // stays and the speed / time rules of gaps (V-C7)
];

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else if (/\.(mjs|js)$/.test(e.name)) out.push(p);
  }
  return out;
}

const files = walk(path.join(root, 'src'));
assert.ok(files.length > 10, 'src files found');
const hits = [];
for (const f of files) {
  const text = fs.readFileSync(f, 'utf8');
  for (const name of FORBIDDEN) if (text.includes(name)) hits.push(path.relative(root, f) + ': ' + name);
}
assert.deepStrictEqual(hits, [], 'removed local computations came back: ' + hits.join(', '));

// the viewer never reads `movement` to decide an activity or a colour: the only readers are the point details (a raw property row)
// and the backup diagnostic text. Nothing else in src/ may name it.
const movementUsers = files.filter((f) => /properties\??\.movement|props\.movement|\.movement\b/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(root, f).replace(/\\/g, '/'));
assert.deepStrictEqual(movementUsers.filter((f) => f !== 'src/backup-report.mjs'), [], 'movement read outside backup-report.mjs: ' + movementUsers.join(', '));

assert.ok(!fs.existsSync(path.join(root, 'src', 'phase-accuracy.mjs')), 'phase-accuracy module is gone');
console.log('no-local-compute guard OK (' + files.length + ' files, ' + FORBIDDEN.length + ' names)');

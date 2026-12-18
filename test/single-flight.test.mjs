// CR-B3: one refresh at a time, one unseal per file at a time.
import assert from 'assert';
import { makeSerialRunner, shareInFlight } from '../src/single-flight.mjs';

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

{
  let runs = 0, active = 0, maxActive = 0;
  const run = makeSerialRunner(async () => { runs++; active++; maxActive = Math.max(maxActive, active); await tick(20); active--; });
  const a = run();
  const timer1 = run({ ifIdle: true });   // the 30 s timer while a refresh runs: nothing more
  assert.strictEqual(timer1, a, 'the timer gets the running refresh');
  await a;
  assert.strictEqual(runs, 1, 'timer tick during a run adds no pass');
  const b = run();
  const c = run();                        // a state change during the run: one more pass after it
  const d = run();                        // ... only one, however many callers
  assert.strictEqual(b, c); assert.strictEqual(c, d);
  await d;
  assert.strictEqual(runs, 3, 'one extra pass for the callers during the run');
  assert.strictEqual(maxActive, 1, 'never two refreshes at once');
  await run();
  assert.strictEqual(runs, 4, 'idle again: a new call runs');
  console.log('makeSerialRunner: one at a time, timer skips, one follow-up pass for state changes: OK');
}

{
  // A failing pass frees the runner.
  let n = 0;
  const run = makeSerialRunner(async () => { n++; if (n === 1) throw new Error('boom'); });
  await assert.rejects(run(), /boom/);
  await run();
  assert.strictEqual(n, 2);
  console.log('makeSerialRunner: a failed pass does not block the next: OK');
}

{
  const m = new Map();
  let derivations = 0;
  const unseal = () => shareInFlight(m, 'p|t1', async () => { derivations++; await tick(20); return { env: derivations }; });
  const [x, y] = await Promise.all([unseal(), unseal()]);
  assert.strictEqual(derivations, 1, 'two callers share one derivation');
  assert.strictEqual(x, y);
  assert.strictEqual(m.size, 0, 'the key is free once settled');
  await unseal();
  assert.strictEqual(derivations, 2, 'a later call runs again (the result is cached by the caller, not here)');
  const bad = shareInFlight(m, 'k', async () => { throw new Error('bad seal'); });
  await assert.rejects(bad, /bad seal/);
  assert.strictEqual(m.size, 0, 'a failure frees the key too');
  console.log('shareInFlight: one promise per key, freed on settle: OK');
}
console.log('single-flight test OK');

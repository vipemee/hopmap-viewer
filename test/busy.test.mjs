/** V-D7: the waiting-indicator helper (fake timers, no DOM). */
import { createBusy } from '../src/busy.mjs';

let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.error('FAIL', m); } };

function fakeTimers() {
  let now = 0, next = 1;
  const q = new Map();
  return {
    setTimer: (fn, ms) => { const id = next++; q.set(id, { at: now + ms, fn }); return id; },
    clearTimer: (id) => { q.delete(id); },
    advance(ms) { now += ms; for (const [id, x] of [...q]) if (x.at <= now) { q.delete(id); x.fn(); } },
    pending: () => q.size,
  };
}

function make(delayMs = 400) {
  const ft = fakeTimers();
  const shown = [];
  const errors = [];
  const busy = createBusy({ render: (l) => shown.push(l.slice()), onError: (e) => errors.push(e), delayMs, setTimer: ft.setTimer, clearTimer: ft.clearTimer });
  return { ft, shown, errors, busy };
}

// a quick task never shows anything and leaves no timer
{
  const { ft, shown, busy } = make();
  await busy.run('Opening', async () => { ft.advance(300); });
  ok(shown.length === 0, 'quick task: nothing shown');
  ok(ft.pending() === 0, 'quick task: timer cleared');
  ok(busy.active() === 0, 'quick task: no task left');
}

// a slow task shows after 0.4 s with its text and disappears at the end
{
  const { ft, shown, busy } = make();
  await busy.run('Opening the phone copy...', async (t) => {
    ft.advance(399); ok(shown.length === 0, 'not yet at 399 ms');
    ft.advance(1); ok(JSON.stringify(shown) === '[["Opening the phone copy..."]]', 'shown at 400 ms');
    t.progress('Opening the phone copy... (2 of 5)');
    ok(shown.at(-1)[0].endsWith('(2 of 5)'), 'progress updates the line');
  });
  ok(shown.at(-1).length === 0, 'line removed at the end');
}

// failure: the line disappears, the error line is given, the error is rethrown (or swallowed)
{
  const { ft, shown, errors, busy } = make();
  let caught = null;
  try { await busy.run('Loading', async () => { ft.advance(500); throw new Error('boom'); }, { errorText: (e) => 'Failed: ' + e.message }); } catch (e) { caught = e; }
  ok(caught && caught.message === 'boom', 'rethrown');
  ok(errors.length === 1 && errors[0] === 'Failed: boom', 'error line');
  ok(shown.at(-1).length === 0, 'line removed after failure');
  const r = await busy.run('Loading', async () => { throw new Error('x'); }, { errorText: 'Plain', swallow: true });
  ok(r === undefined && errors.at(-1) === 'Plain', 'swallow + plain error text');
}

// a failure before the delay never shows the busy line, but still gives the error
{
  const { shown, errors, busy } = make();
  await busy.run('Quick', async () => { throw new Error('e'); }, { errorText: 'Err', swallow: true });
  ok(shown.length === 0 && errors.length === 1, 'fast failure: no flash, error line');
}

// two tasks at once: both lines, each removed on its own; delay 0 shows at once
{
  const { ft, shown, busy } = make();
  const a = busy.start('A', 400), b = busy.start('B', 0);
  ok(JSON.stringify(shown.at(-1)) === '["B"]', 'delay 0 shows at once');
  ft.advance(400);
  ok(JSON.stringify(shown.at(-1)) === '["A","B"]', 'both visible');
  b.end(); ok(JSON.stringify(shown.at(-1)) === '["A"]', 'B gone');
  a.end(); ok(shown.at(-1).length === 0, 'A gone');
  a.end(); // double end is harmless
}

// returns the value of the task
{
  const { busy } = make();
  ok((await busy.run('V', async () => 42)) === 42, 'value returned');
}

if (fails) { console.error(fails + ' failure(s)'); process.exit(1); }
console.log('busy.test.mjs: all passed');

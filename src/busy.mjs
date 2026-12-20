/**
 * V-D7: waiting indicators for long tasks. Pure logic (no DOM): the page gives show/hide callbacks.
 *
 *   const busy = createBusy({ render(lines), onError(text), delayMs: 400 });
 *   await busy.run('Opening the phone copy...', async (task) => { task.progress('Opening the phone copy... (2 of 5)'); ... });
 *
 * A task shows its line only if it lasts longer than delayMs (0.4 s), so quick actions never flash. The line is plain
 * text (no animation) and always disappears when the task ends, also on failure. On failure, `errorText(e)` (if the
 * caller gave it) is shown as an error line through onError and the error is rethrown unless `swallow` is set.
 * `delayMs: 0` shows the line at once: for work known to block the page (the caller then yields one frame, see nextFrame).
 */

/** Resolves after the browser had the chance to paint (two frames), or at the next tick without a window (tests). */
export function nextFrame(win = typeof window !== 'undefined' ? window : null) {
  if (win && typeof win.requestAnimationFrame === 'function') {
    return new Promise((res) => win.requestAnimationFrame(() => win.setTimeout(res, 0)));
  }
  return new Promise((res) => setTimeout(res, 0));
}

export function createBusy({ render, onError, delayMs = 400, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const tasks = new Map(); // id -> { label, shown, timer }
  let seq = 0;

  const lines = () => [...tasks.values()].filter((x) => x.shown).map((x) => x.label);
  const refresh = () => { if (render) render(lines()); };

  function start(label, delay) {
    const id = ++seq;
    const task = { label, shown: false, timer: null };
    tasks.set(id, task);
    const reveal = () => { task.timer = null; if (tasks.get(id) === task) { task.shown = true; refresh(); } };
    if (delay <= 0) reveal(); else task.timer = setTimer(reveal, delay);
    return {
      progress(text) { if (tasks.get(id) === task && task.label !== text) { task.label = text; if (task.shown) refresh(); } },
      end() {
        if (!tasks.has(id)) return;
        if (task.timer != null) clearTimer(task.timer);
        const was = task.shown;
        tasks.delete(id);
        if (was) refresh();
      },
    };
  }

  async function run(label, fn, opts = {}) {
    const h = start(label, opts.delayMs ?? delayMs);
    try {
      return await fn(h);
    } catch (e) {
      if (opts.errorText && onError) onError(typeof opts.errorText === 'function' ? opts.errorText(e) : String(opts.errorText));
      if (opts.swallow) return undefined;
      throw e;
    } finally {
      h.end();
    }
  }

  return { run, start, active: () => tasks.size, visible: lines };
}

/**
 * CR-B3: no duplicated refreshes and unseals. Each unseal of a sealed file costs a 600,000-iteration
 * PBKDF2; the 30 s refresh timer used to start a second download + derivation of the same files while the
 * first one (up to 30 s after a new base) was still running, and two showStore runs raced on the map.
 */

/**
 * One refresh at a time. run() while a refresh runs asks for ONE more pass after it (the state changed:
 * Forget, a new pairing...) and resolves when that pass is done; run({ ifIdle: true }) (the timer) does
 * nothing while a refresh runs. Re-entrant calls from inside the refresh must not await run() (deadlock).
 */
export function makeSerialRunner(fn) {
  let current = null;
  let again = false;
  return function run({ ifIdle = false } = {}) {
    if (current) {
      if (!ifIdle) again = true;
      return current;
    }
    current = (async () => {
      try {
        do { again = false; await fn(); } while (again);
      } finally {
        current = null;
      }
    })();
    return current;
  };
}

/** Shares one in-flight promise per key (memoize the promise, not the result): a second caller for the same
 *  key while the first runs gets the same promise; the key is free again once it settles. */
export function shareInFlight(map, key, fn) {
  const running = map.get(key);
  if (running) return running;
  const p = Promise.resolve().then(fn).finally(() => { if (map.get(key) === p) map.delete(key); });
  map.set(key, p);
  return p;
}

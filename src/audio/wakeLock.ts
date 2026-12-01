/**
 * Screen Wake Lock: optionally keeps the screen on while playing. The browser drops the
 * lock whenever the page is hidden, so it is requested again each time the page returns.
 * Nothing here ever throws or leaves a rejected promise unhandled.
 */

export const wakeLockSupported: boolean =
  typeof navigator !== 'undefined' && typeof document !== 'undefined' && 'wakeLock' in navigator;

const listeners = new Set<(active: boolean) => void>();
let wanted = false;
let sentinel: WakeLockSentinel | null = null;
let requesting = false;
let reported = false;

function report(active: boolean): void {
  if (active === reported) return;
  reported = active;
  for (const listener of [...listeners]) {
    try {
      listener(active);
    } catch {
      /* a listener must not break the lock handling */
    }
  }
}

function release(): void {
  const held = sentinel;
  sentinel = null;
  if (held) held.release().catch(() => undefined);
  report(false);
}

async function acquire(): Promise<void> {
  requesting = true;
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (!wanted) {
      // Turned off while the request was pending.
      lock.release().catch(() => undefined);
      return;
    }
    sentinel = lock;
    lock.addEventListener('release', () => {
      // Released by the system (page hidden, battery saver): re-requested when visible again.
      if (sentinel !== lock) return;
      sentinel = null;
      report(false);
    });
    report(true);
  } catch {
    // Refused (low battery, power-save mode, page not visible): simply not active.
    report(false);
  } finally {
    requesting = false;
  }
}

function sync(): void {
  if (!wakeLockSupported) return;
  if (!wanted) {
    if (sentinel) release();
    return;
  }
  if (sentinel || requesting || document.visibilityState !== 'visible') return;
  void acquire();
}

if (wakeLockSupported) {
  document.addEventListener('visibilitychange', sync);
}

export function setWakeLockWanted(value: boolean): void {
  wanted = Boolean(value);
  try {
    sync();
  } catch {
    /* never throws */
  }
}

export function onWakeLockChange(cb: (active: boolean) => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

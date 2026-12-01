import { useCallback, useSyncExternalStore } from 'react';
import type { BoothState } from './api';
import { checkSleepDeadline, getState, subscribe } from './store';

/**
 * Subscribe to a slice of the state. The selector must return a referentially stable value
 * (a primitive or an object that lives in the state), never a freshly built object/array.
 */
export function useBooth<T>(selector: (state: BoothState) => T): T {
  const getSnapshot = (): T => selector(getState());
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

const selectTimerEndsAt = (state: BoothState): number | null => state.timerEndsAt;

/** Margin after a second boundary, so a timeout that fires a hair early still sees the new second. */
const TICK_MARGIN_MS = 20;

/** Whole seconds left, rounded up, in ms: 15:00 shows for the full first second and 0 only at the end. */
function remainingMs(endsAt: number): number {
  return Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)) * 1000;
}

/**
 * Milliseconds left on the sleep timer (a multiple of 1000), or null when no timer is running.
 * Always derived from Date.now(), never from a counter, so it stays right after the page was
 * throttled or frozen in the background. Ticks only while a timer runs and the page is visible.
 */
export function useRemainingMs(): number | null {
  const endsAt = useBooth(selectTimerEndsAt);

  const subscribeToClock = useCallback(
    (notify: () => void): (() => void) => {
      if (endsAt === null) return () => {};
      let timer: ReturnType<typeof setTimeout> | undefined;
      let closed = false;

      const cancel = (): void => {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
      };
      const schedule = (): void => {
        cancel();
        const left = endsAt - Date.now();
        if (closed || left <= 0 || document.visibilityState === 'hidden') return;
        // Wake up just after the next whole-second boundary of the remaining time.
        timer = setTimeout(tick, ((left - 1) % 1000) + 1 + TICK_MARGIN_MS);
      };
      const tick = (): void => {
        timer = undefined;
        notify();
        // May stop playback and clear timerEndsAt, which tears this subscription down.
        checkSleepDeadline();
        schedule();
      };
      const resync = (): void => {
        cancel();
        tick();
      };

      schedule();
      document.addEventListener('visibilitychange', resync);
      window.addEventListener('pageshow', resync);
      window.addEventListener('focus', resync);
      return () => {
        closed = true;
        cancel();
        document.removeEventListener('visibilitychange', resync);
        window.removeEventListener('pageshow', resync);
        window.removeEventListener('focus', resync);
      };
    },
    [endsAt],
  );

  const getSnapshot = useCallback(
    (): number | null => (endsAt === null ? null : remainingMs(endsAt)),
    [endsAt],
  );

  return useSyncExternalStore(subscribeToClock, getSnapshot, getSnapshot);
}

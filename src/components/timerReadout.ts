import { FADE_OUT_MINUTES, MINUTE_MS } from '../config';
import { useBooth, useRemainingMs } from '../state/useBooth';

const FADE_OUT_MS = FADE_OUT_MINUTES * MINUTE_MS;

/** mm:ss, rounded up so the clock reads 00:00 only when the time is really over. */
export function formatClock(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export interface TimerReadout {
  /** A countdown is in progress. */
  running: boolean;
  /** The countdown is inside its final fade-out stretch. */
  fading: boolean;
  /** Time left while running; otherwise the selected duration, or "∞" for no limit. */
  text: string;
}

/** Re-renders the caller about once per second while a countdown is running. */
export function useTimerReadout(): TimerReadout {
  const remaining = useRemainingMs();
  const timerMinutes = useBooth((s) => s.timerMinutes);

  if (remaining !== null) {
    return { running: true, fading: remaining <= FADE_OUT_MS, text: formatClock(remaining) };
  }
  return {
    running: false,
    fading: false,
    text: timerMinutes === null ? '∞' : formatClock(timerMinutes * MINUTE_MS),
  };
}

/**
 * Sleep fade: the last minutes before the sleep-timer deadline fade out to silence.
 *
 * The whole fade is written on the sleep gain as automation on the audio clock, so it keeps
 * running with the screen locked, when no JavaScript timer can be trusted. The deadline is
 * a wall-clock time, though, and the audio clock stops whenever the context is suspended
 * or interrupted, so sync() is called again every time the two may have drifted apart; it
 * rewrites the automation only when it is actually off.
 */
import type { Envelope } from './params';

/** Time to glide onto the (re)computed curve for small corrections and downward moves. */
const BLEND_SECONDS = 0.25;
/**
 * Time to come back up from silence to full level when the timer is extended or cancelled
 * in the middle of the fade. The actual time is proportional to the distance left to
 * travel, so a re-sync half-way through a rise continues it rather than restarting it.
 */
const RISE_SECONDS = 6;
const RISE_SEGMENTS = 20;
/** Linear segments approximating the fade curve (error below −70 dB). */
const SEGMENTS = 60;
const MIN_FADE_SECONDS = 0.05;
const DRIFT_TOLERANCE_SECONDS = 0.05;

type Written = 'open' | { end: number; fade: number } | null;

/**
 * Joins `level` (the curve the gain should follow, never rising with time) from wherever
 * the gain is, without a jump. Returns the context time at which the curve is reached.
 *
 * Downward moves and small corrections take BLEND_SECONDS. A move up out of the fade is a
 * different matter: the room is nearly silent and a baby is falling asleep in it, so the
 * level returns over several seconds, and with the same law as the fade itself (linear in
 * the square root of the gain, eased at both ends). A plain linear ramp from −28 dB would
 * deliver most of its loudness change in the first instants.
 */
function approach(gain: Envelope, now: number, level: (time: number) => number): number {
  const from = gain.hold(now);
  const blendEnd = now + BLEND_SECONDS;
  const blendTarget = level(blendEnd);
  if (blendTarget > from) {
    const fromRoot = Math.sqrt(Math.max(0, from));
    const rise = RISE_SECONDS * (Math.sqrt(blendTarget) - fromRoot);
    if (rise > BLEND_SECONDS) {
      const riseEnd = now + rise;
      // The curve may already be falling by then: aim at where it will be.
      const target = level(riseEnd);
      if (target > from) {
        const targetRoot = Math.sqrt(target);
        for (let i = 1; i <= RISE_SEGMENTS; i++) {
          const u = i / RISE_SEGMENTS;
          const eased = 0.5 - 0.5 * Math.cos(Math.PI * u);
          const root = fromRoot + (targetRoot - fromRoot) * eased;
          gain.lineTo(i === RISE_SEGMENTS ? target : root * root, now + rise * u);
        }
        return riseEnd;
      }
      // The curve comes down to the current value before a gentle rise could meet it
      // (a deadline only seconds away): stay put and let the curve arrive, no swell.
      let above = blendEnd;
      let below = riseEnd;
      for (let i = 0; i < 40; i++) {
        const middle = (above + below) / 2;
        if (level(middle) > from) above = middle;
        else below = middle;
      }
      gain.lineTo(from, below);
      return below;
    }
  }
  gain.lineTo(blendTarget, blendEnd);
  return blendEnd;
}

export class SleepFade {
  private deadline: number | null = null;
  private fadeMs = 0;
  /** What is currently scheduled on the gain: 'open' = 1 (or on its way there), null = unknown. */
  private written: Written = 'open';
  /** Context time at which an 'open' gain actually sits at 1 (a release may still be rising). */
  private settledAt = 0;

  set(endsAt: number, fadeMs: number): void {
    this.deadline = endsAt;
    this.fadeMs = Number.isFinite(fadeMs) ? Math.max(0, fadeMs) : 0;
  }

  clear(): void {
    this.deadline = null;
  }

  /** Call when the envelope is a fresh one (a rebuilt graph): it sits at 1, nothing scheduled. */
  reset(): void {
    this.written = 'open';
    this.settledAt = 0;
  }

  /**
   * Makes the gain match the deadline. `now` is the context time; `silent` means nothing
   * is audible right now, so the gain may jump straight to where it belongs; otherwise it
   * glides there.
   */
  sync(now: number, gain: Envelope, silent: boolean): void {
    if (this.deadline === null) {
      // Already open. While audible, a release that is still rising is left to finish;
      // in silence it is completed at once, so the next play starts at full level.
      if (this.written === 'open' && (!silent || now >= this.settledAt)) return;
      this.written = null;
      if (silent) {
        gain.jump(1, now);
        this.settledAt = 0;
      } else {
        this.settledAt = approach(gain, now, () => 1);
      }
      this.written = 'open';
      return;
    }

    const fade = Math.max(MIN_FADE_SECONDS, this.fadeMs / 1000);
    // The deadline expressed on the audio clock, as of this instant.
    const end = now + (this.deadline - Date.now()) / 1000;
    const written = this.written;
    if (
      !silent &&
      written !== null &&
      written !== 'open' &&
      written.fade === fade &&
      Math.abs(written.end - end) < DRIFT_TOLERANCE_SECONDS
    ) {
      return;
    }

    /*
     * Gain = (time left / fade length)². A linear amplitude ramp sounds like "nothing
     * happens, then it drops"; the square spreads the perceived change over the whole fade
     * and lands softly on silence.
     */
    const level = (time: number): number => {
      const left = end - time;
      if (left <= 0) return 0;
      if (left >= fade) return 1;
      const u = left / fade;
      return u * u;
    };

    // Unknown until the rewrite completes: a failure half-way forces a rewrite next time.
    this.written = null;
    let cursor = now;
    if (silent) {
      gain.jump(level(now), now);
    } else {
      // Join the curve without a jump: quickly when it is close or below, slowly when the
      // timer was extended during the fade and the level has to come back up.
      cursor = approach(gain, now, level);
    }

    const fadeStart = end - fade;
    if (fadeStart > cursor) {
      // Hold full level until the fade begins.
      gain.lineTo(1, fadeStart);
      cursor = fadeStart;
    }
    if (end > cursor) {
      for (let i = 1; i <= SEGMENTS; i++) {
        const knot = fadeStart + (fade * i) / SEGMENTS;
        if (knot <= cursor + 1e-4) continue;
        gain.lineTo(i === SEGMENTS ? 0 : level(knot), knot);
      }
    }
    this.written = { end, fade };
  }
}

/**
 * AudioParam automation helpers.
 *
 * Two families of params exist in the engine, and their event types are never mixed:
 *
 *  - fader-like params (channel gains, master) only ever receive setTargetAtTime, which
 *    always starts from whatever the value is at that instant: it needs no cancelling and
 *    cannot jump, even when called on every pointer move;
 *
 *  - fade-like params (transport, sleep fade) are driven through an Envelope: an anchor
 *    plus chains of linear ramps, which reach their target exactly (0 really is 0).
 *
 * setValueCurveAtTime is avoided on purpose: it throws when anything overlaps it and old
 * WebKit builds snap back to the previous value when the curve ends.
 */

const FADE_SEGMENTS = 16;

/** Exponential approach to `target`. Safe to call on every pointer move. */
export function smoothTo(param: AudioParam, target: number, time: number, timeConstant: number): void {
  try {
    param.setTargetAtTime(target, time, Math.max(0.002, timeConstant));
  } catch {
    /* ignored */
  }
}

/** Drops all automation and jumps to `value`. Only for moments when the output is silent. */
export function setNow(param: AudioParam, value: number, time: number): void {
  try {
    param.cancelScheduledValues(0);
    param.setValueAtTime(value, time);
  } catch {
    try {
      param.value = value;
    } catch {
      /* ignored */
    }
  }
}

interface Point {
  t: number;
  v: number;
}

/**
 * A param driven only by piecewise-linear automation, with a JavaScript copy of that
 * automation. Interrupting a fade needs the value "right now", and reading it back from
 * the param is not dependable: some browsers return the last value set rather than the
 * automated one, and all of them return a stale one while the context is suspended.
 * The copy gives the exact value at any context time instead.
 */
export class Envelope {
  private readonly param: AudioParam;
  private points: Point[];

  constructor(param: AudioParam, initial: number) {
    this.param = param;
    param.value = initial;
    this.points = [{ t: 0, v: initial }];
  }

  valueAt(time: number): number {
    const points = this.points;
    let index = 0;
    while (index + 1 < points.length && points[index + 1].t <= time) index++;
    const from = points[index];
    const to = points[index + 1];
    if (!to || time <= from.t || to.t <= from.t) return from.v;
    return from.v + ((to.v - from.v) * (time - from.t)) / (to.t - from.t);
  }

  /** True when the value is 0 at `time` and nothing scheduled will raise it. */
  restsAtZero(time: number): boolean {
    if (this.valueAt(time) !== 0) return false;
    return this.points.every((point) => point.t <= time || point.v === 0);
  }

  /** Cuts whatever is scheduled from `time` on and anchors the value it has there. */
  hold(time: number): number {
    const value = this.valueAt(time);
    const param = this.param;
    try {
      // Not in every browser; cancelScheduledValues plus the anchor below is equivalent.
      if (typeof param.cancelAndHoldAtTime === 'function') param.cancelAndHoldAtTime(time);
      else param.cancelScheduledValues(time);
    } catch {
      try {
        param.cancelScheduledValues(time);
      } catch {
        /* nothing left to cancel */
      }
    }
    // Without an explicit anchor a ramp would start from the previous event, however old.
    param.setValueAtTime(value, time);
    this.points = [{ t: time, v: value }];
    return value;
  }

  /** Drops all automation and jumps. Only for moments when the output is silent. */
  jump(value: number, time: number): void {
    setNow(this.param, value, time);
    this.points = [{ t: time, v: value }];
  }

  /** Appends a linear segment. `time` must not be earlier than the previous point. */
  lineTo(value: number, time: number): void {
    this.param.linearRampToValueAtTime(value, time);
    this.points.push({ t: time, v: value });
  }

  /**
   * Smooth fade from the current value (raised-cosine shape: no slope discontinuity at
   * either end, exact target at the end). Returns the context time at which it ends.
   */
  fadeTo(target: number, time: number, duration: number): number {
    const from = this.hold(time);
    if (!(duration > 0) || from === target) {
      this.jump(target, time);
      return time;
    }
    for (let i = 1; i <= FADE_SEGMENTS; i++) {
      const u = i / FADE_SEGMENTS;
      const value = i === FADE_SEGMENTS ? target : from + (target - from) * (0.5 - 0.5 * Math.cos(Math.PI * u));
      this.lineTo(value, time + duration * u);
    }
    return time + duration;
  }
}

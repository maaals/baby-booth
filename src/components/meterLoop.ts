import { useEffect } from 'react';
import { actions } from '../state/store';
import type { MeterTarget } from '../types';

/**
 * One requestAnimationFrame loop for every LED meter on the desk.
 * Levels are polled from the store and written straight to the DOM (a class per
 * segment), never through React state.
 */

interface Meter {
  target: MeterTarget;
  /** Segments ordered from the lowest level to the highest. */
  segs: HTMLElement[];
  /** Number of segments currently lit in the DOM. */
  lit: number;
  /** Level currently shown, 0..1. */
  shown: number;
}

/** 'run': follow the audio. 'drain': let the meters fall to zero, then sleep. 'halt': off now. */
type Mode = 'run' | 'drain' | 'halt';

const ON_CLASS = 'is-on';
/** Full-scale drop per second, so meters fall instead of snapping off on stop. */
const FALL_PER_SECOND = 2.4;
const FLOOR = 0.02;
/**
 * A segment only changes once the level is this fraction of a segment past the point
 * where plain rounding would flip it. Segments switch with no fade (a fade per segment
 * costs a repaint on nearly every frame), and without this a level resting on a boundary
 * would make its segment blink.
 */
const HYSTERESIS = 0.25;
/**
 * The meters are redrawn about 30 times a second whatever the display rate (the ballistics
 * use real elapsed time). Below the 33.3 ms of two 60 Hz frames, whose spacing jitters.
 */
const MIN_FRAME_MS = 28;

/** Segments to light for `shown` (0..1), given how many are lit now. */
function segmentsFor(shown: number, count: number, lit: number): number {
  if (shown < FLOOR) return 0;
  const scaled = shown * count;
  const clampCount = (n: number): number => Math.min(count, Math.max(1, n));
  const plain = clampCount(Math.round(scaled));
  if (plain > lit) return Math.max(lit, clampCount(Math.round(scaled - HYSTERESIS)));
  if (plain < lit) return Math.min(lit, clampCount(Math.round(scaled + HYSTERESIS)));
  return lit;
}

const meters = new Set<Meter>();
let mode: Mode = 'halt';
let raf = 0;
let lastTime = 0;

function paint(meter: Meter, lit: number): void {
  if (lit === meter.lit) return;
  const turnOn = lit > meter.lit;
  const from = Math.min(lit, meter.lit);
  const to = Math.max(lit, meter.lit);
  for (let i = from; i < to; i++) meter.segs[i]?.classList.toggle(ON_CLASS, turnOn);
  meter.lit = lit;
}

function schedule(): void {
  if (!raf) raf = requestAnimationFrame(frame);
}

function frame(now: number): void {
  raf = 0;
  if (lastTime && now - lastTime < MIN_FRAME_MS) {
    // Too soon: skip this display frame, keeping the time of the last one drawn.
    schedule();
    return;
  }
  const dt = lastTime ? Math.min(0.1, (now - lastTime) / 1000) : 0;
  lastTime = now;

  let anyLit = false;
  for (const meter of meters) {
    let level = 0;
    if (mode === 'run') {
      const raw = actions.getLevel(meter.target);
      level = raw > 0 ? Math.min(1, raw) : 0; // also maps NaN to 0
    }
    meter.shown = level >= meter.shown ? level : Math.max(level, meter.shown - FALL_PER_SECOND * dt);

    const lit = segmentsFor(meter.shown, meter.segs.length, meter.lit);
    paint(meter, lit);
    if (lit > 0) anyLit = true;
  }

  if (mode === 'run' || (mode === 'drain' && anyLit)) schedule();
  else lastTime = 0;
}

function setMode(next: Mode): void {
  mode = next;
  if (next === 'halt') {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    lastTime = 0;
    for (const meter of meters) {
      meter.shown = 0;
      paint(meter, 0);
    }
    return;
  }
  schedule();
}

/** Adds a meter to the shared loop. Returns the function that removes it. */
export function registerMeter(target: MeterTarget, segs: HTMLElement[]): () => void {
  for (const seg of segs) seg.classList.remove(ON_CLASS);
  const meter: Meter = { target, segs, lit: 0, shown: 0 };
  meters.add(meter);
  if (mode === 'run') schedule();
  return () => {
    meters.delete(meter);
  };
}

/**
 * Drives the shared loop. It runs only while audio is playing, the page is visible and
 * the desk is on screen (`suspended` is true in night mode).
 */
export function useMeterLoop(playing: boolean, suspended: boolean): void {
  useEffect(() => {
    const sync = () => {
      setMode(suspended || document.hidden ? 'halt' : playing ? 'run' : 'drain');
    };
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => {
      document.removeEventListener('visibilitychange', sync);
    };
  }, [playing, suspended]);

  useEffect(() => () => setMode('halt'), []);
}

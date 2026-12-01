import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, MouseEvent } from 'react';
import { actions } from '../state/store';
import { useBooth } from '../state/useBooth';
import { useTimerReadout } from './timerReadout';

const DOUBLE_TAP_MS = 450;
const DOUBLE_TAP_RADIUS_PX = 48;
/**
 * OLED protection: the readout wanders inside a ±14 × ±26 px box, one pixel per axis at a
 * time. A one-pixel step of dim text on black cannot be seen, so it needs no transition,
 * and a transition is what must be avoided here: a slow glide keeps the compositor
 * producing a frame on every refresh of a screen that should be standing still.
 */
const DRIFT_INTERVAL_MS = 15_000;
const DRIFT_X_PX = 14;
const DRIFT_Y_PX = 26;
const NIGHT_CLASS = 'is-night';

/** 0, 1 … amplitude … 0 … −amplitude … 0: a triangle wave that moves one unit per step. */
function triangle(step: number, amplitude: number): number {
  const phase = step % (amplitude * 4);
  if (phase <= amplitude) return phase;
  if (phase <= amplitude * 3) return amplitude * 2 - phase;
  return phase - amplitude * 4;
}

/**
 * Near-black screen with only the time left and a stop control.
 * Mounted only while night mode is on.
 */
export function NightMode() {
  const playing = useBooth((s) => s.playing);
  const { running, text } = useTimerReadout();

  // Read during the first render: once the desk turns inert the opener has already lost focus.
  const [opener] = useState<Element | null>(() => document.activeElement);
  const rootRef = useRef<HTMLDivElement>(null);
  const lastTap = useRef<{ time: number; x: number; y: number } | null>(null);
  const [driftStep, setDriftStep] = useState(0);

  useEffect(() => {
    document.documentElement.classList.add(NIGHT_CLASS);
    rootRef.current?.focus({ preventScroll: true });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      actions.setNightMode(false);
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.documentElement.classList.remove(NIGHT_CLASS);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [opener]);

  useEffect(() => {
    const id = window.setInterval(() => setDriftStep((step) => step + 1), DRIFT_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, []);

  const onBackgroundClick = (e: MouseEvent<HTMLDivElement>) => {
    if (e.target instanceof Element && e.target.closest('button')) return;
    const previous = lastTap.current;
    const tap = { time: e.timeStamp, x: e.clientX, y: e.clientY };
    if (
      previous &&
      tap.time - previous.time <= DOUBLE_TAP_MS &&
      Math.hypot(tap.x - previous.x, tap.y - previous.y) <= DOUBLE_TAP_RADIUS_PX
    ) {
      lastTap.current = null;
      actions.setNightMode(false);
      return;
    }
    lastTap.current = tap;
  };

  const stop = () => {
    actions.stop();
    actions.setNightMode(false);
  };

  const back = () => actions.setNightMode(false);

  // The two axes have different periods, so the path covers the box instead of retracing a line.
  const drift = {
    '--dx': `${triangle(driftStep, DRIFT_X_PX)}px`,
    '--dy': `${triangle(driftStep, DRIFT_Y_PX)}px`,
  } as CSSProperties;

  const readout = running ? text : playing ? '∞' : 'Parado';
  const readoutLabel = running
    ? `Tiempo restante: ${text}`
    : playing
      ? 'Sonando sin límite de tiempo'
      : 'Parado';

  return (
    <div
      ref={rootRef}
      className="night"
      role="dialog"
      aria-modal="true"
      aria-label="Modo noche"
      tabIndex={-1}
      onClick={onBackgroundClick}
    >
      <div className="night__drift" style={drift}>
        <div
          className={running || playing ? 'night__clock' : 'night__clock night__clock--text'}
          role="timer"
          aria-label={readoutLabel}
        >
          <span aria-hidden="true">{readout}</span>
        </div>
        <button type="button" className="night__stop" onClick={stop}>
          {playing ? 'Stop' : 'Volver'}
          <span className="sr-only">{playing ? ' (parar y salir del modo noche)' : ' a la cabina'}</span>
        </button>
        {/* For the eyes only: to a screen reader a double tap means "activate", not this. */}
        <p className="night__hint" aria-hidden="true">
          Doble toque para volver
        </p>
        {/*
          The way back without stopping the sound, for whoever cannot double-tap: a screen
          reader turns a double tap into one click, and a keyboard has no tap at all. It is
          a real button, but it only shows while it has keyboard focus: the screen keeps to
          the time, Stop and the hint, with no second target to hit by mistake in the dark.
        */}
        {playing && (
          <button type="button" className="night__back" onClick={back}>
            Volver a la cabina<span className="sr-only"> sin parar el sonido</span>
          </button>
        )}
      </div>
    </div>
  );
}

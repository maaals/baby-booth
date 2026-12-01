import { memo, useCallback, useRef } from 'react';
import type { CSSProperties } from 'react';
import { useSlider } from './useSlider';

interface FaderProps {
  /** Accessible name, e.g. "Volumen de Ruido blanco". */
  label: string;
  /** Position 0..1. */
  value: number;
  /** Must be a stable reference: the fader is memoized. */
  onChange: (value: number) => void;
  orientation: 'vertical' | 'horizontal';
}

const snap = (value: number) => Math.round(value * 1000) / 1000;

export const Fader = memo(function Fader({ label, value, onChange, orientation }: FaderProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const capRef = useRef<HTMLSpanElement>(null);
  const vertical = orientation === 'vertical';

  const travel = useCallback(() => {
    const track = trackRef.current;
    const cap = capRef.current;
    if (!track || !cap) return 1;
    const t = track.getBoundingClientRect();
    const c = cap.getBoundingClientRect();
    return vertical ? t.height - c.height : t.width - c.width;
  }, [vertical]);

  const { dragging, keys, pointer } = useSlider({
    value,
    min: 0,
    max: 1,
    step: 0.02,
    pageStep: 0.1,
    axis: vertical ? 'y' : 'x',
    travel,
    snap,
    onChange,
  });

  const position = Math.min(1, Math.max(0, value));
  const percent = Math.round(position * 100);

  return (
    <div
      ref={trackRef}
      className={vertical ? 'fader fader--v' : 'fader fader--h'}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-orientation={orientation}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={`${percent} %`}
      data-dragging={dragging || undefined}
      style={{ '--v': position } as CSSProperties}
      {...keys}
    >
      <span className="fader__ticks" aria-hidden="true" />
      <span className="fader__slot" aria-hidden="true" />
      <span ref={capRef} className="fader__cap" aria-hidden="true">
        <span className="fader__index" />
      </span>
      {/*
        The only part that answers to a finger. On a vertical fader it is a pad around the
        cap, not the whole lane: the panels below the desk are reached by scrolling, a
        scroll swipe moves the finger up, and up is "louder". A swipe that lands on the
        bare lane must scroll the page, not raise a channel. Its extent is set in CSS.
      */}
      <span className="fader__grab" aria-hidden="true" {...pointer} />
    </div>
  );
});

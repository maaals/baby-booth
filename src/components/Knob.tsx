import { memo } from 'react';
import type { CSSProperties } from 'react';
import { useSlider } from './useSlider';

interface KnobProps {
  label: string;
  value: number;
  min: number;
  max: number;
  /** Text for assistive tech, e.g. "60 pulsaciones por minuto". */
  valueText: string;
  /** Must be a stable reference: the knob is memoized. */
  onChange: (value: number) => void;
}

/** Vertical drag distance that sweeps the whole range. */
const TRAVEL_PX = 180;
const SWEEP_DEG = 270;
const TICK_COUNT = 11;
const TICK_ANGLES = Array.from(
  { length: TICK_COUNT },
  (_, i) => -SWEEP_DEG / 2 + (SWEEP_DEG * i) / (TICK_COUNT - 1),
);

const travel = () => TRAVEL_PX;

export const Knob = memo(function Knob({ label, value, min, max, valueText, onChange }: KnobProps) {
  const { dragging, keys, pointer } = useSlider({
    value,
    min,
    max,
    step: 1,
    pageStep: 5,
    axis: 'y',
    travel,
    snap: Math.round,
    onChange,
  });

  const ratio = max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) : 0;
  const angle = -SWEEP_DEG / 2 + SWEEP_DEG * ratio;

  return (
    <div
      className="knob"
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={valueText}
      data-dragging={dragging || undefined}
      style={{ '--angle': `${angle}deg` } as CSSProperties}
      {...keys}
      {...pointer}
    >
      <span className="knob__ticks" aria-hidden="true">
        {TICK_ANGLES.map((deg) => (
          <span key={deg} className="knob__tick" style={{ '--a': `${deg}deg` } as CSSProperties} />
        ))}
      </span>
      <span className="knob__cap" aria-hidden="true">
        <span className="knob__pointer" />
      </span>
    </div>
  );
});

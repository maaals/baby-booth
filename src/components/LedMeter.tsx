import { memo, useEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import type { MeterTarget } from '../types';
import { registerMeter } from './meterLoop';

interface LedMeterProps {
  target: MeterTarget;
  segments?: number;
}

/**
 * Column (or row) of LED segments. Purely decorative for assistive tech.
 * The segments are lit by the shared meter loop, not by React.
 */
export const LedMeter = memo(function LedMeter({ target, segments = 12 }: LedMeterProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    return registerMeter(target, Array.from(el.children) as HTMLElement[]);
  }, [target, segments]);

  return (
    <div ref={ref} className="meter" aria-hidden="true">
      {Array.from({ length: segments }, (_, i) => (
        <span
          key={i}
          className="meter__seg"
          data-hot={i >= segments - 2 || undefined}
          style={{ '--k': segments > 1 ? i / (segments - 1) : 1 } as CSSProperties}
        />
      ))}
    </div>
  );
});

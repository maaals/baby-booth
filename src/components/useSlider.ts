import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';

export interface SliderOptions {
  value: number;
  min: number;
  max: number;
  /** Keyboard arrow step. */
  step: number;
  /** Keyboard PageUp/PageDown step. */
  pageStep: number;
  /** 'x': dragging right increases. 'y': dragging up increases. */
  axis: 'x' | 'y';
  /** Pixels of pointer travel that cover min..max. Measured when a drag starts. */
  travel: () => number;
  /** Rounds a raw value to one the control can represent. */
  snap?: (value: number) => number;
  onChange: (value: number) => void;
}

interface Drag {
  pointerId: number;
  /** Pointer coordinate the drag is measured from. */
  coord: number;
  /** Value the control had at `coord`. */
  value: number;
  travel: number;
  /** False until the pointer has moved past the slop, so a resting finger changes nothing. */
  armed: boolean;
}

const SLOP_PX = 3;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * Interaction core shared by faders and knobs.
 *
 * Dragging is relative: the value moves by the distance travelled from wherever the
 * pointer landed. Touching the control never sets the value from the touch position,
 * because a jump in volume is exactly what must not happen next to a sleeping baby.
 *
 * For the same reason the element that takes the pointer handlers must not be something a
 * page-scroll swipe can land on by accident: see the grab pad in Fader.tsx.
 */
export function useSlider(options: SliderOptions) {
  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
  });

  const drag = useRef<Drag | null>(null);
  const [dragging, setDragging] = useState(false);

  const commit = useCallback((raw: number) => {
    const o = latest.current;
    const clamped = clamp(raw, o.min, o.max);
    const next = o.snap ? o.snap(clamped) : clamped;
    if (next !== o.value) o.onChange(next);
  }, []);

  const onPointerDown = useCallback((e: PointerEvent<HTMLElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const el = e.currentTarget;
    // A second finger is ignored, unless the first drag lost its capture without telling us.
    if (drag.current && el.hasPointerCapture(drag.current.pointerId)) return;
    const o = latest.current;
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // Capture is best effort; the drag still works while the pointer stays over the control.
    }
    drag.current = {
      pointerId: e.pointerId,
      coord: o.axis === 'y' ? e.clientY : e.clientX,
      value: o.value,
      travel: Math.max(1, o.travel()),
      armed: false,
    };
    setDragging(true);
  }, []);

  const onPointerMove = useCallback(
    (e: PointerEvent<HTMLElement>) => {
      const d = drag.current;
      if (!d || d.pointerId !== e.pointerId) return;
      const o = latest.current;
      const coord = o.axis === 'y' ? e.clientY : e.clientX;

      if (!d.armed) {
        if (Math.abs(coord - d.coord) < SLOP_PX) return;
        // Re-anchor where the slop was exceeded so arming does not produce a step.
        d.armed = true;
        d.coord = coord;
        d.value = o.value;
        return;
      }

      const delta = o.axis === 'y' ? d.coord - coord : coord - d.coord;
      const raw = d.value + (delta / d.travel) * (o.max - o.min);
      if (raw < o.min || raw > o.max) {
        // Re-anchor at the end stop so reversing direction responds immediately.
        d.coord = coord;
        d.value = clamp(raw, o.min, o.max);
      }
      commit(raw);
    },
    [commit],
  );

  const endDrag = useCallback((e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    drag.current = null;
    setDragging(false);
    const el = e.currentTarget;
    if (el.hasPointerCapture(e.pointerId)) {
      try {
        el.releasePointerCapture(e.pointerId);
      } catch {
        // Already released.
      }
    }
  }, []);

  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLElement>) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const o = latest.current;
      let next: number;
      switch (e.key) {
        case 'ArrowUp':
        case 'ArrowRight':
          next = o.value + o.step;
          break;
        case 'ArrowDown':
        case 'ArrowLeft':
          next = o.value - o.step;
          break;
        case 'PageUp':
          next = o.value + o.pageStep;
          break;
        case 'PageDown':
          next = o.value - o.pageStep;
          break;
        case 'Home':
          next = o.min;
          break;
        case 'End':
          next = o.max;
          break;
        default:
          return;
      }
      e.preventDefault();
      commit(next);
    },
    [commit],
  );

  /*
   * Two groups, because they do not always belong on the same element: the keyboard
   * handler goes on the element that has the slider role and the focus, the pointer
   * handlers on whatever part of the control is meant to be grabbed (the pointer is
   * captured by the element they are bound to).
   */
  return {
    dragging,
    keys: { onKeyDown },
    pointer: {
      onPointerDown,
      onPointerMove,
      onPointerUp: endDrag,
      onPointerCancel: endDrag,
      onLostPointerCapture: endDrag,
    },
  };
}

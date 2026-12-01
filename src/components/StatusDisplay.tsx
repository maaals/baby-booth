import { memo } from 'react';
import { useBooth } from '../state/useBooth';
import { PlayIcon, StopIcon } from './Icons';
import { useTimerReadout } from './timerReadout';

/** Same wording as the lock-screen title in state/store.ts (LIVE_MIX_TITLE). */
const NO_SET_NAME = 'Mezcla en directo';

/** Main LCD: active set, playback state and time left. */
export const StatusDisplay = memo(function StatusDisplay() {
  const playing = useBooth((s) => s.playing);
  const sets = useBooth((s) => s.sets);
  const activeSetId = useBooth((s) => s.activeSetId);
  const modified = useBooth((s) => s.activeSetModified);
  const { running, fading, text } = useTimerReadout();

  const activeSet = activeSetId === null ? undefined : sets.find((set) => set.id === activeSetId);
  const name = activeSet ? activeSet.name : NO_SET_NAME;
  const stateWord = playing ? 'Sonando' : 'Parado';

  // Coarse changes only: the ticking clock is deliberately left out of the live regions.
  const playbackAnnouncement = playing ? (fading ? 'Fade out en curso' : 'Sonando') : 'Parado';
  const setAnnouncement = activeSet ? `Set: ${activeSet.name}` : NO_SET_NAME;

  return (
    <div className="lcd status" role="group" aria-label="Estado de la cabina">
      <div className="status__line" aria-hidden="true">
        <span className="status__tag">SET</span>
        <span className="status__name">
          {name}
          {activeSet && modified ? ' *' : ''}
        </span>
      </div>
      <div className="status__line status__line--main" aria-hidden="true">
        <span className="status__state" data-on={playing || undefined}>
          {playing ? <PlayIcon /> : <StopIcon />}
          {stateWord}
        </span>
        <span className="status__fade" data-on={fading || undefined}>
          FADE OUT
        </span>
        <span className="status__time" data-on={running || undefined}>
          {text}
        </span>
      </div>

      <p className="sr-only" aria-live="polite">
        {playbackAnnouncement}
      </p>
      <p className="sr-only" aria-live="polite">
        {setAnnouncement}
        {activeSet && modified ? ' (modificado)' : ''}
      </p>
      <p className="sr-only">
        {running ? 'Tiempo restante: ' : 'Temporizador: '}
        {text === '∞' ? 'sin límite' : text}
      </p>
    </div>
  );
});

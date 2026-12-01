import { memo } from 'react';
import { FADE_OUT_MINUTES, TIMER_OPTIONS } from '../config';
import { actions } from '../state/store';
import { useBooth } from '../state/useBooth';
import type { TimerMinutes } from '../types';
import { useTimerReadout } from './timerReadout';

const OPTIONS: readonly TimerMinutes[] = [...TIMER_OPTIONS, null];

export const SleepTimer = memo(function SleepTimer() {
  const timerMinutes = useBooth((s) => s.timerMinutes);
  const { running, fading, text } = useTimerReadout();

  const caption = running ? 'Restante' : timerMinutes === null ? 'Sin límite' : 'En espera';

  return (
    <section className="panel plate timer" aria-labelledby="timer-title">
      <header className="panel__head">
        <h2 id="timer-title" className="panel__title">
          Temporizador
        </h2>
        <span className="lamp" data-lit={fading || undefined} aria-hidden="true">
          Fade out
        </span>
      </header>

      <div className="lcd timer__display">
        <span className="timer__time" data-on={running || undefined} aria-hidden="true">
          {text}
        </span>
        <span className="timer__caption" aria-hidden="true">
          {caption}
        </span>
        <span className="sr-only">
          {caption}: {text === '∞' ? 'sin límite' : text}
        </span>
      </div>

      <div className="segmented" role="radiogroup" aria-labelledby="timer-title">
        {OPTIONS.map((minutes) => (
          <label key={minutes ?? 'none'} className="seg">
            <input
              className="seg__input"
              type="radio"
              name="sleep-timer"
              checked={timerMinutes === minutes}
              onChange={() => actions.setTimer(minutes)}
              // Tapping the option that is already lit restarts the countdown (the natural
              // gesture when the fade-out has begun and more time is wanted). A checked
              // radio fires no change event, hence the click handler; it uses the value
              // from this render so that a normal selection change never fires twice.
              onClick={() => {
                if (timerMinutes === minutes) actions.setTimer(minutes);
              }}
              aria-label={minutes === null ? 'Sin límite' : `${minutes} minutos`}
            />
            <span className="seg__face" aria-hidden="true">
              <span className="seg__value">{minutes ?? '∞'}</span>
              <span className="seg__unit">{minutes === null ? 'Sin límite' : 'Min'}</span>
            </span>
          </label>
        ))}
      </div>

      <p className="panel__note">
        En los últimos {FADE_OUT_MINUTES} min el volumen baja poco a poco hasta el silencio.
      </p>
    </section>
  );
});

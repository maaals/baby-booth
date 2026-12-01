import { memo } from 'react';
import { APP_NAME, BABY_NAME, DJ_NAME } from '../config';
import { actions } from '../state/store';
import { useBooth } from '../state/useBooth';

export const OptionsPanel = memo(function OptionsPanel() {
  const supported = useBooth((s) => s.wakeLockSupported);
  const enabled = useBooth((s) => s.wakeLockEnabled);
  const active = useBooth((s) => s.wakeLockActive);

  return (
    <section className="panel plate options" aria-labelledby="options-title">
      <header className="panel__head">
        <h2 id="options-title" className="panel__title">
          Opciones
        </h2>
        {supported && (
          <span className="lamp" data-lit={active || undefined}>
            <span aria-hidden="true">Activa</span>
            <span className="sr-only">
              {active ? 'La pantalla se mantiene encendida' : 'La pantalla puede apagarse'}
            </span>
          </span>
        )}
      </header>

      {supported && (
        <button
          type="button"
          className="switch"
          role="switch"
          aria-checked={enabled}
          aria-describedby="wake-lock-note"
          onClick={() => actions.setWakeLockEnabled(!enabled)}
        >
          <span className="switch__track" aria-hidden="true">
            <span className="switch__thumb" />
          </span>
          <span className="switch__text">Pantalla siempre encendida</span>
        </button>
      )}
      {supported && (
        <p id="wake-lock-note" className="panel__note">
          Evita que el móvil se bloquee mientras suena. El sonido sigue aunque bloquees la pantalla.
        </p>
      )}
      {!supported && (
        <p className="panel__note">El sonido sigue aunque bloquees la pantalla o cambies de app.</p>
      )}

      <p className="credit">
        {APP_NAME} · Hecho para {DJ_NAME} y {BABY_NAME}
      </p>
    </section>
  );
});

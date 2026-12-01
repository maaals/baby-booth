import { memo } from 'react';
import { APP_NAME, BABY_NAME } from '../config';
import { actions } from '../state/store';
import { MoonIcon } from './Icons';
import { StatusDisplay } from './StatusDisplay';

export const TopBar = memo(function TopBar() {
  return (
    <header className="topbar">
      <div className="brand" aria-hidden="true">
        <strong>{APP_NAME}</strong>
        <span>Edición {BABY_NAME}</span>
      </div>
      <StatusDisplay />
      <button
        type="button"
        className="btn btn--night"
        aria-label="Modo noche"
        onClick={() => actions.setNightMode(true)}
      >
        <MoonIcon />
        <span aria-hidden="true">Noche</span>
      </button>
    </header>
  );
});

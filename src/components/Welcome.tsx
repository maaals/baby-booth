import type { ReactNode } from 'react';
import { APP_NAME, BABY_NAME, DJ_NAME, WELCOME_BUTTON, WELCOME_MESSAGE } from '../config';
import { actions } from '../state/store';
import { PowerIcon } from './Icons';

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Splits the welcome message so the two names from config can be lit up, whatever the wording. */
function highlightNames(message: string): ReactNode[] {
  const names = [DJ_NAME, BABY_NAME].filter((name) => name.length > 0);
  if (names.length === 0) return [message];
  const pattern = new RegExp(`(${names.map(escapeRegExp).join('|')})`, 'g');
  return message.split(pattern).map((part, i) =>
    names.includes(part) ? (
      <strong key={i} className="welcome__name">
        {part}
      </strong>
    ) : (
      part
    ),
  );
}

interface WelcomeProps {
  /** The booth has been opened: fade out over the desk, then the parent unmounts this. */
  leaving: boolean;
}

export function Welcome({ leaving }: WelcomeProps) {
  // The button is not focused on mount: on a phone that would draw a focus ring on first
  // load. It is the only control on the screen, so the first Tab lands on it anyway.
  return (
    <div
      className={leaving ? 'welcome welcome--leaving' : 'welcome'}
      role="dialog"
      aria-modal="true"
      aria-labelledby="welcome-message"
      inert={leaving}
    >
      <div className="welcome__plate plate screws">
        <p className="welcome__brand" aria-hidden="true">
          {APP_NAME}
        </p>

        <div className="lcd welcome__lcd">
          <h1 id="welcome-message" className="welcome__message">
            {highlightNames(WELCOME_MESSAGE)}
          </h1>
        </div>

        <button
          type="button"
          className="power"
          // Called straight from the click: unlocking audio needs the user gesture.
          onClick={() => actions.openBooth()}
        >
          <span className="power__ring" aria-hidden="true">
            <PowerIcon />
          </span>
          <span className="power__label">{WELCOME_BUTTON}</span>
        </button>

        <p className="welcome__standby lamp" data-lit="" aria-hidden="true">
          En espera
        </p>
      </div>
    </div>
  );
}

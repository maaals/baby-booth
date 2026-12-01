import { useEffect, useState } from 'react';
import { APP_NAME } from './config';
import { useBooth } from './state/useBooth';
import { ErrorMessage } from './components/ErrorMessage';
import { MasterSection, PLAY_BUTTON_ID } from './components/MasterSection';
import { useMeterLoop } from './components/meterLoop';
import { Mixer } from './components/Mixer';
import { NightMode } from './components/NightMode';
import { OptionsPanel } from './components/OptionsPanel';
import { SetsPanel } from './components/SetsPanel';
import { SleepTimer } from './components/SleepTimer';
import { TopBar } from './components/TopBar';
import { useMediaQuery } from './components/useMediaQuery';
import { Welcome } from './components/Welcome';

/** Keep in sync with the media query in styles/layout.css. */
const WIDE_LAYOUT_QUERY = '(orientation: landscape), (min-width: 700px)';
/** Keep in sync with the .welcome opacity transition in styles/welcome.css. */
const WELCOME_FADE_MS = 700;

export default function App() {
  const welcomed = useBooth((s) => s.welcomed);
  const nightMode = useBooth((s) => s.nightMode);
  const playing = useBooth((s) => s.playing);
  const wide = useMediaQuery(WIDE_LAYOUT_QUERY);

  // The welcome screen stays mounted for a moment after it is dismissed so it can
  // fade out while the desk powers on underneath.
  const [welcomeGone, setWelcomeGone] = useState(welcomed);
  const [powerOn] = useState(!welcomed);
  // Once night mode has been used, the desk fades up from black every time it comes back
  // (state derived during render, so the class is there in the very commit that shows it).
  const [nightSeen, setNightSeen] = useState(false);
  if (nightMode && !nightSeen) setNightSeen(true);
  // One animation class at a time, and none while the desk is hidden: adding the class
  // again on the way out is what restarts the fade.
  const deskClass = nightMode
    ? 'desk'
    : nightSeen
      ? 'desk desk--wake'
      : powerOn
        ? 'desk desk--power-on'
        : 'desk';

  useMeterLoop(playing, nightMode);

  useEffect(() => {
    if (!welcomed || welcomeGone) return;
    document.getElementById(PLAY_BUTTON_ID)?.focus({ preventScroll: true });
    const id = window.setTimeout(() => setWelcomeGone(true), WELCOME_FADE_MS);
    return () => window.clearTimeout(id);
  }, [welcomed, welcomeGone]);

  return (
    <div className="app" data-night={nightMode || undefined}>
      {welcomed && (
        <main className={deskClass} inert={nightMode}>
          <h1 className="sr-only">{APP_NAME}</h1>
          <section className="console" aria-label="Mesa de mezclas">
            <TopBar />
            <Mixer />
            <MasterSection wide={wide} />
          </section>
          <div className="rack">
            <SleepTimer />
            <SetsPanel />
            <OptionsPanel />
          </div>
        </main>
      )}
      {nightMode && <NightMode />}
      {!welcomeGone && <Welcome leaving={welcomed} />}
      <ErrorMessage />
    </div>
  );
}

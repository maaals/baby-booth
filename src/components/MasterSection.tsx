import { memo } from 'react';
import { actions } from '../state/store';
import { useBooth } from '../state/useBooth';
import { Fader } from './Fader';
import { PlayIcon, StopIcon } from './Icons';
import { LedMeter } from './LedMeter';

export const PLAY_BUTTON_ID = 'play-button';

const setMaster = (value: number) => actions.setMaster(value);

function PlayButton() {
  const playing = useBooth((s) => s.playing);
  return (
    <button
      id={PLAY_BUTTON_ID}
      type="button"
      className="play"
      data-playing={playing || undefined}
      // Called straight from the click: starting audio needs the user gesture.
      onClick={() => actions.togglePlay()}
    >
      <span className="play__icon">{playing ? <StopIcon /> : <PlayIcon />}</span>
      <span className="play__label">{playing ? 'STOP' : 'PLAY'}</span>
      <span className="sr-only">{playing ? ' (parar)' : ' (reproducir)'}</span>
    </button>
  );
}

interface MasterSectionProps {
  /** Landscape / wide layout: the master becomes a vertical strip on the right. */
  wide: boolean;
}

export const MasterSection = memo(function MasterSection({ wide }: MasterSectionProps) {
  const master = useBooth((s) => s.mix.master);
  const percent = Math.round(Math.min(1, Math.max(0, master)) * 100);

  return (
    <section className="master plate" aria-label="Master">
      <div className="master__head" aria-hidden="true">
        <span className="master__legend">MASTER</span>
        <span className="lcd master__value">{percent}</span>
      </div>
      <div className="master__body">
        <LedMeter target="master" />
        <Fader
          orientation={wide ? 'vertical' : 'horizontal'}
          label="Volumen master"
          value={master}
          onChange={setMaster}
        />
      </div>
      <PlayButton />
    </section>
  );
});

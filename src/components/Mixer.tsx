import { memo } from 'react';
import { CHANNELS, CHANNEL_IDS } from '../types';
import type { ChannelMeta } from '../types';
import { ChannelStrip } from './ChannelStrip';

const ORDERED: ChannelMeta[] = CHANNEL_IDS.flatMap((id) => CHANNELS.filter((c) => c.id === id));
const HALF = Math.ceil(ORDERED.length / 2);
const ROWS = [ORDERED.slice(0, HALF), ORDERED.slice(HALF)];

/**
 * Two rows of three strips in portrait. In landscape the rows dissolve (display: contents)
 * and the six strips sit side by side.
 */
export const Mixer = memo(function Mixer() {
  return (
    <div className="mixer" role="group" aria-label="Canales">
      {ROWS.map((row, i) => (
        <div key={i} className={i === 0 ? 'mixer__row' : 'mixer__row mixer__row--b'}>
          {row.map((channel) => (
            <ChannelStrip key={channel.id} channel={channel} />
          ))}
        </div>
      ))}
    </div>
  );
});

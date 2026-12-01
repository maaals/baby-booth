import { memo, useCallback } from 'react';
import { HEART_BPM_MAX, HEART_BPM_MIN } from '../config';
import { actions } from '../state/store';
import { useBooth } from '../state/useBooth';
import type { ChannelMeta } from '../types';
import { Fader } from './Fader';
import { Knob } from './Knob';
import { LedMeter } from './LedMeter';

const setHeartBpm = (bpm: number) => actions.setHeartBpm(bpm);

const HeartTempo = memo(function HeartTempo() {
  const bpm = useBooth((s) => s.mix.heartBpm);
  return (
    <div className="tempo">
      <span className="tempo__legend" aria-hidden="true">
        BPM
      </span>
      <span className="lcd tempo__readout" aria-hidden="true">
        {bpm}
      </span>
      <Knob
        label="Tempo del latido"
        value={bpm}
        min={HEART_BPM_MIN}
        max={HEART_BPM_MAX}
        valueText={`${bpm} pulsaciones por minuto`}
        onChange={setHeartBpm}
      />
    </div>
  );
});

interface ChannelStripProps {
  channel: ChannelMeta;
}

/** Each strip subscribes only to its own volume and mute, so dragging one fader re-renders one strip. */
export const ChannelStrip = memo(function ChannelStrip({ channel }: ChannelStripProps) {
  const { id, label, short } = channel;
  const volume = useBooth((s) => s.mix.channels[id].volume);
  const muted = useBooth((s) => s.mix.channels[id].muted);

  const onVolume = useCallback((value: number) => actions.setChannelVolume(id, value), [id]);
  const onMute = useCallback(() => actions.toggleMute(id), [id]);

  return (
    <div
      className={id === 'heart' ? 'strip strip--heart plate' : 'strip plate'}
      role="group"
      aria-label={label}
      data-muted={muted || undefined}
    >
      <div className="strip__label" aria-hidden="true">
        {short}
      </div>
      <div className="strip__body">
        <LedMeter target={id} />
        <Fader orientation="vertical" label={`Volumen de ${label}`} value={volume} onChange={onVolume} />
        {id === 'heart' && <HeartTempo />}
      </div>
      <button type="button" className="btn btn--mute" aria-pressed={muted} onClick={onMute}>
        MUTE<span className="sr-only"> {label}</span>
      </button>
    </div>
  );
});

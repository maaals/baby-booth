import { HEART_BPM_DEFAULT } from '../config';
import { CHANNEL_IDS } from '../types';
import type { ChannelId, ChannelState, Mix, SavedSet } from '../types';

const PRESET_MASTER = 0.8;

/** Channels not listed stay at volume 0, unmuted, so raising the fader is enough to hear them. */
function presetMix(levels: Partial<Record<ChannelId, number>>): Mix {
  const channels = {} as Record<ChannelId, ChannelState>;
  for (const id of CHANNEL_IDS) {
    channels[id] = Object.freeze({ volume: levels[id] ?? 0, muted: false });
  }
  return Object.freeze({
    channels: Object.freeze(channels),
    master: PRESET_MASTER,
    heartBpm: HEART_BPM_DEFAULT,
  });
}

function factorySet(id: string, name: string, levels: Partial<Record<ChannelId, number>>): SavedSet {
  return Object.freeze({ id, name, mix: presetMix(levels), factory: true, createdAt: 0 });
}

/*
 * Frozen on purpose: these objects are shared by reference with the store state
 * (loading a preset does not copy it), so an in-place mutation anywhere must fail loudly.
 * The ids are persisted as `activeSetId`: never change them.
 */
export const FACTORY_SETS: readonly SavedSet[] = Object.freeze([
  // Pink noise masks the heartbeat on a small speaker: the beat sits a little above it.
  factorySet('factory-warm-up', 'Warm up', { pink: 0.6, heart: 0.8 }),
  factorySet('factory-peak-time', 'Peak time', { white: 0.6, rain: 0.75 }),
  factorySet('factory-closing-set', 'Closing set', { brown: 0.75, waves: 0.65 }),
]);

export const DEFAULT_SET_ID: string = FACTORY_SETS[0].id;

export const DEFAULT_MIX: Mix = FACTORY_SETS[0].mix;

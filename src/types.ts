/** Shared domain types. This file is a frozen contract between audio, state and UI. */
import type { TIMER_OPTIONS } from './config';

export type ChannelId = 'white' | 'pink' | 'brown' | 'rain' | 'waves' | 'heart';

/** Channel order on the desk, left to right. */
export const CHANNEL_IDS: readonly ChannelId[] = [
  'white',
  'pink',
  'brown',
  'rain',
  'waves',
  'heart',
] as const;

export interface ChannelMeta {
  id: ChannelId;
  /** Full name, used for aria-labels ("Ruido blanco"). */
  label: string;
  /** Short uppercase name printed on the strip ("BLANCO"). */
  short: string;
}

export const CHANNELS: readonly ChannelMeta[] = [
  { id: 'white', label: 'Ruido blanco', short: 'BLANCO' },
  { id: 'pink', label: 'Ruido rosa', short: 'ROSA' },
  { id: 'brown', label: 'Ruido marrón', short: 'MARRÓN' },
  { id: 'rain', label: 'Lluvia', short: 'LLUVIA' },
  { id: 'waves', label: 'Olas', short: 'OLAS' },
  { id: 'heart', label: 'Latido', short: 'LATIDO' },
] as const;

export interface ChannelState {
  /** Fader position, 0..1 (linear position; the audio engine applies the taper). */
  volume: number;
  muted: boolean;
}

/** Everything that defines how the desk sounds. This is what a saved set stores. */
export interface Mix {
  channels: Record<ChannelId, ChannelState>;
  /** Master fader position, 0..1. Stored with a set but never applied when one is loaded. */
  master: number;
  /** Heartbeat tempo, HEART_BPM_MIN..HEART_BPM_MAX (integer). */
  heartBpm: number;
}

export interface SavedSet {
  id: string;
  name: string;
  mix: Mix;
  /** Factory presets cannot be renamed or deleted. */
  factory: boolean;
  /** Epoch ms. 0 for factory presets. */
  createdAt: number;
}

/** Sleep timer selection in minutes (one of TIMER_OPTIONS in config.ts); null = no limit. */
export type TimerMinutes = (typeof TIMER_OPTIONS)[number] | null;

/** What a level meter can show. */
export type MeterTarget = ChannelId | 'master';

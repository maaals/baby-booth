/** Pure validators shared by the store (action arguments) and storage (persisted data). */
import {
  HEART_BPM_MAX,
  HEART_BPM_MIN,
  SET_NAME_MAX_LENGTH,
  TIMER_OPTIONS,
} from '../config';
import { CHANNEL_IDS } from '../types';
import type { ChannelId, ChannelState, Mix, TimerMinutes } from '../types';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Fader position clamped to 0..1, or null when the value is not a usable number. */
export function toUnit(value: unknown): number | null {
  const n = finite(value);
  return n === null ? null : Math.min(1, Math.max(0, n));
}

/** Integer BPM inside the allowed range, or null when the value is not a usable number. */
export function toBpm(value: unknown): number | null {
  const n = finite(value);
  return n === null ? null : Math.min(HEART_BPM_MAX, Math.max(HEART_BPM_MIN, Math.round(n)));
}

export function isChannelId(value: unknown): value is ChannelId {
  return typeof value === 'string' && (CHANNEL_IDS as readonly string[]).includes(value);
}

export function isTimerMinutes(value: unknown): value is TimerMinutes {
  return value === null || (TIMER_OPTIONS as readonly unknown[]).includes(value);
}

/** Trimmed and cut to SET_NAME_MAX_LENGTH. Empty string when nothing usable is left. */
export function cleanSetName(value: unknown): string {
  if (typeof value !== 'string') return '';
  let name = value.replace(/\s+/g, ' ').trim();
  if (name.length > SET_NAME_MAX_LENGTH) {
    name = name.slice(0, SET_NAME_MAX_LENGTH);
    // Do not leave half of a surrogate pair (an emoji cut in two) at the end.
    const last = name.charCodeAt(name.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) name = name.slice(0, -1);
    name = name.trim();
  }
  return name;
}

/** Key used to decide that two set names are "the same" (case-insensitive). */
export function setNameKey(name: string): string {
  return name.normalize('NFC').toLocaleLowerCase('es');
}

/**
 * Rebuilds a mix from untrusted data. Only known channels are kept; every missing or
 * invalid field takes its value from `fallback`. Returns null when `raw` is not an object.
 */
export function sanitizeMix(raw: unknown, fallback: Mix): Mix | null {
  if (!isRecord(raw)) return null;
  const rawChannels = isRecord(raw.channels) ? raw.channels : {};
  const channels = {} as Record<ChannelId, ChannelState>;
  for (const id of CHANNEL_IDS) {
    const base = fallback.channels[id];
    const rawChannel = rawChannels[id];
    channels[id] = isRecord(rawChannel)
      ? {
          volume: toUnit(rawChannel.volume) ?? base.volume,
          muted: typeof rawChannel.muted === 'boolean' ? rawChannel.muted : base.muted,
        }
      : base;
  }
  return {
    channels,
    master: toUnit(raw.master) ?? fallback.master,
    heartBpm: toBpm(raw.heartBpm) ?? fallback.heartBpm,
  };
}

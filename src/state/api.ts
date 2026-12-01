/**
 * Public contract of the state layer. FROZEN: state/ implements it, components consume it.
 */
import type { ChannelId, MeterTarget, Mix, SavedSet, TimerMinutes } from '../types';

export interface BoothState {
  /** False until the welcome screen has been dismissed once (persisted). */
  welcomed: boolean;

  /** Current desk settings (persisted). */
  mix: Mix;

  playing: boolean;

  /** Selected sleep timer (persisted). */
  timerMinutes: TimerMinutes;
  /**
   * Wall-clock epoch ms at which the sleep timer ends. Non-null only while playing with a
   * timer selected. Starts counting on play; re-selecting a timer while playing restarts it.
   */
  timerEndsAt: number | null;

  /** Factory presets first (fixed order), then user sets, oldest first (user sets persisted). */
  sets: SavedSet[];
  /** Last loaded/saved set, or null (persisted). */
  activeSetId: string | null;
  /** True when the mix was tweaked after loading/saving the active set. */
  activeSetModified: boolean;

  nightMode: boolean;

  /** User preference: keep the screen on while playing (persisted). */
  wakeLockEnabled: boolean;
  /** Whether the Screen Wake Lock API exists in this browser. */
  wakeLockSupported: boolean;
  /** Whether a wake lock is currently held. */
  wakeLockActive: boolean;

  /** Last playback error to show to the user (e.g. browser blocked audio), or null. */
  error: string | null;
}

/**
 * All actions are stable references and safe to call from event handlers.
 * Actions that start audio (openBooth, play, togglePlay, loadSet while stopped does NOT start audio)
 * must be called synchronously from a user-gesture handler.
 */
export interface BoothActions {
  /** Dismiss the welcome screen and unlock audio (does not start playing). */
  openBooth(): void;

  play(): void;
  stop(): void;
  togglePlay(): void;

  /** volume: 0..1 fader position. */
  setChannelVolume(id: ChannelId, volume: number): void;
  setChannelMuted(id: ChannelId, muted: boolean): void;
  toggleMute(id: ChannelId): void;
  setMaster(volume: number): void;
  /** Clamped to HEART_BPM_MIN..HEART_BPM_MAX and rounded. */
  setHeartBpm(bpm: number): void;

  setTimer(minutes: TimerMinutes): void;

  /**
   * Save the current mix. Name is trimmed and cut to SET_NAME_MAX_LENGTH.
   * Returns null if the name is empty. If a user set with the same name
   * (case-insensitive) exists it is overwritten. The saved set becomes active.
   */
  saveSet(name: string): SavedSet | null;
  /**
   * Crossfades to the set's channels and heartbeat tempo. The master fader is left where
   * it is (a set never changes the overall loudness). Does not change play/stop state.
   */
  loadSet(id: string): void;
  /**
   * No-op for factory presets, empty names, or a name another set already has
   * (case-insensitive, factory presets included). Returns whether the set now has that name.
   */
  renameSet(id: string, name: string): boolean;
  /** No-op for factory presets. */
  deleteSet(id: string): void;

  setNightMode(on: boolean): void;
  setWakeLockEnabled(on: boolean): void;

  clearError(): void;

  /** Meter level 0..1 for the animation loop. Not reactive: poll it from requestAnimationFrame. */
  getLevel(target: MeterTarget): number;
}

/*
 * Module exports expected by components (implemented by the state layer):
 *
 *   state/store.ts
 *     export const actions: BoothActions
 *
 *   state/useBooth.ts
 *     // Subscribe to a slice of state (useSyncExternalStore). The selector must return a
 *     // referentially stable value (a primitive or an object that lives in the state),
 *     // never a freshly built object/array.
 *     export function useBooth<T>(selector: (state: BoothState) => T): T
 *
 *     // Milliseconds left on the sleep timer, updated about once per second
 *     // (and on visibilitychange). null when no timer is running.
 *     export function useRemainingMs(): number | null
 *
 *   state/presets.ts
 *     export const FACTORY_SETS: readonly SavedSet[]   // "Warm up", "Peak time", "Closing set"
 *     export const DEFAULT_MIX: Mix                    // the "Warm up" mix
 */
export type { Mix };

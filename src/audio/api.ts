/**
 * Public contract of the audio layer. FROZEN: audio/ implements it, state/ consumes it.
 * UI components never import from audio/ directly; they go through the store.
 */
import type { ChannelId, MeterTarget, Mix } from '../types';

export interface BoothEngine {
  /**
   * Create (if needed) and resume the AudioContext and unlock the output path.
   * MUST be called synchronously inside a user-gesture handler (iOS Safari).
   * Idempotent and cheap; makes no sound.
   */
  unlock(): void;

  /**
   * Push a whole mix (initial state, loading a set). Works whether or not the
   * engine is unlocked/playing: values are remembered and applied when the graph exists.
   * `rampSeconds` is the crossfade time towards the new values (default ≈ 0.6 s).
   */
  applyMix(mix: Mix, rampSeconds?: number): void;

  /** Fader position 0..1. Smoothed, click-free. */
  setChannelVolume(id: ChannelId, volume: number): void;
  /** Smoothed, click-free. */
  setChannelMuted(id: ChannelId, muted: boolean): void;
  /** Master fader position 0..1. Smoothed, click-free. */
  setMaster(volume: number): void;
  /** Heartbeat tempo in BPM. Takes effect without clicks or restarts. */
  setHeartBpm(bpm: number): void;

  /**
   * Start playback with a click-free fade in. Must be called inside a user gesture
   * (it calls unlock() itself). Resolves once audio is actually running; rejects if
   * the browser refused to start audio. Calling it while already playing is a no-op.
   */
  play(): Promise<void>;

  /** Click-free fade out, then stop sources and release the audio hardware. Safe if stopped. */
  stop(): void;

  isPlaying(): boolean;

  /**
   * Sleep fade. `endsAt` is a wall-clock time (epoch ms) at which the output must have
   * reached silence; during the final `fadeMs` the level fades out progressively.
   * Scheduled on the audio clock so it keeps working with the page hidden / screen locked,
   * and re-synced against the wall clock whenever the context resumes.
   * `null` cancels: level returns smoothly to full.
   * The engine never stops itself at the deadline; the store calls stop().
   * After stop() the sleep fade is cleared (next play() starts at full level).
   */
  setSleepDeadline(endsAt: number | null, fadeMs: number): void;

  /**
   * Meter level 0..1 with VU-like ballistics, post-fader and post-mute.
   * 'master' is the final output (includes master fader, sleep fade and play/stop ramps).
   * Returns 0 when stopped. Cheap: called on every animation frame for 7 meters.
   */
  getLevel(target: MeterTarget): number;

  /**
   * Fired when playback changes for a reason the caller did not initiate:
   * the OS paused/interrupted audio (call, headphones unplugged, lock-screen pause
   * not routed through Media Session) → `false`; it came back by itself → `true`.
   * Returns an unsubscribe function.
   */
  onExternalStateChange(cb: (playing: boolean) => void): () => void;
}

/** Media Session (lock-screen / notification controls). Implemented in audio/mediaSession.ts. */
export interface MediaSessionHandlers {
  play(): void;
  pause(): void;
  stop(): void;
}

export interface MediaSessionInfo {
  playing: boolean;
  /** e.g. set name or "Mezcla en directo". */
  title: string;
  /** e.g. "Baby Booth · Para TRIMI". */
  subtitle: string;
}

/*
 * Module exports expected by state/ (implemented by the audio layer):
 *
 *   audio/engine.ts
 *     export function createEngine(): BoothEngine
 *
 *   audio/mediaSession.ts
 *     export function initMediaSession(handlers: MediaSessionHandlers): void   // no-op if unsupported
 *     export function updateMediaSession(info: MediaSessionInfo): void         // no-op if unsupported
 *
 *   audio/wakeLock.ts
 *     export const wakeLockSupported: boolean
 *     // Declare whether we want the screen kept on. Acquires when wanted and the page
 *     // is visible, re-acquires on visibilitychange, releases when not wanted. Never throws.
 *     export function setWakeLockWanted(wanted: boolean): void
 *     export function onWakeLockChange(cb: (active: boolean) => void): () => void
 */

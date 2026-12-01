/**
 * The single source of truth of the app: a plain external store (see useBooth.ts) that owns
 * the audio engine, the sleep timer, the lock-screen controls and the persistence.
 */
import { createEngine } from '../audio/engine';
import type { MediaSessionHandlers, MediaSessionInfo } from '../audio/api';
import { initMediaSession, updateMediaSession } from '../audio/mediaSession';
import { onWakeLockChange, setWakeLockWanted, wakeLockSupported } from '../audio/wakeLock';
import { APP_NAME, DJ_NAME, FADE_OUT_MINUTES, MINUTE_MS } from '../config';
import type { ChannelId, ChannelState, MeterTarget, Mix, SavedSet, TimerMinutes } from '../types';
import type { BoothActions, BoothState } from './api';
import { FACTORY_SETS } from './presets';
import { cleanSetName, isChannelId, isTimerMinutes, setNameKey, toBpm, toUnit } from './sanitize';
import { STORAGE_KEY, loadPersisted, loadStoredUserSets, savePersisted } from './storage';

const PERSIST_DELAY_MS = 400;
/** Crossfade when loading a set: slow enough not to startle a sleeping baby. */
const LOAD_CROSSFADE_SECONDS = 1.5;
const LIVE_MIX_TITLE = 'Mezcla en directo';
const MEDIA_SUBTITLE = `${APP_NAME} · Para ${DJ_NAME}`;
const PLAY_ERROR = 'No se ha podido iniciar el audio. Toca Play otra vez.';
/**
 * How long an interrupted countdown is worth resuming. After a short interruption the
 * timer carries on where it was; if the sound comes back much later (the end of a long
 * call), the old remainder would fade it out again within minutes, so a full timer starts.
 * Same length as the engine's own window for restarting by itself after an interruption.
 */
const PAUSE_MEMORY_MS = 120_000;

const PERSISTED_KEYS = [
  'welcomed',
  'mix',
  'timerMinutes',
  'sets',
  'activeSetId',
  'activeSetModified',
  'wakeLockEnabled',
] as const satisfies readonly (keyof BoothState)[];

type Timer = ReturnType<typeof setTimeout>;

/* ───────────────────────── Single live instance per page ───────────────────────── */

/*
 * Under Vite HMR this module can be evaluated again while the previous evaluation still has
 * an engine, timers and window listeners alive. The live instance registers its teardown in
 * a global slot and a new evaluation runs it first, so there is never more than one engine
 * or one set of listeners. State survives through localStorage (teardown flushes it).
 */
interface GlobalSlots {
  teardown?: () => void;
  /** Lock-screen handlers are registered once and forward to whichever instance is live. */
  media?: MediaSessionHandlers;
}
const SLOTS_KEY = Symbol.for('baby-booth.store');
const globalRecord = globalThis as unknown as Record<symbol, GlobalSlots | undefined>;
const slots: GlobalSlots = (globalRecord[SLOTS_KEY] ??= {});

slots.teardown?.();

/* ──────────────────────────────────── State ────────────────────────────────────── */

function createInitialState(): BoothState {
  const persisted = loadPersisted();
  return {
    welcomed: persisted.welcomed,
    mix: persisted.mix,
    playing: false,
    timerMinutes: persisted.timerMinutes,
    timerEndsAt: null,
    sets: [...FACTORY_SETS, ...persisted.userSets],
    activeSetId: persisted.activeSetId,
    activeSetModified: persisted.activeSetModified,
    nightMode: false,
    wakeLockEnabled: persisted.wakeLockEnabled,
    wakeLockSupported,
    wakeLockActive: false,
    error: null,
  };
}

const engine = createEngine();
let state: BoothState = createInitialState();
const listeners = new Set<() => void>();
let disposed = false;

/** Invalidates the result of an engine.play() that was superseded by a stop or a new play. */
let playToken = 0;
/** True between the optimistic `playing = true` and the engine confirming audio is running. */
let playPending = false;
/** Time left on the sleep timer when the OS interrupted playback, to resume from there. */
let pausedRemainingMs: number | null = null;
/** Wall-clock time of that interruption. */
let pausedAt = 0;
/** The set list was edited here and not written yet: storage must not overrule it. */
let setsDirty = false;
/** True while the set list of another instance is being taken over (nothing to persist). */
let adoptingSets = false;
let deadlineTimer: Timer | undefined;
let persistTimer: Timer | undefined;
let lastMediaKey = '';

export function getState(): BoothState {
  return state;
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setState(patch: Partial<BoothState>): void {
  if (disposed) return;
  const prev = state;
  const changed = (Object.keys(patch) as (keyof BoothState)[]).some(
    (key) => !Object.is(prev[key], patch[key]),
  );
  if (!changed) return;
  const next: BoothState = { ...prev, ...patch };
  state = next;
  for (const listener of [...listeners]) listener();
  runEffects(prev, next);
}

/*
 * Side effects derived from a state change. They can re-enter setState (the wake lock may
 * report synchronously), so they diff prev/next to decide WHETHER to run but always act on
 * the latest `state`.
 */
function runEffects(prev: BoothState, next: BoothState): void {
  if (!adoptingSets) {
    if (prev.sets !== next.sets) setsDirty = true;
    if (PERSISTED_KEYS.some((key) => prev[key] !== next[key])) schedulePersist();
  }
  if (prev.timerEndsAt !== next.timerEndsAt) scheduleDeadline();
  if (prev.playing !== next.playing || prev.wakeLockEnabled !== next.wakeLockEnabled) syncWakeLock();
  if (
    prev.playing !== next.playing ||
    prev.sets !== next.sets ||
    prev.activeSetId !== next.activeSetId ||
    prev.activeSetModified !== next.activeSetModified
  ) {
    syncMediaSession();
  }
}

/* ───────────────────────────────── Persistence ─────────────────────────────────── */

function schedulePersist(): void {
  // Throttle, not debounce: a long fader drag still gets written every PERSIST_DELAY_MS.
  if (persistTimer === undefined) persistTimer = setTimeout(flushPersist, PERSIST_DELAY_MS);
}

function userSetsOf(sets: readonly SavedSet[]): SavedSet[] {
  return sets.filter((set) => !set.factory);
}

function flushPersist(): void {
  if (persistTimer === undefined) return;
  clearTimeout(persistTimer);
  persistTimer = undefined;
  /*
   * The app can be open twice on one storage (a browser tab and the installed app on
   * Android, two desktop tabs) and everything lives under one key. Unless the set list
   * was edited here, what is stored is written back untouched, so a write caused by a
   * fader in a stale instance can never erase sets saved in the other one.
   */
  const dirty = setsDirty;
  const userSets = dirty ? userSetsOf(state.sets) : (loadStoredUserSets() ?? userSetsOf(state.sets));
  const written = savePersisted({
    welcomed: state.welcomed,
    mix: state.mix,
    timerMinutes: state.timerMinutes,
    userSets,
    activeSetId: state.activeSetId,
    activeSetModified: state.activeSetModified,
    wakeLockEnabled: state.wakeLockEnabled,
  });
  // A failed write leaves this instance holding the only copy of its edit.
  setsDirty = dirty && !written;
}

/**
 * Takes over the set list another instance has written (see flushPersist). Only the sets:
 * the mix, the timer and everything that sounds stay as they are in this instance, which
 * may be the one playing in the bedroom. The takeover itself is not persisted, or two
 * live instances would keep rewriting the key at each other.
 */
function resyncSetsFromStorage(): void {
  // A local edit that is still waiting to be written wins.
  if (disposed || setsDirty) return;
  const stored = loadStoredUserSets();
  if (stored === null || JSON.stringify(stored) === JSON.stringify(userSetsOf(state.sets))) return;
  const sets = [...FACTORY_SETS, ...stored];
  const activeGone = state.activeSetId !== null && !sets.some((set) => set.id === state.activeSetId);
  adoptingSets = true;
  try {
    setState(activeGone ? { sets, activeSetId: null, activeSetModified: false } : { sets });
  } finally {
    adoptingSets = false;
  }
}

/* ───────────────────────── Wake lock and lock-screen controls ──────────────────── */

function syncWakeLock(): void {
  setWakeLockWanted(state.wakeLockEnabled && state.playing);
}

function mediaInfo(current: BoothState): MediaSessionInfo {
  const active =
    current.activeSetId === null
      ? undefined
      : current.sets.find((set) => set.id === current.activeSetId);
  const title = active
    ? `${active.name}${current.activeSetModified ? ' *' : ''}`
    : LIVE_MIX_TITLE;
  return { playing: current.playing, title, subtitle: MEDIA_SUBTITLE };
}

function syncMediaSession(): void {
  const info = mediaInfo(state);
  const key = `${info.playing ? 'playing' : 'stopped'}|${info.title}`;
  if (key === lastMediaKey) return;
  lastMediaKey = key;
  updateMediaSession(info);
}

/* ────────────────────────────────── Sleep timer ────────────────────────────────── */

/** The fade never lasts longer than the timer itself. */
function fadeMsFor(minutes: TimerMinutes): number {
  return Math.min(FADE_OUT_MINUTES, minutes ?? FADE_OUT_MINUTES) * MINUTE_MS;
}

/**
 * Starts the countdown on the engine and returns the value for `timerEndsAt`.
 * `remainingMs` resumes an interrupted countdown instead of starting a full one.
 * With no timer selected it touches nothing: there is no fade to cancel after a fresh play.
 */
function armSleepTimer(minutes: TimerMinutes, remainingMs?: number): number | null {
  if (minutes === null) return null;
  const endsAt = Date.now() + (remainingMs ?? minutes * MINUTE_MS);
  engine.setSleepDeadline(endsAt, fadeMsFor(minutes));
  return endsAt;
}

function scheduleDeadline(): void {
  if (deadlineTimer !== undefined) {
    clearTimeout(deadlineTimer);
    deadlineTimer = undefined;
  }
  const endsAt = state.timerEndsAt;
  if (endsAt === null) return;
  deadlineTimer = setTimeout(onDeadlineTimeout, Math.max(0, endsAt - Date.now()));
}

function onDeadlineTimeout(): void {
  deadlineTimer = undefined;
  checkSleepDeadline();
  // A timeout can fire a hair early, or the wall clock may have been set back.
  if (state.timerEndsAt !== null) scheduleDeadline();
}

/**
 * Stops playback if the sleep deadline has passed. Background timers are throttled or
 * frozen, so besides the timeout this runs on every countdown tick and whenever the page
 * comes back. By then the engine has already faded to silence on the audio clock, so a
 * late stop is inaudible.
 */
export function checkSleepDeadline(): void {
  const endsAt = state.timerEndsAt;
  if (endsAt === null || Date.now() < endsAt) return;
  // Night mode is kept: the room must stay dark when the timer runs out by itself.
  // The fade is not cancelled before stopping: that would swell the level back up from
  // silence. The engine clears its own sleep fade on stop().
  stopPlayback({ exitNightMode: false, cancelFade: false });
}

/* ─────────────────────────────────── Playback ──────────────────────────────────── */

function play(): void {
  if (disposed) return;
  // "Playing" in the state but a dead engine (the OS killed audio without telling anyone,
  // and the lock screen offers a play button): let this gesture start it again.
  if (state.playing && (playPending || engine.isPlaying())) return;
  const token = ++playToken;
  playPending = true;
  pausedRemainingMs = null;

  // No await and no state update before this call: it must run inside the user gesture.
  let started: Promise<void>;
  try {
    started = engine.play();
  } catch (error) {
    started = Promise.reject(error);
  }
  setState({ playing: true, error: null });

  started.then(
    () => {
      if (disposed) return;
      if (token !== playToken) {
        // Stopped while the engine was still starting: make sure it did not start late.
        if (!state.playing && engine.isPlaying()) engine.stop();
        return;
      }
      playPending = false;
      setState({ playing: true, error: null, timerEndsAt: armSleepTimer(state.timerMinutes) });
    },
    () => {
      if (disposed || token !== playToken) return;
      playPending = false;
      setState({ playing: false, timerEndsAt: null, error: PLAY_ERROR });
    },
  );
}

function stopPlayback(options: { exitNightMode: boolean; cancelFade: boolean }): void {
  if (disposed) return;
  playToken++;
  playPending = false;
  pausedRemainingMs = null;
  const hadDeadline = state.timerEndsAt !== null;
  engine.stop();
  if (options.cancelFade && hadDeadline) {
    engine.setSleepDeadline(null, fadeMsFor(state.timerMinutes));
  }
  setState(
    options.exitNightMode
      ? { playing: false, timerEndsAt: null, nightMode: false }
      : { playing: false, timerEndsAt: null },
  );
}

/** Stop pressed in the app (main desk or night screen): also leaves night mode. */
function stop(): void {
  stopPlayback({ exitNightMode: true, cancelFade: true });
}

/** Pause/stop from the lock screen: the phone is probably still in the dark room. */
function stopFromLockScreen(): void {
  stopPlayback({ exitNightMode: false, cancelFade: true });
}

function togglePlay(): void {
  if (state.playing) stop();
  else play();
}

/** The OS interrupted audio (call, headphones unplugged…) or gave it back. */
function handleExternalState(isPlaying: boolean): void {
  if (isPlaying) {
    if (state.playing) return;
    const fresh = pausedRemainingMs !== null && Date.now() - pausedAt <= PAUSE_MEMORY_MS;
    const remaining = fresh ? (pausedRemainingMs ?? undefined) : undefined;
    pausedRemainingMs = null;
    setState({
      playing: true,
      error: null,
      timerEndsAt: armSleepTimer(state.timerMinutes, remaining),
    });
    return;
  }
  if (!state.playing) return;
  const endsAt = state.timerEndsAt;
  if (endsAt !== null) {
    // The countdown is paused with the audio; the engine must not keep fading meanwhile.
    pausedRemainingMs = Math.max(0, endsAt - Date.now());
    pausedAt = Date.now();
    engine.setSleepDeadline(null, fadeMsFor(state.timerMinutes));
  }
  setState({ playing: false, timerEndsAt: null });
}

function setTimer(minutes: TimerMinutes): void {
  if (disposed || !isTimerMinutes(minutes)) return;
  pausedRemainingMs = null;
  // While the engine is still starting, the play() continuation arms whatever is selected.
  if (!state.playing || playPending) {
    setState({ timerMinutes: minutes });
    return;
  }
  if (minutes === null && state.timerEndsAt !== null) {
    engine.setSleepDeadline(null, fadeMsFor(state.timerMinutes));
  }
  // Re-selecting the same option restarts the countdown from now.
  setState({ timerMinutes: minutes, timerEndsAt: armSleepTimer(minutes) });
}

/* ───────────────────────────────────── Mix ─────────────────────────────────────── */

/** Any manual tweak marks the active set (if there is one) as modified. */
function commitMix(mix: Mix): void {
  setState(state.activeSetId === null ? { mix } : { mix, activeSetModified: true });
}

function withChannel(mix: Mix, id: ChannelId, channel: ChannelState): Mix {
  return { ...mix, channels: { ...mix.channels, [id]: channel } };
}

function setChannelVolume(id: ChannelId, volume: number): void {
  if (disposed || !isChannelId(id)) return;
  const channel = state.mix.channels[id];
  const next = toUnit(volume);
  if (next === null || next === channel.volume) return;
  engine.setChannelVolume(id, next);
  commitMix(withChannel(state.mix, id, { ...channel, volume: next }));
}

function setChannelMuted(id: ChannelId, muted: boolean): void {
  if (disposed || !isChannelId(id)) return;
  const channel = state.mix.channels[id];
  const next = Boolean(muted);
  if (next === channel.muted) return;
  engine.setChannelMuted(id, next);
  commitMix(withChannel(state.mix, id, { ...channel, muted: next }));
}

function toggleMute(id: ChannelId): void {
  if (!isChannelId(id)) return;
  setChannelMuted(id, !state.mix.channels[id].muted);
}

/** The master belongs to the desk, not to a set (see loadSet): moving it modifies no set. */
function setMaster(volume: number): void {
  const next = toUnit(volume);
  if (disposed || next === null || next === state.mix.master) return;
  engine.setMaster(next);
  setState({ mix: { ...state.mix, master: next } });
}

function setHeartBpm(bpm: number): void {
  const next = toBpm(bpm);
  if (disposed || next === null || next === state.mix.heartBpm) return;
  engine.setHeartBpm(next);
  commitMix({ ...state.mix, heartBpm: next });
}

/* ──────────────────────────────────── Sets ─────────────────────────────────────── */

function newSetId(): string {
  for (;;) {
    let id = '';
    try {
      // randomUUID only exists in secure contexts (not on http://192.168.x.x while testing).
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        id = crypto.randomUUID();
      }
    } catch {
      id = '';
    }
    if (id === '') id = `set-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    if (!state.sets.some((set) => set.id === id)) return id;
  }
}

function saveSet(name: string): SavedSet | null {
  const clean = cleanSetName(name);
  if (disposed || clean === '') return null;
  const key = setNameKey(clean);
  // Only user sets can be overwritten: a factory name just creates a separate user set.
  const matches = state.sets.filter((set) => !set.factory && setNameKey(set.name) === key);
  const existing = matches.find((set) => set.id === state.activeSetId) ?? matches[0];

  const saved: SavedSet = existing
    ? { ...existing, name: clean, mix: state.mix }
    : { id: newSetId(), name: clean, mix: state.mix, factory: false, createdAt: Date.now() };
  const sets = existing
    ? state.sets.map((set) => (set.id === existing.id ? saved : set))
    : [...state.sets, saved];

  setState({ sets, activeSetId: saved.id, activeSetModified: false });
  return saved;
}

/**
 * A set brings its channels and the heartbeat tempo, never the master: that fader is how
 * loud the room is right now, and whoever pulled it down for a sleeping baby must not get
 * it pushed back up by choosing another set (a set still stores the master it was saved
 * with; it is simply not applied).
 */
function loadSet(id: string): void {
  const set = state.sets.find((candidate) => candidate.id === id);
  if (disposed || !set) return;
  const mix: Mix = { ...set.mix, master: state.mix.master };
  engine.applyMix(mix, LOAD_CROSSFADE_SECONDS);
  setState({ mix, activeSetId: set.id, activeSetModified: false });
}

function renameSet(id: string, name: string): boolean {
  const clean = cleanSetName(name);
  const target = state.sets.find((set) => set.id === id);
  if (disposed || !target || target.factory || clean === '') return false;
  // Two sets with the same name (factory ones included) cannot be told apart in the list,
  // and "save over the set with this name" would no longer have one answer.
  const key = setNameKey(clean);
  if (state.sets.some((set) => set.id !== id && setNameKey(set.name) === key)) return false;
  if (target.name !== clean) {
    setState({ sets: state.sets.map((set) => (set.id === id ? { ...set, name: clean } : set)) });
  }
  return true;
}

function deleteSet(id: string): void {
  const target = state.sets.find((set) => set.id === id);
  if (!target || target.factory) return;
  const sets = state.sets.filter((set) => set.id !== id);
  setState(
    state.activeSetId === id ? { sets, activeSetId: null, activeSetModified: false } : { sets },
  );
}

/* ─────────────────────────────────── The rest ──────────────────────────────────── */

function openBooth(): void {
  if (disposed) return;
  try {
    // Synchronous, inside the tap on "Abrir cabina": iOS only unlocks audio in a gesture.
    engine.unlock();
  } catch {
    // Never trap the user on the welcome screen; play() unlocks again anyway.
  }
  setState({ welcomed: true });
}

function setNightMode(on: boolean): void {
  setState({ nightMode: Boolean(on) });
}

function setWakeLockEnabled(on: boolean): void {
  setState({ wakeLockEnabled: Boolean(on) });
}

function clearError(): void {
  setState({ error: null });
}

function getLevel(target: MeterTarget): number {
  return engine.getLevel(target);
}

export const actions: BoothActions = {
  openBooth,
  play,
  stop,
  togglePlay,
  setChannelVolume,
  setChannelMuted,
  toggleMute,
  setMaster,
  setHeartBpm,
  setTimer,
  saveSet,
  loadSet,
  renameSet,
  deleteSet,
  setNightMode,
  setWakeLockEnabled,
  clearError,
  getLevel,
};

/* ─────────────────────────────────── Wiring ────────────────────────────────────── */

function onVisibilityChange(): void {
  if (document.visibilityState === 'hidden') flushPersist();
  // A background page may never have received the storage event.
  else resyncSetsFromStorage();
  checkSleepDeadline();
}

function onPageShow(): void {
  resyncSetsFromStorage();
  checkSleepDeadline();
}

function onStorage(event: StorageEvent): void {
  // key === null: the whole storage was cleared.
  if (event.key === null || event.key === STORAGE_KEY) resyncSetsFromStorage();
}

const hasDom = typeof window !== 'undefined' && typeof document !== 'undefined';

// Works before the audio is unlocked: the engine remembers the values.
engine.applyMix(state.mix, 0);

const offExternalState = engine.onExternalStateChange(handleExternalState);
const offWakeLock = onWakeLockChange((active: boolean) => setState({ wakeLockActive: active }));

if (hasDom) {
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('pagehide', flushPersist);
  window.addEventListener('pageshow', onPageShow);
  window.addEventListener('focus', checkSleepDeadline);
  window.addEventListener('storage', onStorage);
}

slots.teardown = () => {
  flushPersist();
  disposed = true;
  if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
  deadlineTimer = undefined;
  offExternalState();
  offWakeLock();
  if (hasDom) {
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('pagehide', flushPersist);
    window.removeEventListener('pageshow', onPageShow);
    window.removeEventListener('focus', checkSleepDeadline);
    window.removeEventListener('storage', onStorage);
  }
  try {
    engine.stop();
  } catch {
    // The replaced instance is going away regardless.
  }
};

const mediaHandlers: MediaSessionHandlers = {
  // A lock-screen "play" is a legitimate activation for audio.
  play,
  pause: stopFromLockScreen,
  stop: stopFromLockScreen,
};
const mediaAlreadyRegistered = slots.media !== undefined;
slots.media = mediaHandlers;
if (!mediaAlreadyRegistered) {
  initMediaSession({
    play: () => slots.media?.play(),
    pause: () => slots.media?.pause(),
    stop: () => slots.media?.stop(),
  });
}

syncWakeLock();
syncMediaSession();

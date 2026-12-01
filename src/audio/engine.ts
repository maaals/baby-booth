/**
 * The audio engine behind the BoothEngine contract (see api.ts).
 *
 * Phases:
 *   stopped  → nothing sounds, no voices exist, hardware released
 *   starting → play() was called, waiting for the context to actually run
 *   playing  → audible
 *   stopping → fading out after stop(); voices are torn down when the fade ends
 *   lost     → we want to play but the OS took the audio away (call, lock-screen pause,
 *              unplugged headphones). Voices are kept so it can come back by itself.
 *
 * Every play()/stop() bumps `generation`; anything asynchronous (fade-end teardown, the
 * start promise, recovery) carries the generation it was created under and does nothing
 * if a newer play/stop has happened since.
 */
import { HEART_BPM_DEFAULT, HEART_BPM_MAX, HEART_BPM_MIN, STORAGE_PREFIX } from '../config';
import { CHANNEL_IDS } from '../types';
import type { ChannelId, MeterTarget, Mix } from '../types';
import type { BoothEngine } from './api';
import { BufferBank } from './buffers';
import type { NoiseKind } from './buffers';
import { buildGraph } from './graph';
import type { Graph, Strip } from './graph';
import { createHeartVoice } from './heartbeat';
import type { HeartVoice } from './heartbeat';
import { OUTPUT_STRATEGY, Output, usesAudioSession } from './output';
import { setNow, smoothTo } from './params';
import { LOOP_SLOTS, createNoiseVoice } from './patch';
import type { Voice } from './patch';
import { createRainVoice } from './rain';
import { SleepFade } from './sleepFade';
import { createWavesVoice } from './waves';

type Phase = 'stopped' | 'starting' | 'playing' | 'stopping' | 'lost';

/** Time constants of the exponential smoothing applied to every fader and mute change. */
const FADER_TAU = 0.03;
const MUTE_TAU = 0.035;
const MASTER_TAU = 0.04;
const DEFAULT_MIX_RAMP_SECONDS = 0.6;

const FADE_IN_SECONDS = 0.5;
const FADE_OUT_SECONDS = 0.5;
/** Slower fade when sound comes back by itself (nobody is expecting it). */
const RECOVER_FADE_IN_SECONDS = 0.8;
const EXTERNAL_PAUSE_FADE_SECONDS = 0.15;

/** A voice whose channel went silent is stopped this long after its gain has settled. */
const PARK_EXTRA_SECONDS = 1.5;
/** A context resumed by unlock() but never played is suspended again after this. */
const IDLE_SUSPEND_MS = 4000;
/** A context resume this soon after one of our own resume/suspend calls is ours, not the OS's. */
const ADOPT_GUARD_MS = 3000;
const PREWARM_GAP_MS = 60;
/** play() waits this long for the audio clock to start moving before trying to revive it. */
const CLOCK_START_MS = 2500;
/**
 * How long after an OS interruption coming back to the page still restarts the sound by
 * itself: enough for a notification or a declined call, not for "hours later".
 */
const LOST_RECOVERY_WINDOW_MS = 120_000;

/* Noise pre-generation before any AudioContext exists (see prewarmEarly). */
const SAMPLE_RATE_KEY = `${STORAGE_PREFIX}:sample-rate`;
const DEFAULT_SAMPLE_RATE = 48000;
const EARLY_PREWARM_DELAY_MS = 400;
const EARLY_PREWARM_GAP_MS = 80;
const EARLY_IDLE_TIMEOUT_MS = 1500;

/** The sample rate the last AudioContext ran at on this device: the best guess for the next one. */
function rememberedSampleRate(): number {
  try {
    const stored = Number(localStorage.getItem(SAMPLE_RATE_KEY));
    if (Number.isFinite(stored) && stored >= 8000 && stored <= 192000) return stored;
  } catch {
    /* no storage: the default will do */
  }
  return DEFAULT_SAMPLE_RATE;
}

/*
 * Level of each channel at full fader, on top of the RMS written into the buffers
 * (buffers.ts). Chosen for similar perceived loudness: white noise sounds much louder
 * than brown at equal RMS (the ear, and a phone speaker even more, is deaf to bass).
 */
const TRIM: Record<ChannelId, number> = {
  white: 0.38,
  pink: 0.76,
  brown: 1.15,
  rain: 1.1,
  waves: 1,
  heart: 1,
};

/** Buffers each channel needs, to pre-generate them in the right order. */
const NEEDS: Record<ChannelId, readonly NoiseKind[]> = {
  white: ['white'],
  pink: ['pink'],
  brown: ['brown'],
  rain: ['white', 'pink', 'drops'],
  waves: ['pink', 'brown', 'white'],
  heart: [],
};

/** Audio taper: fader position 0..1 → gain. Exactly 0 at the bottom, −12 dB at half way. */
function taper(position: number): number {
  return position * position;
}

function unit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function noop(): void {
  /* intentionally empty */
}

class Engine implements BoothEngine {
  private readonly bank = new BufferBank();
  private readonly sleep = new SleepFade();
  private readonly listeners = new Set<(playing: boolean) => void>();

  /* The mix as last requested. It exists before the graph does. */
  private readonly volumes: Record<ChannelId, number> = {
    white: 0,
    pink: 0,
    brown: 0,
    rain: 0,
    waves: 0,
    heart: 0,
  };
  private readonly mutes: Record<ChannelId, boolean> = {
    white: false,
    pink: false,
    brown: false,
    rain: false,
    waves: false,
    heart: false,
  };
  private masterPosition = 0.8;
  private bpm = HEART_BPM_DEFAULT;

  private output: Output | null = null;
  private graph: Graph | null = null;
  private heartVoice: HeartVoice | null = null;
  /** Last gain sent to the master param; −1 = nothing sent yet. */
  private masterTarget = -1;

  private phase: Phase = 'stopped';
  private generation = 0;
  private startPromise: Promise<void> | null = null;

  private stopTimer: number | null = null;
  private sentinel: { source: AudioScheduledSourceNode; mute: GainNode } | null = null;
  private idleTimer: number | null = null;
  private prewarmTimer: number | null = null;
  private earlyPending = false;
  private earlyRate = rememberedSampleRate();

  private recovering = false;
  /** The context misbehaved; the next play() builds a fresh one inside its gesture. */
  private suspect = false;
  /** We asked the context to resume and have not seen it run yet. */
  private selfResume = false;
  private lastSelfAction = 0;
  /** stop() arrived while the OS was holding the audio: the OS may still give it back. */
  private osPaused = false;
  /** Why and when (wall clock) the phase became 'lost'. */
  private lostBy: 'carrier' | 'context' = 'context';
  private lostAt = 0;

  constructor() {
    if (typeof document !== 'undefined' && typeof window !== 'undefined') {
      document.addEventListener('visibilitychange', this.handlePageBack);
      window.addEventListener('pageshow', this.handlePageBack);
    }
  }

  /* ───────────────────────────── Public contract ───────────────────────────── */

  unlock(): void {
    try {
      this.ensureGraph();
      this.prewarm();
      const output = this.output;
      if (output && this.phase === 'stopped') {
        if (!output.running) {
          this.markSelfAction(true);
          output.resumeContext();
        }
        this.armIdle();
      }
    } catch {
      /* never throws: if audio cannot be set up, play() reports it */
    }
  }

  applyMix(mix: Mix, rampSeconds: number = DEFAULT_MIX_RAMP_SECONDS): void {
    try {
      for (const id of CHANNEL_IDS) {
        const channel = mix.channels[id];
        if (!channel) continue;
        this.volumes[id] = unit(channel.volume);
        this.mutes[id] = Boolean(channel.muted);
      }
      this.masterPosition = unit(mix.master);
      // setTargetAtTime covers 98 % of the way in four time constants.
      const ramp = Number.isFinite(rampSeconds) ? Math.max(0, rampSeconds) : DEFAULT_MIX_RAMP_SECONDS;
      const tau = Math.max(0.005, ramp / 4);
      for (const id of CHANNEL_IDS) this.pushChannel(id, tau);
      this.pushMaster(tau);
      this.setHeartBpm(mix.heartBpm);
    } catch {
      /* a malformed mix must not break the caller */
    }
    this.prewarmEarly(EARLY_PREWARM_DELAY_MS);
  }

  setChannelVolume(id: ChannelId, volume: number): void {
    if (!(id in this.volumes)) return;
    this.volumes[id] = unit(volume);
    this.pushChannel(id, FADER_TAU);
  }

  setChannelMuted(id: ChannelId, muted: boolean): void {
    if (!(id in this.mutes)) return;
    this.mutes[id] = Boolean(muted);
    this.pushChannel(id, MUTE_TAU);
  }

  setMaster(volume: number): void {
    this.masterPosition = unit(volume);
    this.pushMaster(MASTER_TAU);
  }

  setHeartBpm(bpm: number): void {
    const safe = Number.isFinite(bpm) ? bpm : HEART_BPM_DEFAULT;
    this.bpm = Math.min(HEART_BPM_MAX, Math.max(HEART_BPM_MIN, safe));
    try {
      this.heartVoice?.setBpm(this.bpm);
    } catch {
      /* keeps the previous tempo */
    }
  }

  play(): Promise<void> {
    if (this.phase === 'starting' || this.phase === 'playing') {
      return this.startPromise ?? Promise.resolve();
    }

    let graph: Graph;
    let output: Output;
    try {
      if (this.suspect && this.phase !== 'stopping') {
        // A context that failed to start or froze is not worth reviving: a fresh one,
        // created inside this user gesture, is the reliable cure on iOS.
        this.disposeGraph();
        this.phase = 'stopped';
      }
      graph = this.ensureGraph();
      if (!this.output) throw new Error('Audio output unavailable');
      output = this.output;
    } catch (error) {
      return Promise.reject(toError(error));
    }

    const generation = ++this.generation;
    this.cancelStopWatch();
    this.clearIdle();
    this.phase = 'starting';
    this.osPaused = false;
    this.markSelfAction(true);

    // Gesture-critical calls first, synchronously: session type, resume(), <audio>.play().
    const clockBefore = graph.ctx.currentTime;
    const begun = output.begin();

    // May block for tens of milliseconds if the noise buffers were not generated ahead of
    // time (see prewarmEarly), so the fade-in is scheduled only afterwards.
    this.syncVoices();
    this.fadeIn(graph, FADE_IN_SECONDS);
    this.prewarm();

    const started = begun
      .then(() => this.confirmClock(output, generation, clockBefore))
      .then(
        () => {
          if (this.generation !== generation || this.phase !== 'starting') return;
          this.phase = 'playing';
          this.selfResume = false;
          // The audio clock only started moving now: line the sleep fade up with it.
          this.syncSleep();
          this.handleContextState();
        },
        (error: unknown) => {
          if (this.generation === generation && this.phase === 'starting') {
            this.suspect = true;
            this.finishStop(generation);
          }
          throw toError(error);
        },
      );
    // The caller owns the rejection; this only keeps it from being reported as unhandled.
    started.catch(noop);
    this.startPromise = started;
    return started;
  }

  /**
   * A context can report 'running' while its clock stands still: an output that is slow
   * to start (a Bluetooth speaker waking up), or a known WebKit state. play() resolves
   * only once sound is really being rendered. The fade-in is already scheduled on that
   * clock, so it simply plays out when the clock starts. If it never does, play() rejects:
   * the hardware is released and the caller can tell the user to tap again, instead of
   * the button silently flipping back a second later.
   */
  private async confirmClock(output: Output, generation: number, since: number): Promise<void> {
    const starting = (): boolean =>
      this.output === output && this.generation === generation && this.phase === 'starting';
    if (!starting() || (await output.clockPasses(since, CLOCK_START_MS))) return;
    if (!starting()) return;
    // Only now, not earlier: cycling the context restarts the output stream, which makes
    // a slow device slower. It is the cure for WebKit's frozen clock, though.
    const result = await output.recover(starting);
    if (!starting() || result === 'ok') return;
    if (await output.clockPasses(since, 0)) return;
    throw new Error('The audio clock did not start');
  }

  stop(): void {
    this.sleep.clear();
    if (this.phase === 'stopping') return;
    if (this.phase === 'stopped') {
      this.osPaused = false;
      this.syncSleep();
      return;
    }
    this.osPaused = this.phase === 'lost';
    const generation = ++this.generation;
    const graph = this.graph;
    const output = this.output;
    if (!graph || !output || !output.running || this.isSilent(graph)) {
      // Nothing is audible: no fade to wait for.
      this.finishStop(generation);
      return;
    }
    this.phase = 'stopping';
    try {
      const end = graph.transport.fadeTo(0, graph.ctx.currentTime, FADE_OUT_SECONDS);
      this.watchStop(generation, end);
    } catch {
      this.finishStop(generation);
    }
  }

  isPlaying(): boolean {
    return this.phase === 'starting' || this.phase === 'playing';
  }

  setSleepDeadline(endsAt: number | null, fadeMs: number): void {
    if (endsAt === null || !Number.isFinite(endsAt)) this.sleep.clear();
    else this.sleep.set(endsAt, fadeMs);
    this.syncSleep();
  }

  getLevel(target: MeterTarget): number {
    const graph = this.graph;
    if (!graph) return 0;
    const meter = target === 'master' ? graph.masterMeter : graph.strips[target]?.meter;
    if (!meter) return 0;
    const rendering =
      (this.phase === 'starting' || this.phase === 'playing' || this.phase === 'stopping') &&
      this.output !== null &&
      this.output.running;
    return meter.read(rendering, performance.now());
  }

  onExternalStateChange(cb: (playing: boolean) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  /* ───────────────────────────── Graph lifetime ────────────────────────────── */

  private ensureGraph(): Graph {
    if (this.graph && this.output && !this.output.closed) return this.graph;
    this.disposeGraph();
    const output: Output = new Output({
      onContextState: () => {
        if (this.output === output) this.handleContextState();
      },
      onCarrierPaused: () => {
        if (this.output === output) this.handleCarrierPaused();
      },
      onCarrierResumed: () => {
        if (this.output === output) this.handleCarrierResumed();
      },
    });
    let graph: Graph;
    try {
      graph = buildGraph(output.ctx, output.input);
    } catch (error) {
      output.dispose();
      throw error;
    }
    this.output = output;
    this.graph = graph;
    this.rememberSampleRate(output.ctx.sampleRate);
    this.suspect = false;
    this.masterTarget = -1;
    this.sleep.reset();
    // The mix requested before the graph existed.
    for (const id of CHANNEL_IDS) this.pushChannel(id, 0);
    this.pushMaster(0);
    return graph;
  }

  private disposeGraph(): void {
    this.cancelStopWatch();
    this.clearIdle();
    if (this.prewarmTimer !== null) {
      clearTimeout(this.prewarmTimer);
      this.prewarmTimer = null;
    }
    if (this.graph) this.teardownVoices(this.graph);
    this.output?.dispose();
    this.graph = null;
    this.output = null;
    this.heartVoice = null;
    this.recovering = false;
  }

  /* ───────────────────────────── Faders and voices ─────────────────────────── */

  private channelGain(id: ChannelId): number {
    return this.mutes[id] ? 0 : taper(this.volumes[id]) * TRIM[id];
  }

  /** Voices only run while we intend to sound. */
  private wantsVoices(): boolean {
    return this.phase === 'starting' || this.phase === 'playing' || this.phase === 'lost';
  }

  private pushChannel(id: ChannelId, timeConstant: number): void {
    const graph = this.graph;
    if (!graph) return;
    const strip = graph.strips[id];
    const target = this.channelGain(id);
    try {
      // Before scheduling the ramp: building a voice can block, and a ramp scheduled
      // first would be over by the time the sound starts (an audible hard onset).
      if (target > 0 && this.wantsVoices()) this.ensureVoice(graph, strip);

      if (target !== strip.target) {
        const now = graph.ctx.currentTime;
        if (this.phase === 'stopped') setNow(strip.gain.gain, target, now);
        else smoothTo(strip.gain.gain, target, now, timeConstant);
        strip.target = target;
      }
      if (target > 0) this.unpark(strip);
      else this.park(strip, timeConstant);
    } catch {
      /* a failed update leaves the previous level */
    }
  }

  private pushMaster(timeConstant: number): void {
    const graph = this.graph;
    if (!graph) return;
    const target = taper(this.masterPosition);
    if (target === this.masterTarget) return;
    const now = graph.ctx.currentTime;
    if (this.phase === 'stopped') setNow(graph.master.gain, target, now);
    else smoothTo(graph.master.gain, target, now, timeConstant);
    this.masterTarget = target;
  }

  private syncVoices(): void {
    const graph = this.graph;
    if (!graph) return;
    for (const id of CHANNEL_IDS) {
      if (this.channelGain(id) <= 0) continue;
      const strip = graph.strips[id];
      this.unpark(strip);
      this.ensureVoice(graph, strip);
    }
  }

  private buildVoice(ctx: AudioContext, id: Exclude<ChannelId, 'heart'>): Voice {
    const bank = this.bank;
    switch (id) {
      case 'white':
        return createNoiseVoice(ctx, bank.get(ctx, 'white'), LOOP_SLOTS.white.channel);
      case 'pink':
        return createNoiseVoice(ctx, bank.get(ctx, 'pink'), LOOP_SLOTS.pink.channel);
      case 'brown':
        return createNoiseVoice(ctx, bank.get(ctx, 'brown'), LOOP_SLOTS.brown.channel);
      case 'rain':
        return createRainVoice(ctx, bank.get(ctx, 'white'), bank.get(ctx, 'pink'), bank.get(ctx, 'drops'));
      case 'waves':
        return createWavesVoice(ctx, bank.get(ctx, 'pink'), bank.get(ctx, 'brown'), bank.get(ctx, 'white'));
    }
  }

  private ensureVoice(graph: Graph, strip: Strip): void {
    if (strip.voice) return;
    const ctx = graph.ctx;
    let voice: Voice | null = null;
    try {
      if (strip.id === 'heart') {
        const buffer = this.bank.heartNow(ctx);
        if (!buffer) {
          this.requestHeart(graph, strip);
          return;
        }
        const heart = createHeartVoice(ctx, buffer, this.bpm);
        voice = heart;
        heart.output.connect(strip.gain);
        heart.start();
        this.heartVoice = heart;
      } else {
        voice = this.buildVoice(ctx, strip.id);
        voice.output.connect(strip.gain);
        voice.start();
      }
      strip.voice = voice;
    } catch {
      // The channel stays silent; the next fader move or play() tries again.
      voice?.stop();
    }
  }

  /** The heartbeat cycle is rendered asynchronously; the voice is attached when ready. */
  private requestHeart(graph: Graph, strip: Strip): void {
    if (strip.pending) return;
    strip.pending = true;
    this.bank.loadHeart(graph.ctx).then(
      () => {
        strip.pending = false;
        if (this.graph === graph && this.wantsVoices() && this.channelGain('heart') > 0) {
          this.ensureVoice(graph, strip);
        }
      },
      () => {
        strip.pending = false;
      },
    );
  }

  private stopVoice(strip: Strip): void {
    const voice = strip.voice;
    strip.voice = null;
    if (strip.id === 'heart') this.heartVoice = null;
    voice?.stop();
  }

  /**
   * A silent channel does not need its generator running all night. The timer may fire
   * late on a hidden page; that only delays the saving, the channel is silent either way.
   */
  private park(strip: Strip, timeConstant: number): void {
    if (!strip.voice || strip.parkTimer !== null) return;
    const delayMs = (timeConstant * 8 + PARK_EXTRA_SECONDS) * 1000;
    strip.parkTimer = window.setTimeout(() => {
      strip.parkTimer = null;
      if (strip.target === 0 && this.channelGain(strip.id) === 0) this.stopVoice(strip);
    }, delayMs);
  }

  private unpark(strip: Strip): void {
    if (strip.parkTimer === null) return;
    clearTimeout(strip.parkTimer);
    strip.parkTimer = null;
  }

  private teardownVoices(graph: Graph): void {
    for (const id of CHANNEL_IDS) {
      const strip = graph.strips[id];
      this.unpark(strip);
      this.stopVoice(strip);
    }
  }

  /* ───────────────────────────── Buffer pre-generation ─────────────────────── */

  private nextMissingBuffer(ctx: AudioContext): NoiseKind | null {
    for (const audible of [true, false]) {
      for (const id of CHANNEL_IDS) {
        if (this.channelGain(id) > 0 !== audible) continue;
        for (const kind of NEEDS[id]) {
          if (!this.bank.has(ctx, kind)) return kind;
        }
      }
    }
    return null;
  }

  private rememberSampleRate(rate: number): void {
    if (rate === this.earlyRate) return;
    this.earlyRate = rate;
    try {
      localStorage.setItem(SAMPLE_RATE_KEY, String(rate));
    } catch {
      /* next launch guesses the default */
    }
  }

  /** What the current mix will play that has not been generated yet (no context needed). */
  private nextEarlyBuffer(): NoiseKind | null {
    for (const id of CHANNEL_IDS) {
      if (this.channelGain(id) <= 0) continue;
      for (const kind of NEEDS[id]) {
        if (!this.bank.pregenerated(kind, this.earlyRate)) return kind;
      }
    }
    return null;
  }

  /**
   * Returning users land straight on the desk: nothing has generated the noise before
   * their first Play, and doing it inside that tap freezes the button for a moment on a
   * slow phone. So the number crunching is done ahead, in idle moments after the page
   * loads, without an AudioContext (one must not be created before a user gesture): one
   * channel of one buffer per slice, only for what the current mix will play, at the
   * sample rate the last context ran at. If that guess turns out wrong the result is
   * discarded and play() generates on demand, exactly as it would have without this.
   * Once a context exists, prewarm() takes over.
   */
  private prewarmEarly(delayMs: number): void {
    if (this.graph || this.earlyPending) return;
    if (typeof window === 'undefined' || this.nextEarlyBuffer() === null) return;
    this.earlyPending = true;
    const slice = (): void => {
      this.earlyPending = false;
      if (this.graph) return;
      try {
        const kind = this.nextEarlyBuffer();
        if (kind === null) return;
        this.bank.pregenerate(kind, this.earlyRate);
      } catch {
        return; // generated on demand instead
      }
      this.prewarmEarly(EARLY_PREWARM_GAP_MS);
    };
    window.setTimeout(() => {
      // Not in Safari: there the timeout alone spaces the slices out.
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(slice, { timeout: EARLY_IDLE_TIMEOUT_MS });
      } else {
        slice();
      }
    }, delayMs);
  }

  /**
   * Generates the remaining buffers one per task, audible channels first, so that neither
   * the first Play nor the first touch of another fader has to wait for them.
   */
  private prewarm(): void {
    const graph = this.graph;
    if (!graph || this.prewarmTimer !== null) return;
    this.bank.loadHeart(graph.ctx).catch(noop);
    const step = (): void => {
      this.prewarmTimer = null;
      const current = this.graph;
      if (!current) return;
      try {
        const kind = this.nextMissingBuffer(current.ctx);
        if (!kind) return;
        this.bank.get(current.ctx, kind);
        this.prewarmTimer = window.setTimeout(step, PREWARM_GAP_MS);
      } catch {
        /* generated on demand instead */
      }
    };
    this.prewarmTimer = window.setTimeout(step, PREWARM_GAP_MS);
  }

  /* ───────────────────────────── Transport ─────────────────────────────────── */

  /** Nothing can be heard: the transport sits at zero and nothing will raise it. */
  private isSilent(graph: Graph): boolean {
    return graph.transport.restsAtZero(graph.ctx.currentTime);
  }

  /** Sleep fade into place, then the transport up from wherever it is (0 when stopped). */
  private fadeIn(graph: Graph, seconds: number): void {
    const now = graph.ctx.currentTime;
    try {
      this.sleep.sync(now, graph.sleep, this.isSilent(graph));
    } catch {
      /* re-synced once the context runs */
    }
    try {
      graph.transport.fadeTo(1, now, seconds);
    } catch {
      graph.transport.jump(1, now);
    }
  }

  private markSelfAction(resuming: boolean): void {
    this.selfResume = resuming;
    this.lastSelfAction = Date.now();
  }

  /**
   * Arms the end of the fade-out twice: a timer, and the 'ended' event of a silent source
   * stopped on the audio clock. Timers are throttled or frozen on a hidden page; the
   * event is not.
   */
  private watchStop(generation: number, endTime: number): void {
    const finish = (): void => this.finishStop(generation);
    this.stopTimer = window.setTimeout(finish, (FADE_OUT_SECONDS + 0.12) * 1000);
    const graph = this.graph;
    const output = this.output;
    if (!graph || !output) return;
    try {
      const ctx = graph.ctx;
      const source: AudioScheduledSourceNode =
        typeof ctx.createConstantSource === 'function' ? ctx.createConstantSource() : ctx.createOscillator();
      const mute = ctx.createGain();
      mute.gain.value = 0;
      source.connect(mute);
      mute.connect(output.input);
      source.onended = finish;
      source.start();
      source.stop(endTime + 0.03);
      this.sentinel = { source, mute };
    } catch {
      /* the timer alone will do */
    }
  }

  private cancelStopWatch(): void {
    if (this.stopTimer !== null) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    const sentinel = this.sentinel;
    if (!sentinel) return;
    this.sentinel = null;
    sentinel.source.onended = null;
    try {
      sentinel.source.stop();
    } catch {
      /* already stopped */
    }
    try {
      sentinel.source.disconnect();
      sentinel.mute.disconnect();
    } catch {
      /* already disconnected */
    }
  }

  /** End of a stop: the transport is at zero, so sources can be cut without a click. */
  private finishStop(generation: number): void {
    if (generation !== this.generation || this.phase === 'stopped') return;
    this.cancelStopWatch();
    this.phase = 'stopped';
    this.startPromise = null;
    const graph = this.graph;
    const output = this.output;
    if (graph) {
      this.teardownVoices(graph);
      try {
        const now = graph.ctx.currentTime;
        graph.transport.jump(0, now);
        // The sleep fade was cleared by stop() (or replaced since): reset the gain now
        // that nothing is audible, never while the fade-out was still running.
        this.sleep.sync(now, graph.sleep, true);
      } catch {
        /* re-synced on the next play() */
      }
    }
    if (!output) return;
    if (this.osPaused && !output.running) {
      // The OS is holding the context (interrupted, or paused from the lock screen).
      // Suspending it ourselves as well could stop the OS from ever resuming it.
      this.selfResume = false;
      output.releaseElements();
      return;
    }
    this.markSelfAction(false);
    output.release();
  }

  private armIdle(): void {
    this.clearIdle();
    this.idleTimer = window.setTimeout(() => {
      this.idleTimer = null;
      const output = this.output;
      if (!output || this.phase !== 'stopped') return;
      this.markSelfAction(false);
      output.release();
    }, IDLE_SUSPEND_MS);
  }

  private clearIdle(): void {
    if (this.idleTimer === null) return;
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  /* ───────────────────────────── Sleep fade ────────────────────────────────── */

  private syncSleep(): void {
    const graph = this.graph;
    // During the fade-out of a stop the gain is left alone: bringing it back to full
    // there would swell the level up just before silence.
    if (!graph || this.phase === 'stopping') return;
    try {
      this.sleep.sync(graph.ctx.currentTime, graph.sleep, this.phase === 'stopped' || this.isSilent(graph));
    } catch {
      /* re-synced on the next opportunity */
    }
  }

  /* ───────────────────────────── External changes ──────────────────────────── */

  private emit(playing: boolean): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(playing);
      } catch {
        /* a listener must not break the engine */
      }
    }
  }

  private handleContextState(): void {
    const output = this.output;
    // While a recovery cycles the context through suspend/resume, only its outcome counts.
    if (!output || this.recovering) return;
    const running = output.running;
    switch (this.phase) {
      case 'playing':
        if (!running) this.markLost();
        break;
      case 'lost':
        if (running) this.resumePlayback();
        break;
      case 'stopping':
        // Nothing left to fade if the context stopped rendering.
        if (!running) this.finishStop(this.generation);
        break;
      case 'stopped':
        if (running) this.handleRunningWhileStopped();
        break;
      case 'starting':
        // Decided by the promise of Output.begin().
        break;
    }
  }

  private markLost(): void {
    this.phase = 'lost';
    this.lostBy = 'context';
    this.lostAt = Date.now();
    this.startPromise = null;
    const graph = this.graph;
    if (graph) {
      // Applied when the context renders again, so it cannot come back at full blast.
      graph.transport.jump(0, graph.ctx.currentTime);
    }
    this.emit(false);
  }

  /** Sound comes back without the caller asking: from 'lost', or adopted from 'stopped'. */
  private resumePlayback(): void {
    const graph = this.graph;
    if (!graph) return;
    this.generation++;
    this.cancelStopWatch();
    this.clearIdle();
    this.phase = 'playing';
    this.startPromise = null;
    this.osPaused = false;
    this.selfResume = false;
    this.syncVoices();
    this.fadeIn(graph, RECOVER_FADE_IN_SECONDS);
    this.output?.startCarrier();
    this.emit(true);
  }

  private handleRunningWhileStopped(): void {
    if (this.selfResume) {
      // Our own unlock(): let it idle for a moment in case Play follows, then release.
      this.selfResume = false;
      if (this.idleTimer === null) this.armIdle();
      return;
    }
    const adopt =
      OUTPUT_STRATEGY.adoptExternalResume &&
      this.osPaused &&
      usesAudioSession() &&
      Date.now() - this.lastSelfAction > ADOPT_GUARD_MS;
    if (adopt) this.resumePlayback();
    else this.armIdle();
  }

  /** The silent carrier was paused from outside: the OS wants us quiet (focus loss, unplug…). */
  private handleCarrierPaused(): void {
    if (this.phase !== 'playing') return;
    const graph = this.graph;
    const generation = ++this.generation;
    this.phase = 'lost';
    this.lostBy = 'carrier';
    this.lostAt = Date.now();
    this.startPromise = null;
    if (graph) {
      try {
        graph.transport.fadeTo(0, graph.ctx.currentTime, EXTERNAL_PAUSE_FADE_SECONDS);
      } catch {
        graph.transport.jump(0, graph.ctx.currentTime);
      }
    }
    // Free the hardware once the short fade is over (late is fine: it is silent by then).
    window.setTimeout(() => {
      if (this.generation !== generation || this.phase !== 'lost') return;
      this.markSelfAction(false);
      this.output?.suspendContext();
    }, (EXTERNAL_PAUSE_FADE_SECONDS + 0.15) * 1000);
    this.emit(false);
  }

  /** The carrier was started from outside (focus returned, or a media key without handler). */
  private handleCarrierResumed(): void {
    const output = this.output;
    if (!output) return;
    if (this.phase === 'lost') {
      if (output.running) {
        this.resumePlayback();
      } else {
        this.markSelfAction(true);
        output.resumeContext();
      }
      return;
    }
    // Not something we want playing: put the carrier back to sleep.
    if (this.phase === 'stopped') output.releaseElements();
  }

  private readonly handlePageBack = (): void => {
    if (document.visibilityState !== 'visible') return;
    if (this.phase === 'lost') {
      /*
       * The OS paused the carrier (another app took the audio, headphones unplugged): it
       * wants us quiet. If that was only a moment (a call, an alarm), the browser restarts
       * the carrier by itself and handleCarrierResumed() brings the sound back. Merely
       * looking at the page must not start sound, nor take the audio away from that app.
       */
      if (this.lostBy === 'carrier') return;
      // An interruption nobody came back from in time: no sound out of nowhere hours later.
      if (Date.now() - this.lostAt > LOST_RECOVERY_WINDOW_MS) {
        this.expireLost();
        return;
      }
    } else if (this.phase !== 'playing') {
      return;
    }
    // The audio clock may have stood still while the wall clock did not.
    this.syncSleep();
    this.tryRecover();
  };

  /**
   * A stale interruption becomes a plain stop (the caller already shows it as stopped).
   * The context is left to the OS if the OS is holding it; if the OS later resumes it by
   * itself, that is still adopted as play where the platform works that way.
   */
  private expireLost(): void {
    this.sleep.clear();
    this.osPaused = true;
    this.finishStop(++this.generation);
  }

  /** Checks that the context really renders and tries to bring it back if it does not. */
  private tryRecover(): void {
    const output = this.output;
    if (!output || this.recovering) return;
    if (this.phase !== 'playing' && this.phase !== 'lost') return;
    const generation = this.generation;
    const wanted = (): boolean =>
      this.output === output &&
      this.generation === generation &&
      (this.phase === 'playing' || this.phase === 'lost');
    /*
     * Runs just before the context is resumed or cycled, so only once it is known that
     * nothing is being rendered. In phase 'playing' nobody told us the sound had died and
     * the transport still sits at 1: left like that, the whole mix would be back at full
     * level from one render block to the next. Zeroed here (it lands on the first block
     * rendered, like the jump in markLost) and faded in below once the context runs.
     * Never done earlier: on a healthy context it would be an audible dropout.
     */
    let revived = false;
    const beforeRevive = (): void => {
      const graph = this.graph;
      if (!graph || this.phase !== 'playing') return;
      try {
        graph.transport.jump(0, graph.ctx.currentTime);
        revived = true;
      } catch {
        /* comes back unfaded, as it would have */
      }
    };
    this.recovering = true;
    if (!output.running) this.markSelfAction(true);
    output.recover(wanted, beforeRevive).then(
      (result) => {
        if (this.output !== output) return;
        this.recovering = false;
        this.selfResume = false;
        if (this.phase === 'stopped') {
          // stop() won the race against a resume that was already on its way.
          if (output.running) {
            this.markSelfAction(false);
            output.release();
          }
          return;
        }
        if (result === 'frozen') {
          this.suspect = true;
          if (this.phase === 'playing') this.markLost();
          if (this.phase === 'lost') {
            // Do not leave a running but mute context and a "playing" carrier behind:
            // the next play() builds a fresh context inside its gesture anyway.
            this.markSelfAction(false);
            output.release();
          }
          return;
        }
        this.handleContextState();
        if (revived && this.phase === 'playing' && this.generation === generation) {
          const graph = this.graph;
          if (result === 'ok' && graph && output.running) {
            this.syncVoices();
            this.fadeIn(graph, RECOVER_FADE_IN_SECONDS);
          } else {
            // The transport was zeroed and nothing will raise it: say so.
            this.markLost();
          }
        }
        this.syncSleep();
      },
      () => {
        if (this.output !== output) return;
        this.recovering = false;
        if (revived && this.phase === 'playing' && this.generation === generation) this.markLost();
      },
    );
  }
}

export function createEngine(): BoothEngine {
  return new Engine();
}

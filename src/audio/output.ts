/**
 * Output path and background playback. Everything platform-specific about "keep sounding
 * with the screen locked" lives here, so it can be tuned without touching the engine.
 *
 * State of the art (late 2026, most of it unverified on real devices by the sources):
 *  - iOS/WebKit: an AudioContext is interrupted on lock unless
 *    navigator.audioSession.type is 'playback' (works since iOS 17.5; it is also WebKit's
 *    condition for showing Now Playing). Re-asserted on every play.
 *  - Chromium/Android: Web Audio alone may get neither audio focus nor a media
 *    notification; a media element does. So a silent, looping <audio> "carrier" plays
 *    alongside the context everywhere except on WebKit with navigator.audioSession.
 *  - Routing the graph through MediaStreamAudioDestinationNode → <audio> is contested on
 *    iOS (second audio session, stalls, extra latency): kept only as an experimental flag.
 */

export const OUTPUT_STRATEGY = {
  /**
   * Silent <audio> carrier next to the AudioContext.
   * 'auto' = everywhere except WebKit with navigator.audioSession (iOS/Safari ≥ 16.4), so:
   * Android and desktop Chromium, Firefox, iOS < 16.4. Another engine gaining the
   * audioSession API keeps its carrier: there it is the only source of the media
   * notification and of audio focus.
   * Known gap: iOS 16.4-17.4 has the API, hence no carrier, but its 'playback' session
   * does not reliably survive a locked screen (WebKit bug 261554, fixed in 17.5), and the
   * carrier was reported not to help on those builds either. Background playback there is
   * not guaranteed. 'always' also runs the carrier on current iOS (untested: the 8 kHz
   * silent track shares the audio session with the mix), 'never' disables it.
   */
  carrier: 'auto' as 'auto' | 'always' | 'never',
  /** Experimental, iOS only: play the graph through a MediaStream-fed <audio> element. */
  streamBridge: false,
  /** navigator.audioSession.type requested on every play (WebKit only). */
  audioSessionType: 'playback',
  /**
   * WebKit's lock-screen controls can resume the AudioContext directly, without calling
   * the Media Session handlers. When the OS paused us and later resumes the context, take
   * it as "play" instead of leaving a running but silent context.
   */
  adoptExternalResume: true,
  /** Large render buffers: fewer glitches and less CPU with the screen off. */
  latencyHint: 'playback' as AudioContextLatencyCategory,
};

const START_TIMEOUT_MS = 3000;
const START_GRACE_MS = 400;
const STEP_TIMEOUT_MS = 1500;
const CLOCK_PROBE_MS = 250;
const CLOCK_POLL_MS = 50;
/** Pause between suspend() and resume() that revives a context with a frozen clock. */
const REVIVE_PAUSE_MS = 350;
const CARRIER_SECONDS = 12;
const CARRIER_RATE = 8000;

export type RecoverResult = 'ok' | 'blocked' | 'frozen' | 'aborted';

export interface OutputEvents {
  /** The AudioContext changed state (running / suspended / interrupted / closed). */
  onContextState(): void;
  /** The carrier element was paused by the browser or the OS, not by us. */
  onCarrierPaused(): void;
  /** The carrier element was started by the browser or the OS, not by us. */
  onCarrierResumed(): void;
}

interface AudioSessionLike {
  type: string;
}

function audioSession(): AudioSessionLike | null {
  if (typeof navigator === 'undefined') return null;
  return (navigator as Navigator & { audioSession?: AudioSessionLike }).audioSession ?? null;
}

/** Safari and every iOS browser (all of them WebKit) report "Apple Computer, Inc.". */
function isAppleWebKit(): boolean {
  if (typeof navigator === 'undefined') return false;
  return typeof navigator.vendor === 'string' && navigator.vendor.startsWith('Apple');
}

/**
 * True on the platform whose background audio is governed by navigator.audioSession:
 * WebKit that has the API. The engine check is explicit on purpose: the API alone says
 * nothing about how another engine behaves once it ships it.
 */
export function usesAudioSession(): boolean {
  return isAppleWebKit() && audioSession() !== null;
}

function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iP(hone|ad|od)/.test(navigator.userAgent) ||
    (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
  );
}

function noop(): void {
  /* intentionally empty */
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Runs a context operation that may reject, throw, or never settle (all three happen with
 * WebKit's 'interrupted' state). Resolves true only if it fulfilled in time.
 */
function attempt(operation: () => Promise<unknown> | undefined, timeoutMs: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    const finish = (ok: boolean): void => {
      clearTimeout(timer);
      resolve(ok);
    };
    try {
      const pending = operation();
      if (pending && typeof pending.then === 'function') {
        pending.then(
          () => finish(true),
          () => finish(false),
        );
      } else {
        finish(true);
      }
    } catch {
      finish(false);
    }
  });
}

function createContext(): AudioContext {
  const Ctor: typeof AudioContext | undefined =
    typeof window === 'undefined'
      ? undefined
      : (window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext);
  if (!Ctor) throw new Error('Web Audio API is not available');
  try {
    return new Ctor({ latencyHint: OUTPUT_STRATEGY.latencyHint });
  } catch {
    // Prefixed WebKit constructors reject an options object.
    return new Ctor();
  }
}

/** A WAV of (practically) silence, generated at runtime: no external audio file. */
function silentWavUrl(): string {
  const samples = CARRIER_SECONDS * CARRIER_RATE;
  const bytes = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(bytes);
  const text = (offset: number, value: string): void => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, CARRIER_RATE, true);
  view.setUint32(28, CARRIER_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples * 2, true);
  // One LSB of noise (−90 dBFS, inaudible) so nothing can classify the stream as empty.
  for (let i = 0; i < samples; i++) view.setInt16(44 + i * 2, Math.random() < 0.5 ? 0 : 1, true);
  return URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
}

export class Output {
  readonly ctx: AudioContext;
  /** Connect the graph here. */
  readonly input: GainNode;
  private readonly events: OutputEvents;
  private carrier: HTMLAudioElement | null = null;
  private carrierUrl: string | null = null;
  /** True while we want the carrier playing; tells our own pause()/play() from external ones. */
  private carrierWanted = false;
  private bridge: HTMLAudioElement | null = null;
  private recovery: Promise<RecoverResult> | null = null;
  private disposed = false;

  constructor(events: OutputEvents) {
    this.events = events;
    this.ctx = createContext();
    this.input = this.ctx.createGain();
    this.connectSink();
    this.ctx.addEventListener('statechange', this.handleState);
  }

  /** 'interrupted' (WebKit) is not in every TypeScript DOM lib, hence the string compare. */
  get running(): boolean {
    return !this.disposed && (this.ctx.state as string) === 'running';
  }

  get closed(): boolean {
    return this.disposed || (this.ctx.state as string) === 'closed';
  }

  private readonly handleState = (): void => {
    if (!this.disposed) this.events.onContextState();
  };

  private readonly handleCarrierPause = (): void => {
    if (this.disposed || !this.carrierWanted) return;
    this.carrierWanted = false;
    this.events.onCarrierPaused();
  };

  private readonly handleCarrierPlay = (): void => {
    if (this.disposed || this.carrierWanted) return;
    this.carrierWanted = true;
    this.events.onCarrierResumed();
  };

  private connectSink(): void {
    if (
      OUTPUT_STRATEGY.streamBridge &&
      isIOS() &&
      typeof Audio !== 'undefined' &&
      typeof this.ctx.createMediaStreamDestination === 'function'
    ) {
      try {
        const destination = this.ctx.createMediaStreamDestination();
        const element = new Audio();
        element.setAttribute('playsinline', '');
        element.srcObject = destination.stream;
        this.input.connect(destination);
        this.bridge = element;
        return;
      } catch {
        this.bridge = null;
      }
    }
    this.input.connect(this.ctx.destination);
  }

  private carrierEnabled(): boolean {
    if (typeof Audio === 'undefined') return false;
    const mode = OUTPUT_STRATEGY.carrier;
    if (mode === 'never') return false;
    if (mode === 'always') return true;
    return !usesAudioSession();
  }

  /** Starts (or keeps) the silent carrier. Must run inside the gesture on first use. */
  startCarrier(): void {
    if (this.disposed || !this.carrierEnabled()) return;
    try {
      let element = this.carrier;
      if (!element) {
        element = new Audio();
        element.loop = true;
        element.preload = 'auto';
        element.setAttribute('playsinline', '');
        this.carrierUrl = silentWavUrl();
        element.src = this.carrierUrl;
        element.addEventListener('pause', this.handleCarrierPause);
        element.addEventListener('play', this.handleCarrierPlay);
        this.carrier = element;
      }
      this.carrierWanted = true;
      if (element.paused) {
        const pending = element.play() as Promise<void> | undefined;
        if (pending) pending.catch(noop);
      }
    } catch {
      /* the carrier is a helper: audio works without it */
    }
  }

  private stopCarrier(): void {
    this.carrierWanted = false;
    try {
      this.carrier?.pause();
    } catch {
      /* ignored */
    }
  }

  private startBridge(): void {
    if (!this.bridge) return;
    try {
      const pending = this.bridge.play() as Promise<void> | undefined;
      if (pending) pending.catch(noop);
    } catch {
      /* ignored */
    }
  }

  /** Fire-and-forget resume, for gestures that do not start playback. */
  resumeContext(): void {
    if (this.disposed) return;
    void attempt(() => this.ctx.resume(), STEP_TIMEOUT_MS);
  }

  suspendContext(): void {
    if (this.disposed) return;
    void attempt(() => this.ctx.suspend(), STEP_TIMEOUT_MS);
  }

  /**
   * Starts the output. Every call that needs the user gesture (audio session type,
   * resume(), <audio>.play()) is made synchronously, before the first await.
   * Resolves when the context is actually running; rejects if the browser refused.
   */
  begin(): Promise<void> {
    if (this.disposed) return Promise.reject(new Error('Audio output was closed'));
    const session = audioSession();
    if (session) {
      try {
        session.type = OUTPUT_STRATEGY.audioSessionType;
      } catch {
        /* unsupported type on this WebKit build */
      }
    }
    const ctx = this.ctx;
    const resumed = attempt(() => ctx.resume(), START_TIMEOUT_MS);
    this.startCarrier();
    this.startBridge();

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const cleanUp = (): void => {
        settled = true;
        ctx.removeEventListener('statechange', check);
      };
      const check = (): void => {
        if (settled || !this.running) return;
        cleanUp();
        resolve();
      };
      ctx.addEventListener('statechange', check);
      // resume() may fulfil while the state is still 'interrupted': the state decides.
      void resumed.then(async (fulfilled) => {
        check();
        if (settled) return;
        if (fulfilled) {
          // Some builds report 'running' a moment after the promise.
          await delay(START_GRACE_MS);
          check();
          if (settled) return;
        }
        cleanUp();
        reject(new Error(`AudioContext did not start (state: ${String(ctx.state)})`));
      });
      check();
    });
  }

  /** Releases the audio hardware: carrier first, then the context (order matters on Chromium). */
  release(): void {
    this.stopCarrier();
    try {
      this.bridge?.pause();
    } catch {
      /* ignored */
    }
    this.suspendContext();
  }

  /** Stops only the helper elements, leaving the context's state to whoever changed it. */
  releaseElements(): void {
    this.stopCarrier();
    try {
      this.bridge?.pause();
    } catch {
      /* ignored */
    }
  }

  /**
   * Waits until the context is seen rendering: running, with its clock past `since` (a
   * value of currentTime read earlier). Resolves false if that has not happened within
   * `timeoutMs` of wall-clock time (timers are throttled on a hidden page, so the deadline
   * is not a tick count).
   */
  async clockPasses(since: number, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (this.disposed) return false;
      if (this.running && this.ctx.currentTime > since) return true;
      if (Date.now() >= deadline) return false;
      await delay(CLOCK_POLL_MS);
    }
  }

  private async clockAdvances(): Promise<boolean> {
    if (!this.running) return false;
    const before = this.ctx.currentTime;
    await delay(CLOCK_PROBE_MS);
    return this.running && this.ctx.currentTime > before;
  }

  /**
   * Brings a context back after the page returns: resume it if it is not running, and if
   * it claims to run but its clock is frozen (a known WebKit state), cycle it through
   * suspend → pause → resume. `wanted` is re-checked before every step that would start
   * audio, so a stop() in the meantime wins.
   *
   * `onBeforeRevive` runs once, synchronously, after the first probe has shown that
   * nothing is being rendered and before anything is done to make it render again: the
   * caller's only chance to decide at what level the sound will come back.
   */
  recover(wanted: () => boolean, onBeforeRevive?: () => void): Promise<RecoverResult> {
    if (this.recovery) return this.recovery;
    const run = async (): Promise<RecoverResult> => {
      if (await this.clockAdvances()) return 'ok';
      if (this.disposed || !wanted()) return 'aborted';
      onBeforeRevive?.();
      if (!this.running) {
        await attempt(() => this.ctx.resume(), STEP_TIMEOUT_MS);
        if (!this.running) return 'blocked';
        if (await this.clockAdvances()) return 'ok';
      }
      if (this.disposed || !wanted()) return 'aborted';
      await attempt(() => this.ctx.suspend(), STEP_TIMEOUT_MS);
      await delay(REVIVE_PAUSE_MS);
      if (this.disposed || !wanted()) return 'aborted';
      await attempt(() => this.ctx.resume(), STEP_TIMEOUT_MS);
      return (await this.clockAdvances()) ? 'ok' : 'frozen';
    };
    const job = run()
      .catch((): RecoverResult => 'blocked')
      .finally(() => {
        if (this.recovery === job) this.recovery = null;
      });
    this.recovery = job;
    return job;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.ctx.removeEventListener('statechange', this.handleState);
    this.stopCarrier();
    const carrier = this.carrier;
    if (carrier) {
      carrier.removeEventListener('pause', this.handleCarrierPause);
      carrier.removeEventListener('play', this.handleCarrierPlay);
      try {
        carrier.removeAttribute('src');
        carrier.load();
      } catch {
        /* ignored */
      }
    }
    if (this.carrierUrl) URL.revokeObjectURL(this.carrierUrl);
    this.carrier = null;
    this.carrierUrl = null;
    if (this.bridge) {
      try {
        this.bridge.pause();
        this.bridge.srcObject = null;
      } catch {
        /* ignored */
      }
      this.bridge = null;
    }
    try {
      this.input.disconnect();
    } catch {
      /* ignored */
    }
    void attempt(() => this.ctx.close(), STEP_TIMEOUT_MS);
  }
}

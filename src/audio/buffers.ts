/**
 * Cache of the generated audio material. Buffers are built lazily (generating them all up
 * front would block the first Play tap for a noticeable time on a phone) and shared between
 * voices: an AudioBuffer can feed any number of sources.
 */
import { renderHeartCycle } from './heartbeat';
import { fillBrown, fillDrops, fillPink, fillWhite } from './noise';

export type NoiseKind = 'white' | 'pink' | 'brown' | 'drops';

/*
 * Loop lengths in seconds. Long enough that the ear cannot latch onto the repetition, and
 * all different so that nothing ever lines up between channels.
 */
const SECONDS: Record<NoiseKind, number> = {
  white: 10.3,
  pink: 11.9,
  brown: 13.7,
  drops: 9.7,
};

/** RMS written into each buffer; the per-channel trims in the engine build on these. */
export const NOISE_RMS: Record<NoiseKind, number> = {
  white: 0.289,
  pink: 0.25,
  brown: 0.25,
  drops: 0.09,
};

type MonoKind = Exclude<NoiseKind, 'drops'>;

/** One channel of white, pink or brown noise (the two channels are generated independently). */
function fillChannel(kind: MonoKind, out: Float32Array, sampleRate: number): void {
  const rms = NOISE_RMS[kind];
  if (kind === 'white') fillWhite(out, rms);
  else if (kind === 'pink') fillPink(out, sampleRate, rms);
  else fillBrown(out, sampleRate, rms);
}

/** Samples generated before any AudioContext existed, for an assumed sample rate. */
interface EarlyNoise {
  rate: number;
  channels: [Float32Array, Float32Array];
  /** Channels filled so far; 2 = complete. */
  done: number;
}

export class BufferBank {
  private rate = 0;
  private readonly noise = new Map<NoiseKind, AudioBuffer>();
  private readonly early = new Map<NoiseKind, EarlyNoise>();
  private heart: AudioBuffer | null = null;
  private heartJob: Promise<AudioBuffer> | null = null;

  /** A rebuilt context may run at another sample rate: start over rather than resample. */
  private useRate(ctx: BaseAudioContext): void {
    if (ctx.sampleRate === this.rate) return;
    this.rate = ctx.sampleRate;
    this.noise.clear();
    this.heart = null;
    this.heartJob = null;
  }

  has(ctx: BaseAudioContext, kind: NoiseKind): boolean {
    this.useRate(ctx);
    return this.noise.has(kind);
  }

  /** True when get() for this kind at this sample rate would have nothing left to generate. */
  pregenerated(kind: NoiseKind, sampleRate: number): boolean {
    if (this.rate === sampleRate && this.noise.has(kind)) return true;
    const early = this.early.get(kind);
    return early !== undefined && early.rate === sampleRate && early.done >= 2;
  }

  /**
   * Does one slice of the number crunching for `kind` ahead of time, with no AudioContext:
   * at most one channel per call (tens of milliseconds on a phone), so it can be spread
   * over idle moments. get() later only has to copy the samples. Call until pregenerated().
   */
  pregenerate(kind: NoiseKind, sampleRate: number): void {
    if (this.pregenerated(kind, sampleRate)) return;
    let early = this.early.get(kind);
    if (!early || early.rate !== sampleRate) {
      const length = Math.round(SECONDS[kind] * sampleRate);
      early = { rate: sampleRate, channels: [new Float32Array(length), new Float32Array(length)], done: 0 };
      this.early.set(kind, early);
    }
    if (kind === 'drops') {
      fillDrops(early.channels[0], early.channels[1], sampleRate, NOISE_RMS.drops);
      early.done = 2;
    } else {
      fillChannel(kind, early.channels[early.done], sampleRate);
      early.done += 1;
    }
  }

  /**
   * Synchronous: generates the buffer on first use (tens of milliseconds), or just copies
   * it when pregenerate() already did the work for this sample rate.
   */
  get(ctx: BaseAudioContext, kind: NoiseKind): AudioBuffer {
    this.useRate(ctx);
    const cached = this.noise.get(kind);
    if (cached) return cached;

    const sampleRate = ctx.sampleRate;
    const length = Math.round(SECONDS[kind] * sampleRate);
    // Two independently generated channels: a wide, decorrelated stereo image.
    const buffer = ctx.createBuffer(2, length, sampleRate);
    const data = [buffer.getChannelData(0), buffer.getChannelData(1)] as const;

    // Used once and released either way: the samples must not stay in memory twice, and a
    // guess at another sample rate is worthless.
    const early = this.early.get(kind);
    this.early.delete(kind);
    const ready = early && early.rate === sampleRate && early.channels[0].length === length ? early.done : 0;

    if (kind === 'drops') {
      if (early && ready >= 2) {
        data[0].set(early.channels[0]);
        data[1].set(early.channels[1]);
      } else {
        fillDrops(data[0], data[1], sampleRate, NOISE_RMS.drops);
      }
    } else {
      for (let channel = 0; channel < 2; channel++) {
        if (early && channel < ready) data[channel].set(early.channels[channel]);
        else fillChannel(kind, data[channel], sampleRate);
      }
    }
    this.noise.set(kind, buffer);
    return buffer;
  }

  heartNow(ctx: BaseAudioContext): AudioBuffer | null {
    this.useRate(ctx);
    return this.heart;
  }

  /** Asynchronous (rendered with an OfflineAudioContext). Resolves with the cached buffer. */
  loadHeart(ctx: BaseAudioContext): Promise<AudioBuffer> {
    this.useRate(ctx);
    if (this.heart) return Promise.resolve(this.heart);
    if (this.heartJob) return this.heartJob;
    const job: Promise<AudioBuffer> = renderHeartCycle(ctx).then(
      (buffer) => {
        if (this.heartJob === job) {
          this.heart = buffer;
          this.heartJob = null;
        }
        return buffer;
      },
      (error: unknown) => {
        if (this.heartJob === job) this.heartJob = null;
        throw error;
      },
    );
    this.heartJob = job;
    return job;
  }
}

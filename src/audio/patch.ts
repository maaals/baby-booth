/**
 * A Voice is the sound generator of one channel. Patch is the small toolkit the voices are
 * built with: it remembers every node and source so that stop() can release all of them.
 */

export interface Voice {
  readonly output: AudioNode;
  /** Starts every source. Call once, after connecting `output`. */
  start(): void;
  /** Stops every source and disconnects every node. Idempotent, never throws. */
  stop(): void;
}

/** Butterworth response for low/high-pass biquads, whose Q is expressed in dB. */
export const FLAT_Q = -3;

/**
 * A fixed place on a shared buffer's timeline: place `index` of `of` equal divisions.
 *
 * The noise buffers are shared (the pink one feeds the pink channel, the rain body and
 * three layers of the waves). Two loops of one buffer are the same signal with a fixed
 * delay, and if that delay happens to be a few milliseconds their sum is a comb filter: a
 * hollow, phasey tint that lasts as long as both voices live. Random start positions make
 * that rare, not impossible. A slot makes it impossible: every loop of a buffer that has a
 * slot plays the same virtual timeline, shifted by its slot, whenever it was started.
 */
export interface LoopSlot {
  readonly index: number;
  readonly of: number;
}

const slot = (index: number, of: number): LoopSlot => ({ index, of });

/** Who plays what part of each shared buffer. One entry per loop that can sound together. */
export const LOOP_SLOTS = {
  white: { channel: slot(0, 3), rainHiss: slot(1, 3), wavesFoam: slot(2, 3) },
  pink: {
    channel: slot(0, 5),
    rainBody: slot(1, 5),
    wavesSwellA: slot(2, 5),
    wavesSwellB: slot(3, 5),
    wavesBed: slot(4, 5),
  },
  brown: { channel: slot(0, 2), wavesDeep: slot(1, 2) },
} as const;

/** Random origin of each buffer's timeline, drawn once: no two sessions sound the same. */
const timelineOrigins = new WeakMap<AudioBuffer, number>();

function timelineOrigin(buffer: AudioBuffer): number {
  let origin = timelineOrigins.get(buffer);
  if (origin === undefined) {
    origin = Math.random() * buffer.duration;
    timelineOrigins.set(buffer, origin);
  }
  return origin;
}

export class Patch implements Voice {
  readonly ctx: BaseAudioContext;
  readonly output: GainNode;
  private readonly nodes: AudioNode[] = [];
  private readonly sources: AudioScheduledSourceNode[] = [];
  private readonly starters: Array<(when: number) => void> = [];
  private started = false;
  private stopped = false;

  constructor(ctx: BaseAudioContext) {
    this.ctx = ctx;
    this.output = this.track(ctx.createGain());
  }

  track<T extends AudioNode>(node: T): T {
    this.nodes.push(node);
    return node;
  }

  gain(value: number): GainNode {
    const node = this.track(this.ctx.createGain());
    node.gain.value = value;
    return node;
  }

  filter(type: BiquadFilterType, frequency: number, q: number = FLAT_Q): BiquadFilterNode {
    const node = this.track(this.ctx.createBiquadFilter());
    node.type = type;
    node.frequency.value = frequency;
    node.Q.value = q;
    return node;
  }

  /**
   * Looping noise source.
   *
   * With a `place` (see LoopSlot) the start position is derived from the context time, so
   * the playhead is always `origin + place + t` (modulo the buffer length): any two places
   * of one buffer stay a fixed, large distance apart (seconds), no matter when each source
   * was started or restarted. Without one it starts at a random position, which is right
   * for loops played at another rate (their delay to anything else drifts by itself).
   */
  loop(buffer: AudioBuffer, playbackRate = 1, place?: LoopSlot): AudioBufferSourceNode {
    const source = this.track(this.ctx.createBufferSource());
    source.buffer = buffer;
    source.loop = true;
    if (playbackRate !== 1) source.playbackRate.value = playbackRate;
    this.sources.push(source);
    this.starters.push((when) => {
      const length = buffer.duration;
      let offset = Math.random() * length;
      if (place && playbackRate === 1 && place.of > 0) {
        const position = (timelineOrigin(buffer) + (place.index * length) / place.of + when) % length;
        offset = position < 0 ? position + length : position;
      }
      source.start(when, offset);
    });
    return source;
  }

  /** Low-frequency oscillator with output in −1..1. */
  lfo(hz: number, wave?: PeriodicWave): OscillatorNode {
    const osc = this.track(this.ctx.createOscillator());
    if (wave) osc.setPeriodicWave(wave);
    else osc.type = 'sine';
    osc.frequency.value = hz;
    this.sources.push(osc);
    this.starters.push((when) => osc.start(when));
    return osc;
  }

  /** Adds `source × depth` to a param, on top of the param's own value. */
  modulate(source: AudioNode, param: AudioParam, depth: number): void {
    const amount = this.gain(depth);
    source.connect(amount);
    amount.connect(param);
  }

  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    const when = this.ctx.currentTime;
    for (const begin of this.starters) {
      try {
        begin(when);
      } catch {
        /* a source that fails to start is simply silent */
      }
    }
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    for (const source of this.sources) {
      try {
        source.stop();
      } catch {
        /* never started, or already stopped */
      }
    }
    for (const node of this.nodes) {
      try {
        node.disconnect();
      } catch {
        /* already disconnected */
      }
    }
  }
}

/** White, pink and brown channels: one long decorrelated stereo loop. */
export function createNoiseVoice(ctx: BaseAudioContext, buffer: AudioBuffer, place: LoopSlot): Voice {
  const patch = new Patch(ctx);
  patch.loop(buffer, 1, place).connect(patch.output);
  return patch;
}

/**
 * The shape of one "lub-dub" heartbeat cycle, as data, plus the plain-maths renderer used
 * when OfflineAudioContext is unavailable. No Web Audio in this file.
 */

const TAU = Math.PI * 2;

export interface HeartPartial {
  /** Frequency as a multiple of the beat's fundamental. */
  ratio: number;
  gain: number;
  /** Decay time constant in seconds. */
  decay: number;
}

export interface HeartBeat {
  /** Onset inside the cycle, seconds. */
  at: number;
  /** Fundamental glides down from `from` to `to` Hz during `glide` seconds. */
  from: number;
  to: number;
  glide: number;
  /** Linear attack in seconds. Never below a few ms: shorter attacks sound like clicks. */
  attack: number;
  level: number;
  partials: readonly HeartPartial[];
}

/*
 * The fundamental (≈ 45-85 Hz) is what makes it feel like a womb on real speakers, but a
 * phone speaker reproduces almost nothing below ~250 Hz, and next to pink noise whatever
 * is left there is masked. The upper partials are what make the beat audible on a phone:
 * the top three sit at roughly 400-1050 Hz for the lub (500-1300 Hz for the dub) and put
 * about a tenth of the cycle's energy above 300 Hz.
 *
 * Rules that keep it a soft thud:
 *  - ratios stay inharmonic (harmonic ones turn the beat into a pitched note);
 *  - the high partials decay in ≤ 25 ms: they glide down with the fundamental, and a
 *    longer tail would let that glide be heard as a chirp;
 *  - nothing much above 1 kHz and no more energy up there, or it becomes a woodblock;
 *  - every partial shares the beat's attack (6-8 ms): a faster one is a click.
 */
const LUB_PARTIALS: readonly HeartPartial[] = [
  { ratio: 1, gain: 1, decay: 0.055 },
  { ratio: 2.02, gain: 0.65, decay: 0.042 },
  { ratio: 3.1, gain: 0.45, decay: 0.032 },
  { ratio: 4.6, gain: 0.4, decay: 0.024 },
  { ratio: 6.3, gain: 0.32, decay: 0.017 },
  { ratio: 8.7, gain: 0.35, decay: 0.022 },
  { ratio: 11.9, gain: 0.28, decay: 0.018 },
  { ratio: 15.4, gain: 0.14, decay: 0.014 },
];

const DUB_PARTIALS: readonly HeartPartial[] = LUB_PARTIALS.map((partial) => ({
  ...partial,
  decay: partial.decay * 0.75,
}));

/** Silence before the first sound: the loop can be cut or started here without a click. */
export const HEART_LEAD_IN = 0.03;

export const HEART_BEATS: readonly HeartBeat[] = [
  { at: HEART_LEAD_IN, from: 68, to: 44, glide: 0.11, attack: 0.008, level: 1, partials: LUB_PARTIALS },
  { at: HEART_LEAD_IN + 0.28, from: 84, to: 58, glide: 0.08, attack: 0.006, level: 0.72, partials: DUB_PARTIALS },
];

/** Same maths as the oscillator graph in heartbeat.ts, computed sample by sample. */
export function renderHeartDirect(out: Float32Array, sampleRate: number, activeEnd: number): void {
  const end = Math.min(out.length, Math.ceil(activeEnd * sampleRate));
  for (const beat of HEART_BEATS) {
    const start = Math.round(beat.at * sampleRate);
    const glideRatio = beat.to / beat.from;
    for (const partial of beat.partials) {
      const peak = beat.level * partial.gain;
      let phase = 0;
      for (let i = start; i < end; i++) {
        const t = (i - start) / sampleRate;
        const fundamental = t < beat.glide ? beat.from * Math.pow(glideRatio, t / beat.glide) : beat.to;
        const envelope = t < beat.attack ? t / beat.attack : Math.exp(-(t - beat.attack) / partial.decay);
        out[i] += Math.sin(phase) * envelope * peak;
        phase += (TAU * fundamental * partial.ratio) / sampleRate;
      }
    }
  }
}

/**
 * Forces exact silence from `activeEnd` on (the loop point moves with the tempo and must
 * always fall in silence) and normalises the peak.
 */
export function finishHeartCycle(
  data: Float32Array,
  sampleRate: number,
  activeEnd: number,
  targetPeak: number,
): void {
  const fadeEnd = Math.min(data.length, Math.round(activeEnd * sampleRate));
  const fadeStart = Math.max(0, fadeEnd - Math.round(0.06 * sampleRate));
  const leadIn = Math.min(data.length, Math.floor(HEART_LEAD_IN * sampleRate) - 1);
  for (let i = 0; i < leadIn; i++) data[i] = 0;
  for (let i = fadeStart; i < fadeEnd; i++) {
    const u = (i - fadeStart) / (fadeEnd - fadeStart);
    data[i] *= 0.5 + 0.5 * Math.cos(Math.PI * u);
  }
  for (let i = fadeEnd; i < data.length; i++) data[i] = 0;

  let peak = 0;
  for (let i = 0; i < data.length; i++) {
    if (!Number.isFinite(data[i])) data[i] = 0;
    const v = Math.abs(data[i]);
    if (v > peak) peak = v;
  }
  if (!(peak > 0)) return;
  const scale = targetPeak / peak;
  for (let i = 0; i < data.length; i++) data[i] *= scale;
}

/** True when the cycle contains an audible beat (guards against a silent offline render). */
export function heartCycleLooksValid(data: Float32Array): boolean {
  let peak = 0;
  for (let i = 0; i < data.length; i++) {
    const v = Math.abs(data[i]);
    if (!Number.isFinite(v)) return false;
    if (v > peak) peak = v;
  }
  return peak > 1e-4;
}

/**
 * Noise generators. Pure number crunching (no Web Audio), writing into caller-owned arrays
 * that are later played as loops. Every generator leaves the array loopable: the last
 * sample flows into the first one as if the stream had never stopped.
 */

const TAU = Math.PI * 2;
const HALF_PI = Math.PI / 2;

function white(): number {
  return Math.random() * 2 - 1;
}

/** Removes any DC offset and scales to the requested RMS. */
function normalise(channels: Float32Array[], targetRms: number): void {
  let sumSquares = 0;
  let count = 0;
  for (const data of channels) {
    let mean = 0;
    for (let i = 0; i < data.length; i++) mean += data[i];
    mean /= data.length || 1;
    for (let i = 0; i < data.length; i++) {
      const v = data[i] - mean;
      data[i] = v;
      sumSquares += v * v;
    }
    count += data.length;
  }
  const rms = Math.sqrt(sumSquares / (count || 1));
  if (!(rms > 0)) return;
  const scale = targetRms / rms;
  for (const data of channels) {
    for (let i = 0; i < data.length; i++) data[i] *= scale;
  }
}

/**
 * Turns a continuous stream (n + overhang samples of a filter with memory) into a loop of
 * n samples. A raw wrap-around would click, because the filter state at the end has
 * nothing to do with the state at the start. So the stream runs past the end and that
 * overhang is folded into the head with an equal-power crossfade: out[0] continues
 * out[n-1] exactly, and the fade ends on the original head. Both halves are uncorrelated,
 * so the level stays constant through it.
 */
function foldSeam(stream: Float32Array, out: Float32Array): void {
  const n = out.length;
  const overhang = stream.length - n;
  out.set(stream.subarray(0, n));
  for (let i = 0; i < overhang; i++) {
    const theta = ((i + 0.5) / overhang) * HALF_PI;
    out[i] = stream[i] * Math.sin(theta) + stream[n + i] * Math.cos(theta);
  }
}

function overhangFor(out: Float32Array, sampleRate: number, seconds: number): number {
  return Math.min(out.length >> 1, Math.round(sampleRate * seconds));
}

/** White noise: independent samples, so the loop seam needs no treatment. */
export function fillWhite(out: Float32Array, targetRms: number): void {
  // Uniform distribution: bounded peaks (crest factor √3) unlike Gaussian noise.
  const amplitude = targetRms * Math.sqrt(3);
  for (let i = 0; i < out.length; i++) out[i] = white() * amplitude;
}

/** Pink noise (−3 dB/octave), Paul Kellet's filter bank, plus a 20 Hz DC blocker. */
export function fillPink(out: Float32Array, sampleRate: number, targetRms: number): void {
  const stream = new Float32Array(out.length + overhangFor(out, sampleRate, 0.3));
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;
  // Infrasound only eats headroom: one-pole high-pass at 20 Hz.
  const r = Math.exp((-TAU * 20) / sampleRate);
  let x1 = 0;
  let y1 = 0;
  // Negative indices are the warm-up: the filters reach their steady state before use.
  // One tight loop on purpose: this runs inside the first Play tap on a phone.
  for (let i = -Math.round(sampleRate); i < stream.length; i++) {
    const w = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.016898;
    const pink = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
    const y = pink - x1 + r * y1;
    x1 = pink;
    y1 = y;
    if (i >= 0) stream[i] = y;
  }
  foldSeam(stream, out);
  normalise([out], targetRms);
}

/**
 * Brown noise (−6 dB/octave): leaky integrator (a pure integrator drifts without bound)
 * followed by a DC blocker, so there is no offset and no sub-bass that only wastes headroom.
 */
export function fillBrown(out: Float32Array, sampleRate: number, targetRms: number): void {
  // Long crossfade: the content is slow, a short one would be heard as a bump.
  const stream = new Float32Array(out.length + overhangFor(out, sampleRate, 0.6));
  const leak = Math.exp((-TAU * 50) / sampleRate);
  const r = Math.exp((-TAU * 25) / sampleRate);
  let acc = 0;
  let x1 = 0;
  let y1 = 0;
  for (let i = -Math.round(sampleRate * 2); i < stream.length; i++) {
    acc = acc * leak + (Math.random() * 2 - 1);
    const y = acc - x1 + r * y1;
    x1 = acc;
    y1 = y;
    if (i >= 0) stream[i] = y;
  }
  foldSeam(stream, out);
  normalise([out], targetRms);
}

/**
 * Rain droplets: thousands of tiny damped sine "ticks" scattered at random over a stereo
 * loop. Events are written modulo the loop length, so a drop that starts near the end
 * finishes at the beginning and the seam is inaudible. No timers involved at playback.
 */
export function fillDrops(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  targetRms: number,
): void {
  const n = left.length;
  const seconds = n / sampleRate;

  const addDrop = (frequency: number, attack: number, decay: number, amplitude: number): void => {
    const length = Math.min(n, Math.ceil(decay * 7 * sampleRate));
    const w = (TAU * frequency) / sampleRate;
    const k = 2 * Math.cos(w);
    // Sine by recurrence, starting exactly at zero.
    let previous = -Math.sin(w);
    let current = 0;
    // Difference of two exponentials: soft attack, natural decay, starts at zero.
    const decayStep = Math.exp(-1 / (decay * sampleRate));
    const attackStep = Math.exp(-1 / (attack * sampleRate));
    let slow = 1;
    let fast = 1;
    const pan = Math.random() * HALF_PI;
    const gainLeft = amplitude * Math.cos(pan);
    const gainRight = amplitude * Math.sin(pan);
    let index = Math.floor(Math.random() * n);
    for (let i = 0; i < length; i++) {
      const v = (slow - fast) * current;
      left[index] += v * gainLeft;
      right[index] += v * gainRight;
      slow *= decayStep;
      fast *= attackStep;
      const following = k * current - previous;
      previous = current;
      current = following;
      if (++index === n) index = 0;
    }
  };

  // Fine patter: dense, bright, mostly very quiet (cubed amplitude distribution).
  const patter = Math.round(seconds * 240);
  for (let i = 0; i < patter; i++) {
    const loudness = Math.random();
    addDrop(2500 + Math.random() * 6500, 0.0002, 0.0012 + Math.random() * 0.0023, 0.7 * loudness * loudness * loudness);
  }
  // Heavier drops: fewer, lower, a little longer. Dense enough not to form a rhythm.
  const heavy = Math.round(seconds * 14);
  for (let i = 0; i < heavy; i++) {
    addDrop(900 + Math.random() * 1700, 0.0006, 0.006 + Math.random() * 0.01, 0.3 + Math.random() * 0.35);
  }
  normalise([left, right], targetRms);
}

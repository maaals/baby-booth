/**
 * Waves channel: a calm sea.
 *
 * Two independent swells with different periods (they drift against each other, so the
 * sea never sounds mechanical). Each swell is pink noise through a low-pass whose cut-off
 * and level follow the same slow LFO: a wave arriving is louder and brighter. The LFO is
 * asymmetric (rises in about a third of the period, falls in the rest): waves break faster
 * than they recede. A band of hiss, delayed and present only around the crest, is the foam
 * running up the sand. Under it all, a constant low bed keeps the troughs from going silent.
 */
import { LOOP_SLOTS, Patch } from './patch';
import type { LoopSlot, Voice } from './patch';

/** Harmonic weights of the swell shape: a soft, band-limited "ramp down". */
const SWELL_HARMONICS = [1, 0.5, 0.25] as const;

function swellWave(ctx: BaseAudioContext, phase: number): PeriodicWave {
  const real = new Float32Array(SWELL_HARMONICS.length + 1);
  const imag = new Float32Array(SWELL_HARMONICS.length + 1);
  SWELL_HARMONICS.forEach((weight, index) => {
    const k = index + 1;
    // sin(kφ + kθ): the phase offset keeps the two swells from cresting together at start.
    real[k] = weight * Math.sin(k * phase);
    imag[k] = weight * Math.cos(k * phase);
  });
  // Default normalisation on purpose: the browser scales the wave to a peak of exactly 1,
  // which the modulation depths below rely on to keep every gain positive.
  return ctx.createPeriodicWave(real, imag);
}

/** Maps the swell LFO to "how much foam": nothing in the trough, rising towards the crest. */
function crestCurve(): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(257);
  for (let i = 0; i < curve.length; i++) {
    const x = (i / (curve.length - 1)) * 2 - 1;
    curve[i] = x > 0 ? x * x : 0;
  }
  return curve;
}

export function createWavesVoice(
  ctx: BaseAudioContext,
  pink: AudioBuffer,
  brown: AudioBuffer,
  white: AudioBuffer,
): Voice {
  const patch = new Patch(ctx);

  const foamLow = patch.filter('highpass', 2600);
  const foamHigh = patch.filter('lowpass', 7500);
  patch.loop(white, 1, LOOP_SLOTS.white.wavesFoam).connect(foamLow);
  foamLow.connect(foamHigh);

  const addSwell = (
    periodSeconds: number,
    phase: number,
    level: number,
    foamDelay: number,
    place: LoopSlot,
  ): void => {
    const lfo = patch.lfo(1 / periodSeconds, swellWave(ctx, phase));

    const tone = patch.filter('lowpass', 720);
    // Two gains in series driven by the same LFO: the level follows the square of the
    // swell, which gives long quiet troughs and a rounded crest.
    const first = patch.gain(0.56);
    const second = patch.gain(0.56);
    const out = patch.gain(level);
    patch.loop(pink, 1, place).connect(tone);
    tone.connect(first);
    first.connect(second);
    second.connect(out);
    out.connect(patch.output);
    patch.modulate(lfo, tone.detune, 1600);
    patch.modulate(lfo, first.gain, 0.34);
    patch.modulate(lfo, second.gain, 0.34);

    const lag = patch.track(ctx.createDelay(2));
    lag.delayTime.value = foamDelay;
    const crest = patch.track(ctx.createWaveShaper());
    crest.curve = crestCurve();
    const foam = patch.gain(0);
    lfo.connect(lag);
    lag.connect(crest);
    patch.modulate(crest, foam.gain, 0.28 * level);
    foamHigh.connect(foam);
    foam.connect(patch.output);
  };

  addSwell(9.3, 0, 0.8, 0.8, LOOP_SLOTS.pink.wavesSwellA);
  addSwell(12.1, 2.2, 0.7, 1.1, LOOP_SLOTS.pink.wavesSwellB);

  const tide = patch.lfo(0.031);
  const bedTone = patch.filter('lowpass', 600);
  const bed = patch.gain(0.3);
  patch.loop(pink, 1, LOOP_SLOTS.pink.wavesBed).connect(bedTone);
  bedTone.connect(bed);
  bed.connect(patch.output);
  patch.modulate(tide, bed.gain, 0.06);

  const deepTone = patch.filter('lowpass', 300);
  const deep = patch.gain(0.35);
  patch.loop(brown, 1, LOOP_SLOTS.brown.wavesDeep).connect(deepTone);
  deepTone.connect(deep);
  deep.connect(patch.output);
  patch.modulate(tide, deep.gain, -0.07);

  return patch;
}

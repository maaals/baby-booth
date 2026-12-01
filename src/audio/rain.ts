/**
 * Rain channel: three layers of filtered noise plus the pre-rendered droplets.
 *
 *  - hiss:  white noise band-limited to roughly 1-8 kHz, the "sheet" of rain;
 *  - body:  pink noise around 200-1000 Hz, the rumble of rain on a roof (without it the
 *           result is plain hiss);
 *  - drops: the droplet loop played twice at different speeds and positions, so the
 *           combined pattern takes minutes to repeat.
 *
 * Five slow sine LFOs with incommensurate rates move levels and cut-offs a little, so the
 * rain breathes and never repeats audibly. Everything runs on the audio thread.
 */
import { LOOP_SLOTS, Patch } from './patch';
import type { Voice } from './patch';

const DRIFT_HZ = [0.083, 0.137, 0.061, 0.047, 0.029] as const;

export function createRainVoice(
  ctx: BaseAudioContext,
  white: AudioBuffer,
  pink: AudioBuffer,
  drops: AudioBuffer,
): Voice {
  const patch = new Patch(ctx);
  const drift = DRIFT_HZ.map((hz) => patch.lfo(hz));

  const hissLow = patch.filter('highpass', 950);
  const hissHigh = patch.filter('lowpass', 8200);
  const hiss = patch.gain(0.55);
  patch.loop(white, 1, LOOP_SLOTS.white.rainHiss).connect(hissLow);
  hissLow.connect(hissHigh);
  hissHigh.connect(hiss);
  hiss.connect(patch.output);
  // Cut-off moves in cents (musical scaling), level by a few percent.
  patch.modulate(drift[0], hissHigh.detune, 420);
  patch.modulate(drift[1], hissHigh.detune, 260);
  patch.modulate(drift[2], hiss.gain, 0.07);
  patch.modulate(drift[1], hiss.gain, 0.04);

  const bodyHigh = patch.filter('lowpass', 1000);
  const bodyLow = patch.filter('highpass', 170);
  const body = patch.gain(0.5);
  patch.loop(pink, 1, LOOP_SLOTS.pink.rainBody).connect(bodyHigh);
  bodyHigh.connect(bodyLow);
  bodyLow.connect(body);
  body.connect(patch.output);
  patch.modulate(drift[3], body.gain, 0.08);
  patch.modulate(drift[4], bodyHigh.detune, 300);

  const dropsTone = patch.filter('lowpass', 7000);
  const dropsLevel = patch.gain(0.8);
  const near = patch.gain(0.7);
  const far = patch.gain(0.7);
  // The two droplet loops run at different speeds: their offset drifts, no slot needed.
  patch.loop(drops).connect(near);
  patch.loop(drops, 0.83).connect(far);
  near.connect(dropsTone);
  far.connect(dropsTone);
  dropsTone.connect(dropsLevel);
  dropsLevel.connect(patch.output);
  patch.modulate(drift[0], dropsLevel.gain, 0.12);
  patch.modulate(drift[4], dropsLevel.gain, 0.1);

  return patch;
}

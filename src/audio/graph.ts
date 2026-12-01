/**
 * The fixed part of the signal path (voices are plugged into the strips on demand):
 *
 *   voice → strip gain (fader taper × mute) → strip meter ─┐
 *                                                          ├→ bus → master → sleep fade
 *   … six strips …                                        ─┘     → transport (play/stop)
 *                                                                → soft clip → master meter → sink
 */
import { CHANNEL_IDS } from '../types';
import type { ChannelId } from '../types';
import { Meter } from './meters';
import { Envelope } from './params';
import type { Voice } from './patch';

export interface Strip {
  readonly id: ChannelId;
  readonly gain: GainNode;
  readonly meter: Meter;
  /** Running sound generator, or null while the channel is silent (saves battery). */
  voice: Voice | null;
  /** Pending "stop the voice, it has been silent for a while" timer. */
  parkTimer: number | null;
  /** True while the voice's material is still being rendered asynchronously. */
  pending: boolean;
  /** Last gain sent to the param; −1 = nothing sent yet. */
  target: number;
}

export interface Graph {
  readonly ctx: AudioContext;
  readonly strips: Record<ChannelId, Strip>;
  readonly master: GainNode;
  /** Sleep-timer fade: 1 normally, falling to 0 towards the deadline. */
  readonly sleep: Envelope;
  /** Play/stop ramps: 0 when stopped, 1 when playing. */
  readonly transport: Envelope;
  readonly masterMeter: Meter;
}

/** The soft clipper's curve covers inputs up to ±CLIP_RANGE; the bus scales down to fit. */
const CLIP_RANGE = 2;
/** Below this level the output is untouched (bit-transparent). */
const CLIP_KNEE = 0.7;

/**
 * Safety net for "all faders up": linear up to the knee, then a tanh shoulder that never
 * exceeds ±1. A waveshaper rather than a DynamicsCompressorNode on purpose: no look-ahead
 * latency, no pumping of the quiet channels by the bass, and no hidden make-up gain (which
 * browsers apply to the compressor and would change the overall level).
 */
function softClipCurve(): Float32Array<ArrayBuffer> {
  const points = 8193;
  const curve = new Float32Array(points);
  const shoulder = 1 - CLIP_KNEE;
  for (let i = 0; i < points; i++) {
    const x = ((i / (points - 1)) * 2 - 1) * CLIP_RANGE;
    const magnitude = Math.abs(x);
    const y = magnitude <= CLIP_KNEE ? magnitude : CLIP_KNEE + shoulder * Math.tanh((magnitude - CLIP_KNEE) / shoulder);
    curve[i] = x < 0 ? -y : y;
  }
  return curve;
}

export function buildGraph(ctx: AudioContext, sink: AudioNode): Graph {
  const bus = ctx.createGain();
  bus.gain.value = 1 / CLIP_RANGE;
  const master = ctx.createGain();
  const sleep = ctx.createGain();
  const transport = ctx.createGain();
  const clip = ctx.createWaveShaper();
  clip.curve = softClipCurve();
  const masterMeter = new Meter(ctx);

  bus.connect(master);
  master.connect(sleep);
  sleep.connect(transport);
  transport.connect(clip);
  clip.connect(masterMeter.node);
  masterMeter.node.connect(sink);

  const strips = {} as Record<ChannelId, Strip>;
  for (const id of CHANNEL_IDS) {
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const meter = new Meter(ctx);
    gain.connect(meter.node);
    meter.node.connect(bus);
    strips[id] = { id, gain, meter, voice: null, parkTimer: null, pending: false, target: -1 };
  }

  return {
    ctx,
    strips,
    master,
    sleep: new Envelope(sleep.gain, 1),
    // Silent until play() ramps it up.
    transport: new Envelope(transport.gain, 0),
    masterMeter,
  };
}

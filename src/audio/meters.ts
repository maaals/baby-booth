/**
 * Level meter: an AnalyserNode tap read on demand (once per animation frame), RMS → dB →
 * 0..1, with VU-like ballistics computed from real elapsed time so the needle behaves the
 * same at 60 and at 120 fps.
 */

const FFT_SIZE = 512;
/** Bottom and top of the scale in dBFS (RMS). Noise at a full fader sits around 70-90 %. */
const FLOOR_DB = -54;
const CEIL_DB = -6;
const ATTACK_SECONDS = 0.03;
const RELEASE_SECONDS = 0.3;
/** Several meters are read in the same frame; a second read of the same one is free. */
const MIN_INTERVAL_SECONDS = 0.004;

export class Meter {
  /** Wire this node in series: it passes audio through untouched. */
  readonly node: AnalyserNode;
  private readonly floats: Float32Array<ArrayBuffer> | null;
  private readonly bytes: Uint8Array<ArrayBuffer> | null;
  private level = 0;
  private lastMs = 0;

  constructor(ctx: BaseAudioContext) {
    const node = ctx.createAnalyser();
    node.fftSize = FFT_SIZE;
    node.smoothingTimeConstant = 0;
    this.node = node;
    // Old Safari only has the 8-bit variant.
    const hasFloat = typeof node.getFloatTimeDomainData === 'function';
    this.floats = hasFloat ? new Float32Array(FFT_SIZE) : null;
    this.bytes = hasFloat ? null : new Uint8Array(FFT_SIZE);
  }

  private measure(): number {
    let sumSquares = 0;
    if (this.floats) {
      const data = this.floats;
      this.node.getFloatTimeDomainData(data);
      for (let i = 0; i < data.length; i++) sumSquares += data[i] * data[i];
    } else if (this.bytes) {
      const data = this.bytes;
      this.node.getByteTimeDomainData(data);
      for (let i = 0; i < data.length; i++) {
        const v = (data[i] - 128) / 128;
        sumSquares += v * v;
      }
    }
    const meanSquare = sumSquares / FFT_SIZE;
    if (!(meanSquare > 1e-10)) return 0;
    const db = 10 * Math.log10(meanSquare);
    const unit = (db - FLOOR_DB) / (CEIL_DB - FLOOR_DB);
    return unit <= 0 ? 0 : unit >= 1 ? 1 : unit;
  }

  /**
   * `active` false (stopped, or the context is not rendering): the analyser is not read
   * and the level falls to zero with the normal release, instead of freezing or snapping.
   */
  read(active: boolean, nowMs: number): number {
    const dt = (nowMs - this.lastMs) / 1000;
    if (dt >= 0 && dt < MIN_INTERVAL_SECONDS) return this.level;
    this.lastMs = nowMs;
    if (!active && this.level === 0) return 0;

    let target = 0;
    if (active) {
      try {
        target = this.measure();
      } catch {
        target = 0;
      }
    }
    const tau = target > this.level ? ATTACK_SECONDS : RELEASE_SECONDS;
    // After a long gap (tab was hidden) there is no history worth smoothing.
    const k = dt > 0 && dt < 1 ? 1 - Math.exp(-dt / tau) : 1;
    const next = this.level + (target - this.level) * k;
    this.level = Number.isFinite(next) && next > 0.002 ? next : 0;
    return this.level;
  }
}

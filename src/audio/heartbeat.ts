/**
 * Heartbeat channel.
 *
 * Beats are never scheduled with timers (they are throttled or frozen as soon as the page
 * is hidden or the phone locked). One lub-dub cycle is rendered once, with oscillators and
 * gain envelopes, into a buffer as long as the slowest period; it then plays as a loop
 * whose end point sets the tempo. Everything after that happens on the audio thread.
 */
import { HEART_BPM_DEFAULT, HEART_BPM_MAX, HEART_BPM_MIN } from '../config';
import {
  HEART_BEATS,
  finishHeartCycle,
  heartCycleLooksValid,
  renderHeartDirect,
} from './heartCycle';
import type { Voice } from './patch';

/** Slightly longer than the slowest period so the loop end is always inside the buffer. */
const CYCLE_SECONDS = 60 / HEART_BPM_MIN + 0.02;
/** Everything after this point is exact silence: the loop end of the fastest tempo is later. */
const ACTIVE_END = 60 / HEART_BPM_MAX - 0.04;
const TARGET_PEAK = 0.9;
const OFFLINE_TIMEOUT_MS = 1500;

/** Scheduling margin for sample-accurate starts and hand-overs. */
const SCHEDULE_LEAD = 0.12;
/**
 * A source that started less than this long ago is still far from its loop end at any
 * tempo, so its loop end can be moved freely.
 */
const ADJUST_WINDOW = 0.25;

type OfflineCtor = typeof OfflineAudioContext;

function offlineCtor(): OfflineCtor | null {
  if (typeof window === 'undefined') return null;
  const legacy = (window as unknown as { webkitOfflineAudioContext?: OfflineCtor }).webkitOfflineAudioContext;
  return window.OfflineAudioContext ?? legacy ?? null;
}

function renderOffline(sampleRate: number, length: number): Promise<AudioBuffer> {
  const Ctor = offlineCtor();
  if (!Ctor) return Promise.reject(new Error('OfflineAudioContext unavailable'));
  const offline = new Ctor(1, length, sampleRate);
  for (const beat of HEART_BEATS) {
    for (const partial of beat.partials) {
      const osc = offline.createOscillator();
      const envelope = offline.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(beat.from * partial.ratio, 0);
      osc.frequency.setValueAtTime(beat.from * partial.ratio, beat.at);
      osc.frequency.exponentialRampToValueAtTime(beat.to * partial.ratio, beat.at + beat.glide);
      envelope.gain.value = 0;
      envelope.gain.setValueAtTime(0, 0);
      envelope.gain.setValueAtTime(0, beat.at);
      envelope.gain.linearRampToValueAtTime(beat.level * partial.gain, beat.at + beat.attack);
      envelope.gain.setTargetAtTime(0, beat.at + beat.attack, partial.decay);
      osc.connect(envelope);
      envelope.connect(offline.destination);
      osc.start(beat.at);
      osc.stop(ACTIVE_END);
    }
  }
  return new Promise<AudioBuffer>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('offline render timed out')), OFFLINE_TIMEOUT_MS);
    const done = (buffer: AudioBuffer): void => {
      clearTimeout(timer);
      resolve(buffer);
    };
    // Legacy WebKit: startRendering() returns nothing and reports through oncomplete.
    offline.oncomplete = (event) => done(event.renderedBuffer);
    try {
      const pending = offline.startRendering() as Promise<AudioBuffer> | undefined;
      if (pending && typeof pending.then === 'function') pending.then(done, reject);
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

/** Renders one heartbeat cycle. Never rejects for lack of OfflineAudioContext. */
export async function renderHeartCycle(ctx: BaseAudioContext): Promise<AudioBuffer> {
  const sampleRate = ctx.sampleRate;
  const length = Math.ceil(CYCLE_SECONDS * sampleRate);
  let buffer: AudioBuffer | null = null;
  try {
    const rendered = await renderOffline(sampleRate, length);
    if (rendered.length >= length - 1 && heartCycleLooksValid(rendered.getChannelData(0))) {
      buffer = rendered;
    }
  } catch {
    buffer = null;
  }
  if (!buffer) {
    buffer = ctx.createBuffer(1, length, sampleRate);
    renderHeartDirect(buffer.getChannelData(0), sampleRate, ACTIVE_END);
  }
  finishHeartCycle(buffer.getChannelData(0), sampleRate, ACTIVE_END, TARGET_PEAK);
  return buffer;
}

export interface HeartVoice extends Voice {
  setBpm(bpm: number): void;
}

interface Run {
  source: AudioBufferSourceNode;
  /** Context time at which the loop started (playhead 0). */
  startedAt: number;
  /** Loop length in seconds, a whole number of frames. */
  period: number;
}

export function createHeartVoice(ctx: BaseAudioContext, buffer: AudioBuffer, bpm: number): HeartVoice {
  const output = ctx.createGain();
  const sampleRate = ctx.sampleRate;
  const all = new Set<AudioBufferSourceNode>();
  let current: Run | null = null;
  let upcoming: Run | null = null;
  let stopped = false;

  const periodFor = (value: number): number => {
    const safe = Number.isFinite(value) ? value : HEART_BPM_DEFAULT;
    const clamped = Math.min(HEART_BPM_MAX, Math.max(HEART_BPM_MIN, safe));
    // Whole frames: the loop boundaries stay exactly predictable for hours.
    return Math.min(buffer.duration, Math.round((60 / clamped) * sampleRate) / sampleRate);
  };
  let wanted = periodFor(bpm);

  const spawn = (when: number, period: number): Run => {
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.loopStart = 0;
    source.loopEnd = period;
    source.connect(output);
    all.add(source);
    source.onended = () => {
      all.delete(source);
      try {
        source.disconnect();
      } catch {
        /* already disconnected */
      }
    };
    source.start(when);
    return { source, startedAt: when, period };
  };

  const retune = (run: Run, period: number): void => {
    run.source.loopEnd = period;
    run.period = period;
  };

  /*
   * Moving the loop end of a playing source is only safe while its playhead is before the
   * new end; otherwise the playhead wraps at once and can land in the middle of a beat,
   * which clicks. The playhead cannot be read back, so instead of moving the loop end of a
   * running loop, a new tempo is handed over at the next cycle boundary: the running
   * source is told to stop there and a new one, with the new loop length, to start there.
   * Both are scheduled on the audio clock and both happen in the silence around the
   * boundary, so the change is click-free, keeps the rhythm and needs no timer.
   */
  const applyTempo = (): void => {
    if (!current || stopped) return;
    const now = ctx.currentTime;
    if (upcoming && now >= upcoming.startedAt + ADJUST_WINDOW) {
      current = upcoming;
      upcoming = null;
    }
    if (upcoming) {
      retune(upcoming, wanted);
      return;
    }
    if (wanted === current.period) return;
    if (now < current.startedAt + ADJUST_WINDOW) {
      retune(current, wanted);
      return;
    }
    const cycles = Math.ceil((now + SCHEDULE_LEAD - current.startedAt) / current.period);
    const boundary = current.startedAt + cycles * current.period;
    const next = spawn(boundary, wanted);
    try {
      current.source.stop(boundary);
    } catch {
      /* old WebKit refuses a second stop(); the source was stopping anyway */
    }
    upcoming = next;
  };

  return {
    output,
    start(): void {
      if (current || stopped) return;
      try {
        current = spawn(ctx.currentTime + SCHEDULE_LEAD, wanted);
      } catch {
        current = null;
      }
    },
    setBpm(value: number): void {
      wanted = periodFor(value);
      try {
        applyTempo();
      } catch {
        /* keeps the previous tempo */
      }
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      for (const source of all) {
        source.onended = null;
        try {
          source.stop();
        } catch {
          /* not started or already stopped */
        }
        try {
          source.disconnect();
        } catch {
          /* already disconnected */
        }
      }
      all.clear();
      current = null;
      upcoming = null;
      try {
        output.disconnect();
      } catch {
        /* already disconnected */
      }
    },
  };
}

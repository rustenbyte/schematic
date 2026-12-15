import { Injectable, inject, signal } from '@angular/core';
import { Api } from './api';

/** The sample rate Whisper listens at: recordings are sent to the hub at this rate, mono, 16-bit. */
export const SPEECH_RATE = 16_000;
/** The longest recording, in seconds: the hub takes about five minutes. */
export const SPEECH_LIMIT_SECONDS = 300;
/** Below this loudness (RMS of the samples) a recording holds no speech worth sending. */
const SILENCE_RMS = 0.002;
/** A recording shorter than this, in seconds, was a slip of the key. */
const SHORTEST = 0.3;

export type SpeechState = 'idle' | 'recording' | 'transcribing';

/** A 16-bit mono PCM WAV file of `samples` (−1…1) at `rate`: what the hub hands to Whisper. */
export function wavBytes(samples: Float32Array, rate = SPEECH_RATE): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const ascii = (at: number, text: string) => [...text].forEach((char, index) => view.setUint8(at + index, char.charCodeAt(0)));
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, index) => {
    const clipped = Math.max(-1, Math.min(1, sample));
    view.setInt16(44 + index * 2, clipped < 0 ? clipped * 0x8000 : clipped * 0x7fff, true);
  });
  return bytes;
}

/** How loud `samples` are: the root of their mean square. */
export function loudness(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / samples.length);
}

/** Whether a recording is worth sending: long enough, and louder than a quiet room. */
export function heard(samples: Float32Array, rate = SPEECH_RATE): boolean {
  return samples.length >= SHORTEST * rate && loudness(samples) >= SILENCE_RMS;
}

/**
 * A recording as Whisper takes it: decoded (Safari records AAC in MP4, Chrome Opus in WebM) and rendered again at
 * 16 kHz in one channel, which resamples it and mixes its channels down.
 */
async function samplesOf(recording: Blob): Promise<Float32Array> {
  const decoded = await new OfflineAudioContext(1, 1, SPEECH_RATE).decodeAudioData(await recording.arrayBuffer());
  const length = Math.max(1, Math.ceil(decoded.duration * SPEECH_RATE));
  const context = new OfflineAudioContext(1, length, SPEECH_RATE);
  const source = context.createBufferSource();
  source.buffer = decoded;
  source.connect(context.destination);
  source.start();
  return (await context.startRendering()).getChannelData(0);
}

/** What the browser says when the microphone could not be had, as the person can act on it. */
function micProblem(error: unknown): string {
  const name = (error as { name?: string } | null)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'The microphone was refused: allow it for this site in the browser’s settings.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'There is no microphone to listen with.';
  if (name === 'NotReadableError') return 'The microphone is busy in another app.';
  return `The microphone could not be opened: ${(error as Error)?.message ?? error}`;
}

type Recording = {
  stream: MediaStream;
  recorder: MediaRecorder;
  chunks: Blob[];
  audio: AudioContext;
  timer: ReturnType<typeof setInterval>;
  began: number;
  stopped: Promise<void>;
};

/**
 * Dictation: this device's microphone, recorded while the person speaks, and turned into text by Whisper on the Mac
 * (the hub's `/api/speech`). The recording passes through memory only, and the microphone is let go as soon as it
 * ends. One recording at a time, for the whole app.
 */
@Injectable({ providedIn: 'root' })
export class Speech {
  private readonly api = inject(Api);
  /** Whether the hub has speech (whisper.cpp and its models), as `/api/me` says. */
  readonly offered = signal(false);
  /** Whether this browser can record: a secure page with a microphone and a recorder. */
  readonly supported =
    typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function' && typeof MediaRecorder !== 'undefined';
  readonly state = signal<SpeechState>('idle');
  /** How loud the microphone is now, 0…1, for the meter. */
  readonly level = signal(0);
  /** Seconds recorded so far. */
  readonly elapsed = signal(0);
  /** Whether the microphone is open and recording: until then (the browser asking for it), words would be lost. */
  readonly live = signal(false);
  private recording: Recording | undefined;
  /** Called when a recording reaches its limit: the owner stops it. */
  private onLimit: (() => void) | undefined;

  /**
   * Starts listening. Call it from a click or a key, so that the browser lets the microphone and the audio open.
   * Rejects with a message the person can act on when the microphone cannot be had.
   */
  async start(onLimit?: () => void): Promise<void> {
    if (this.state() !== 'idle') return;
    this.state.set('recording');
    this.live.set(false);
    this.elapsed.set(0);
    this.level.set(0);
    this.onLimit = onLimit;
    // Made before the first wait, while the click or key still counts: iOS opens audio only then.
    const audio = new AudioContext();
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (error) {
      void audio.close();
      this.state.set('idle');
      throw new Error(micProblem(error));
    }
    if (this.state() !== 'recording') {
      // Cancelled while the browser asked for the microphone.
      stream.getTracks().forEach((track) => track.stop());
      void audio.close();
      return;
    }
    // The hub loads Whisper meanwhile, so it is ready by the time the person stops.
    void this.api.warmSpeech().catch(() => undefined);
    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };
    const stopped = new Promise<void>((resolve) => recorder.addEventListener('stop', () => resolve(), { once: true }));
    recorder.start();
    this.live.set(true);
    void audio.resume();
    const analyser = audio.createAnalyser();
    analyser.fftSize = 1024;
    // Through a silent gain to the speakers: a graph that does not end there is not run in every browser.
    const mute = audio.createGain();
    mute.gain.value = 0;
    audio.createMediaStreamSource(stream).connect(analyser);
    analyser.connect(mute);
    mute.connect(audio.destination);
    const frame = new Float32Array(analyser.fftSize);
    const began = performance.now();
    const timer = setInterval(() => {
      analyser.getFloatTimeDomainData(frame);
      // Speech sits around 0.02–0.2 RMS: scaled so that talking fills most of the meter.
      this.level.set(Math.min(1, loudness(frame) * 6));
      const seconds = (performance.now() - began) / 1000;
      this.elapsed.set(Math.floor(seconds));
      if (seconds >= SPEECH_LIMIT_SECONDS) this.onLimit?.();
    }, 80);
    this.recording = { stream, recorder, chunks, audio, timer, began, stopped };
  }

  /**
   * Stops listening and returns what was said, transcribed on the Mac: '' when nothing was heard. `project` tells
   * Whisper the project's name, among the words to expect.
   */
  async stop(project?: string | null): Promise<string> {
    const recording = this.recording;
    if (recording === undefined) {
      // Stopped while the browser was still asking for the microphone: as a cancel.
      this.state.set('idle');
      this.live.set(false);
      return '';
    }
    this.state.set('transcribing');
    try {
      const blob = await this.release(recording);
      const samples = await samplesOf(blob);
      if (!heard(samples)) return '';
      const wav = new Blob([wavBytes(samples) as Uint8Array<ArrayBuffer>], { type: 'audio/wav' });
      return await this.api.transcribe(wav, project ?? undefined);
    } finally {
      this.state.set('idle');
    }
  }

  /** Stops listening and drops the recording. */
  cancel(): void {
    const recording = this.recording;
    this.state.set('idle');
    this.live.set(false);
    if (recording !== undefined) void this.release(recording);
  }

  /** Ends the recording and lets the microphone go: the recording as one blob. */
  private async release(recording: Recording): Promise<Blob> {
    this.recording = undefined;
    this.onLimit = undefined;
    clearInterval(recording.timer);
    this.level.set(0);
    this.live.set(false);
    if (recording.recorder.state !== 'inactive') recording.recorder.stop();
    await recording.stopped;
    recording.stream.getTracks().forEach((track) => track.stop());
    void recording.audio.close();
    return new Blob(recording.chunks, { type: recording.recorder.mimeType });
  }
}

/**
 * `value` with dictated words put where the caret was (`at`, or the end with none): a space between them and the
 * words around them, and the caret after them.
 */
export function placeText(value: string, said: string, at: { start: number; end: number } | null): { value: string; caret: number } {
  const start = Math.min(at?.start ?? value.length, value.length);
  const end = Math.min(Math.max(at?.end ?? value.length, start), value.length);
  const before = value.slice(0, start);
  const after = value.slice(end);
  const lead = before !== '' && !/\s$/.test(before) ? ' ' : '';
  const trail = after !== '' && !/^\s/.test(after) ? ' ' : '';
  return { value: before + lead + said + trail + after, caret: (before + lead + said).length };
}

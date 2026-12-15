import { describe, expect, it } from 'vitest';
import { heard, loudness, placeText, SPEECH_RATE, wavBytes } from './speech';

describe('speech', () => {
  it('writes a recording as the WAV Whisper reads: 16 kHz, 16-bit, mono PCM', () => {
    const bytes = wavBytes(new Float32Array([0, 0.5, -0.5, 1, -1, 2]));
    const view = new DataView(bytes.buffer);
    const text = (at: number) => String.fromCharCode(...bytes.slice(at, at + 4));
    expect([text(0), text(8), text(12), text(36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data']);
    expect(view.getUint32(4, true)).toBe(bytes.length - 8);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(SPEECH_RATE);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(12);
    // Each sample as a 16-bit integer, clipped to −1…1.
    expect([0, 1, 2, 3, 4, 5].map((index) => view.getInt16(44 + index * 2, true))).toEqual([0, 16383, -16384, 32767, -32768, 32767]);
  });

  it('sends only a recording with sound in it, long enough to be speech', () => {
    const tone = (seconds: number, level: number) => Float32Array.from({ length: seconds * SPEECH_RATE }, (_, index) => level * Math.sin(index / 5));
    expect(loudness(new Float32Array(0))).toBe(0);
    expect(loudness(Float32Array.from([0.5, -0.5]))).toBeCloseTo(0.5);
    expect(heard(tone(1, 0.1))).toBe(true);
    expect(heard(tone(1, 0.0005))).toBe(false);
    expect(heard(tone(0.1, 0.1))).toBe(false);
  });

  it('puts dictated words where the caret was, with a space either side where words meet', () => {
    expect(placeText('', 'hallo wereld', null)).toEqual({ value: 'hallo wereld', caret: 12 });
    expect(placeText('Kijk naar', 'de composer', null)).toEqual({ value: 'Kijk naar de composer', caret: 21 });
    expect(placeText('Kijk naar ', 'de composer', null)).toEqual({ value: 'Kijk naar de composer', caret: 21 });
    expect(placeText('Kijk  en de hub', 'de composer', { start: 5, end: 5 })).toEqual({ value: 'Kijk de composer en de hub', caret: 16 });
    expect(placeText('Kijk naarXde hub', 'de composer', { start: 9, end: 10 })).toEqual({ value: 'Kijk naar de composer de hub', caret: 21 });
    // A caret left past a shorter text goes to its end.
    expect(placeText('ab', 'cd', { start: 9, end: 9 })).toEqual({ value: 'ab cd', caret: 5 });
  });
});

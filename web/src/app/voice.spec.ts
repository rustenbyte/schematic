import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CUES, dutchVoices, readFor, speakable, Voice } from './voice';

const voice = (name: string, lang: string, localService = true) => ({ name, lang, localService, default: false, voiceURI: name }) as SpeechSynthesisVoice;

describe('speakable', () => {
  it('reads an answer as its words: no code or tables, links as text, paths as their file', () => {
    const answer = [
      '## Wat ik deed',
      '',
      'De **composer** stuurt nu `web/src/app/chat/composer.ts` door. Zie [de docs](https://example.com/docs) of https://example.com.',
      '',
      '- eerste punt',
      '- tweede punt!',
      '',
      '```ts',
      'const x = 1',
      '```',
      '',
      '| a | b |',
      '|---|---|',
      '> Let op: _echt_ zo.',
    ].join('\n');
    expect(speakable(answer).join(' ')).toBe(
      'Wat ik deed. De composer stuurt nu composer.ts door. Zie de docs of een link. eerste punt. tweede punt! Let op: echt zo. De code en de details staan in de chat.',
    );
  });

  it('cuts a long answer into pieces at sentences, and a very long sentence at a comma or a space', () => {
    const sentences = Array.from({ length: 12 }, (_, index) => `Dit is zin nummer ${index + 1} van een lang antwoord.`);
    const pieces = speakable(sentences.join(' '));
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.every((piece) => piece.length <= 220)).toBe(true);
    expect(pieces.join(' ')).toBe(sentences.join(' '));
    const long = speakable(Array.from({ length: 80 }, () => 'woord,').join(' '));
    expect(long.every((piece) => piece.length <= 330)).toBe(true);
  });

  it('reads nothing for an empty answer', () => {
    expect(speakable('')).toEqual([]);
    expect(speakable('```\nonly code\n```')).toEqual(['De code en de details staan in de chat.']);
  });
});

describe('dutchVoices', () => {
  it('keeps the Dutch voices, the Netherlands first, the device’s own before the network’s', () => {
    const voices = [voice('Samantha', 'en-US'), voice('Ellen', 'nl-BE'), voice('Google Nederlands', 'nl-NL', false), voice('Xander', 'nl-NL'), voice('Claire (Enhanced)', 'nl_NL')];
    expect(dutchVoices(voices).map((found) => found.name)).toEqual(['Claire (Enhanced)', 'Xander', 'Google Nederlands', 'Ellen']);
  });
});

describe('readFor', () => {
  const at = 1_000_000;
  it('reads the answer of a turn of Claude’s that ended just now', () => {
    expect(readFor({ type: 'turn.end', data: { answer: 'Klaar.', reason: 'answer' }, at }, at + 500)).toEqual(['Klaar.']);
  });

  it('reads nothing for a stopped turn, a subagent’s, an old one, or another event', () => {
    expect(readFor({ type: 'turn.end', data: { answer: 'Half', reason: 'aborted' }, at }, at)).toEqual([]);
    expect(readFor({ type: 'turn.end', data: { answer: 'Sub', agentId: 'a1' }, at }, at)).toEqual([]);
    expect(readFor({ type: 'turn.end', data: { answer: 'Oud' }, at }, at + 120_000)).toEqual([]);
    expect(readFor({ type: 'text', data: { text: 'Hallo' }, at }, at)).toEqual([]);
  });

  it('says when Claude waits: a permission, a question, a plan', () => {
    expect(readFor({ type: 'permission.ask', data: { tool: 'Bash' }, at }, at)).toEqual([CUES.permission]);
    expect(readFor({ type: 'permission.ask', data: { tool: 'AskUserQuestion' }, at }, at)).toEqual([CUES.question]);
    expect(readFor({ type: 'permission.ask', data: { tool: 'ExitPlanMode' }, at }, at)).toEqual([CUES.plan]);
  });
});

describe('Voice', () => {
  let spoken: SpeechSynthesisUtterance[];
  let cancels: number;
  beforeEach(() => {
    localStorage.clear();
    spoken = [];
    cancels = 0;
    vi.stubGlobal('SpeechSynthesisUtterance', class {
      text: string;
      lang = '';
      voice: SpeechSynthesisVoice | null = null;
      volume = 1;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    });
    vi.stubGlobal('speechSynthesis', {
      getVoices: () => [voice('Xander', 'nl-NL'), voice('Ellen', 'nl-BE')],
      addEventListener: () => undefined,
      speak: (utterance: SpeechSynthesisUtterance) => spoken.push(utterance),
      cancel: () => cancels++,
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    TestBed.resetTestingModule();
  });

  it('is on per chat on this device, and says so when turned on', () => {
    const service = TestBed.inject(Voice);
    expect(service.on('c1')).toBe(false);
    service.set('c1', true);
    expect(service.on('c1')).toBe(true);
    expect(service.on('c2')).toBe(false);
    expect(localStorage.getItem('ci.voice.c1')).toBe('1');
    expect(spoken.map((utterance) => utterance.text)).toEqual(['Spraakmodus aan.']);
    service.set('c1', false);
    expect(service.on('c1')).toBe(false);
  });

  it('reads pieces in the chosen Dutch voice, in place of what was being read, until the last ends', () => {
    const service = TestBed.inject(Voice);
    expect(service.voice()?.name).toBe('Xander');
    service.choose('Ellen');
    service.say(['Eén.', 'Twee.']);
    expect(spoken.slice(-2).map((utterance) => [utterance.text, utterance.voice?.name, utterance.lang])).toEqual([
      ['Eén.', 'Ellen', 'nl-BE'],
      ['Twee.', 'Ellen', 'nl-BE'],
    ]);
    expect(service.speaking()).toBe(true);
    spoken.at(-1)?.onend?.(new Event('end') as SpeechSynthesisEvent);
    expect(service.speaking()).toBe(false);
    const before = cancels;
    service.say(['Drie.']);
    service.stop();
    expect(cancels).toBe(before + 2);
    expect(service.speaking()).toBe(false);
    expect(localStorage.getItem('ci.voice.name')).toBe('Ellen');
  });
});

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Api } from '../api';
import { draftKey } from '../drafts';
import { Layout } from '../layout';
import { Speech, type SpeechState } from '../speech';
import { Voice } from '../voice';
import { Composer } from './composer';

/** The microphone and Whisper, as the composer sees them: what it was asked, and what it "heard". */
class FakeSpeech {
  readonly offered = signal(true);
  supported = true;
  readonly state = signal<SpeechState>('idle');
  readonly level = signal(0);
  readonly elapsed = signal(0);
  readonly live = signal(false);
  said = 'de composer';
  refuse: string | null = null;
  starts = 0;
  cancels = 0;
  projects: (string | null | undefined)[] = [];
  async start(): Promise<void> {
    if (this.refuse !== null) throw new Error(this.refuse);
    this.starts++;
    this.state.set('recording');
    this.live.set(!this.slow);
  }
  /** The browser still asking for the microphone. */
  slow = false;
  async stop(project?: string | null): Promise<string> {
    this.projects.push(project);
    this.state.set('transcribing');
    await Promise.resolve();
    this.state.set('idle');
    return this.said;
  }
  cancel(): void {
    this.cancels++;
    this.state.set('idle');
  }
}

async function mount(options: { offered?: boolean; supported?: boolean; draft?: string; voiceMode?: boolean } = {}) {
  localStorage.clear();
  if (options.draft !== undefined) localStorage.setItem(draftKey('c'), options.draft);
  const speech = new FakeSpeech();
  speech.offered.set(options.offered ?? true);
  speech.supported = options.supported ?? true;
  const voice = { speaking: signal(false), stops: 0, primes: 0, stop() { this.stops++; this.speaking.set(false); }, prime() { this.primes++; } };
  TestBed.configureTestingModule({
    imports: [Composer],
    providers: [
      { provide: Api, useValue: { commands: async () => [] } },
      { provide: Layout, useValue: { desktop: signal(true), wide: signal(true) } },
      { provide: Speech, useValue: speech },
      { provide: Voice, useValue: voice },
    ],
  });
  const fixture = TestBed.createComponent(Composer);
  fixture.componentRef.setInput('chatId', 'c');
  fixture.componentRef.setInput('projectId', 'shop');
  fixture.componentRef.setInput('voiceMode', options.voiceMode ?? false);
  const sent: string[] = [];
  const said: string[] = [];
  fixture.componentInstance.said.subscribe((text) => said.push(text));
  const failed: string[] = [];
  let interrupts = 0;
  fixture.componentInstance.send.subscribe((message) => sent.push(message.text));
  fixture.componentInstance.failed.subscribe((text) => failed.push(text));
  fixture.componentInstance.interrupt.subscribe(() => interrupts++);
  await fixture.whenStable();
  const element = fixture.nativeElement as HTMLElement;
  const area = element.querySelector('textarea') as HTMLTextAreaElement;
  const settle = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
    await fixture.whenStable();
  };
  return { fixture, element, area, speech, voice, sent, said, failed, interrupts: () => interrupts, settle };
}

const ctrlM = (type: 'keydown' | 'keyup', repeat = false) => new KeyboardEvent(type, { key: 'm', ctrlKey: type === 'keydown', repeat, cancelable: true });

afterEach(() => vi.restoreAllMocks());

describe('Composer dictation', () => {
  it('offers the mic only when the Mac has speech and the browser can record', async () => {
    expect((await mount()).element.querySelector('button.mic')).not.toBeNull();
    TestBed.resetTestingModule();
    expect((await mount({ offered: false })).element.querySelector('button.mic')).toBeNull();
    TestBed.resetTestingModule();
    expect((await mount({ supported: false })).element.querySelector('button.mic')).toBeNull();
  });

  it('the mic listens, and a second press puts what was said where the caret was, without sending it', async () => {
    const { element, area, speech, sent, settle } = await mount({ draft: 'Leg uit hoe  werkt' });
    area.focus();
    area.setSelectionRange(12, 12);
    (element.querySelector('button.mic') as HTMLButtonElement).click();
    await settle();
    expect(speech.starts).toBe(1);
    expect(element.querySelector('.rec')?.textContent).toContain('Listening');
    expect(element.querySelector('button.mic')?.getAttribute('aria-label')).toBe('Stop and put it in the box');
    (element.querySelector('button.mic') as HTMLButtonElement).click();
    await settle();
    expect(area.value).toBe('Leg uit hoe de composer werkt');
    expect(area.selectionStart).toBe(23);
    expect(speech.projects).toEqual(['shop']);
    expect(sent).toEqual([]);
    expect(localStorage.getItem(draftKey('c'))).toBe('Leg uit hoe de composer werkt');
  });

  it('Ctrl+M tapped starts, and the next Ctrl+M stops; repeats while it is down do nothing', async () => {
    const { fixture, area, speech, settle } = await mount();
    const composer = fixture.componentInstance;
    const down = ctrlM('keydown');
    composer.dictateKeyDown(down);
    expect(down.defaultPrevented).toBe(true);
    composer.dictateKeyDown(ctrlM('keydown', true));
    composer.dictateKeyUp();
    await settle();
    expect(speech.starts).toBe(1);
    expect(speech.state()).toBe('recording');
    composer.dictateKeyDown(ctrlM('keydown'));
    await settle();
    expect(area.value).toBe('de composer');
  });

  it('Ctrl+M held is push-to-talk: letting go puts it in the box', async () => {
    const { fixture, area, settle } = await mount();
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
    fixture.componentInstance.dictateKeyDown(ctrlM('keydown'));
    await settle();
    now.mockReturnValue(2500);
    fixture.componentInstance.dictateKeyUp();
    await settle();
    expect(area.value).toBe('de composer');
  });

  it('while dictating, Esc drops the recording and Enter keeps it: neither sends nor stops Claude', async () => {
    const { fixture, area, speech, sent, interrupts, settle } = await mount({ draft: 'eerst' });
    fixture.componentInstance.dictateKeyDown(ctrlM('keydown'));
    await settle();
    const escape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true });
    area.dispatchEvent(escape);
    await settle();
    expect(escape.defaultPrevented).toBe(true);
    expect(speech.cancels).toBe(1);
    expect(area.value).toBe('eerst');
    fixture.componentInstance.dictateKeyDown(ctrlM('keydown'));
    await settle();
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true, bubbles: true }));
    await settle();
    expect(area.value).toBe('eerst de composer');
    expect(sent).toEqual([]);
    expect(interrupts()).toBe(0);
  });

  it('says it is opening the microphone until it records, so no words are spoken into nothing', async () => {
    const { element, fixture, speech, settle } = await mount();
    speech.slow = true;
    fixture.componentInstance.dictateKeyDown(ctrlM('keydown'));
    await settle();
    expect(element.querySelector('.rec')?.textContent).toContain('Opening the microphone');
    expect(element.querySelector('.rec')?.textContent).not.toContain('Listening');
    speech.live.set(true);
    await settle();
    expect(element.querySelector('.rec')?.textContent).toContain('Listening');
  });

  it('says when nothing was heard, and passes on a refused microphone', async () => {
    const { element, fixture, speech, failed, settle } = await mount();
    speech.said = '';
    fixture.componentInstance.dictateKeyDown(ctrlM('keydown'));
    await settle();
    fixture.componentInstance.dictateKeyDown(ctrlM('keydown'));
    await settle();
    expect(element.querySelector('.rec')?.textContent).toContain('Nothing heard');
    speech.refuse = 'The microphone was refused: allow it for this site in the browser’s settings.';
    fixture.componentInstance.dictateKeyDown(ctrlM('keydown'));
    await settle();
    expect(failed).toEqual([speech.refuse]);
  });
});

describe('Composer in voice mode', () => {
  it('sends what was said as spoken, leaves the box alone, and stops the answer being read when the mic opens', async () => {
    const { element, fixture, area, voice, sent, said, settle } = await mount({ voiceMode: true, draft: 'half getypt' });
    voice.speaking.set(true);
    await settle();
    expect(element.querySelector('.rec')?.textContent).toContain('Reading the answer aloud');
    expect(element.querySelector('.voice-on')?.textContent).toContain('voice mode on');
    fixture.componentInstance.dictateKeyDown(ctrlM('keydown'));
    await settle();
    expect(voice.stops).toBe(1);
    expect(voice.primes).toBe(1);
    fixture.componentInstance.dictateKeyDown(ctrlM('keydown'));
    await settle();
    expect(said).toEqual(['de composer']);
    expect(sent).toEqual([]);
    expect(area.value).toBe('half getypt');
  });

  it('the voice mode line turns it off', async () => {
    const { element, fixture } = await mount({ voiceMode: true });
    let off = 0;
    fixture.componentInstance.voiceOff.subscribe(() => off++);
    (element.querySelector('.voice-on') as HTMLButtonElement).click();
    expect(off).toBe(1);
  });
});

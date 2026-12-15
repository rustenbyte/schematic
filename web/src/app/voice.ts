import { ChangeDetectionStrategy, Component, Injectable, computed, inject, signal } from '@angular/core';

/** The language answers are read in, as the device's voices name it. */
const LANGUAGE = 'nl';
/** The longest piece handed to the voice at once: Chrome stops a long utterance part way. */
const CHUNK = 220;
/** What is said where code or a table was left out. */
const IN_THE_CHAT = 'De code en de details staan in de chat.';

/** What the voice says when Claude waits for the person: a permission, a question, a plan. */
export const CUES = {
  permission: 'Claude vraagt om toestemming.',
  question: 'Claude heeft een vraag voor je.',
  plan: 'Claude heeft een plan klaar.',
} as const;

/** How recent (ms) an event must be to be read: older ones come from a stream catching up after the phone slept. */
const FRESH_MS = 60_000;

/**
 * What voice mode reads for an event of the chat's stream: the answer when a turn of Claude's ends (not one stopped,
 * nor a subagent's), a word when Claude waits for the person, and nothing for anything else or anything old.
 */
export function readFor(event: { type: string; data: Record<string, unknown>; at: number }, now = Date.now()): string[] {
  const data = event.data;
  if (now - event.at > FRESH_MS || (data['agentId'] !== undefined && data['agentId'] !== null)) return [];
  if (event.type === 'turn.end') return data['reason'] !== 'aborted' && typeof data['answer'] === 'string' ? speakable(data['answer']) : [];
  if (event.type !== 'permission.ask') return [];
  return [data['tool'] === 'AskUserQuestion' ? CUES.question : data['tool'] === 'ExitPlanMode' ? CUES.plan : CUES.permission];
}

const onKey = (chatId: string) => `ci.voice.${chatId}`;
const VOICE_KEY = 'ci.voice.name';

/**
 * An answer's markdown as it is read aloud: its words, without code blocks or tables (one line says they are in the
 * chat), links as their text, paths as their file name, headings and list items as sentences. In pieces short enough
 * for every browser's voice.
 */
export function speakable(markdown: string): string[] {
  let left = false;
  const lines: string[] = [];
  let fenced = false;
  for (const raw of markdown.replace(/\r/g, '').split('\n')) {
    if (/^\s*(```|~~~)/.test(raw)) {
      fenced = !fenced;
      left = true;
      continue;
    }
    if (fenced) continue;
    if (/^\s*\|/.test(raw)) {
      left = true;
      continue;
    }
    let line = raw
      .replace(/^\s{0,3}#{1,6}\s+/, '')
      .replace(/^\s*>\s?/, '')
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
      .replace(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/, '')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/<[^>]+>/g, '')
      .replace(/`([^`]+)`/g, (_, code: string) => (/[/\\]/.test(code) ? (code.split(/[/\\]/).filter(Boolean).pop() ?? code) : code))
      .replace(/https?:\/\/\S+/g, 'een link')
      .replace(/(\*\*|__)(.+?)\1/g, '$2')
      .replace(/(^|[\s(])[*_]([^*_\s][^*_]*?)[*_](?=[\s).,!?:;]|$)/g, '$1$2')
      .trim();
    if (line === '') continue;
    // A heading or a list item read on its own: it ends as a sentence does.
    if (!/[.!?:;]$/.test(line)) line += '.';
    lines.push(line);
  }
  if (left) lines.push(IN_THE_CHAT);
  const pieces: string[] = [];
  let piece = '';
  for (const sentence of lines.join(' ').split(/(?<=[.!?])\s+/)) {
    if (piece !== '' && piece.length + 1 + sentence.length > CHUNK) {
      pieces.push(piece);
      piece = '';
    }
    piece = piece === '' ? sentence : `${piece} ${sentence}`;
    while (piece.length > CHUNK * 1.5) {
      // One long sentence: cut at a comma or a space.
      const cut = Math.max(piece.lastIndexOf(', ', CHUNK), piece.lastIndexOf(' ', CHUNK));
      pieces.push(piece.slice(0, cut > 0 ? cut + 1 : CHUNK).trim());
      piece = piece.slice(cut > 0 ? cut + 1 : CHUNK).trim();
    }
  }
  if (piece !== '') pieces.push(piece);
  return pieces;
}

/** The device's Dutch voices, best first: the Netherlands before Belgium, then the device's own before the network's. */
export function dutchVoices(voices: readonly SpeechSynthesisVoice[]): SpeechSynthesisVoice[] {
  const score = (voice: SpeechSynthesisVoice) =>
    (voice.lang.toLowerCase().replace('_', '-') === 'nl-nl' ? 0 : 2) + (voice.localService ? 0 : 1) - (/(enhanced|premium|verbeterd)/i.test(voice.name) ? 0.5 : 0);
  return voices.filter((voice) => voice.lang.toLowerCase().startsWith(LANGUAGE)).sort((a, b) => score(a) - score(b));
}

/**
 * Voice mode: a chat on this device whose answers are read aloud, in the device's own Dutch voice, and whose spoken
 * messages are sent as heard. It is this device's alone: the phone in your hand talks, the Mac on the desk does not.
 */
@Injectable({ providedIn: 'root' })
export class Voice {
  /** Whether this browser can speak. */
  readonly supported = typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined';
  /** Whether an answer is being read now. */
  readonly speaking = signal(false);
  /** The Dutch voices the device has, best first. */
  readonly voices = signal<SpeechSynthesisVoice[]>([]);
  /** The voice picked in Settings, by name; empty for the best there is. */
  readonly chosen = signal(localStorage.getItem(VOICE_KEY) ?? '');
  /** The chats in voice mode on this device, as stored, read again when one changes. */
  private readonly changed = signal(0);
  /** Utterances being read, kept so that their events reach us (Safari drops them otherwise). */
  private reading: SpeechSynthesisUtterance[] = [];

  constructor() {
    if (!this.supported) return;
    const load = () => this.voices.set(dutchVoices(speechSynthesis.getVoices()));
    load();
    speechSynthesis.addEventListener?.('voiceschanged', load);
  }

  /** Whether the chat is in voice mode on this device. */
  on(chatId: string): boolean {
    this.changed();
    return localStorage.getItem(onKey(chatId)) === '1';
  }

  /**
   * Turns voice mode on or off for a chat on this device. Call it from a click: iOS lets a page speak only once it
   * has spoken in answer to one, so turning it on says so.
   */
  set(chatId: string, on: boolean): void {
    if (on) localStorage.setItem(onKey(chatId), '1');
    else localStorage.removeItem(onKey(chatId));
    this.changed.update((count) => count + 1);
    if (on) this.say(['Spraakmodus aan.']);
    else this.stop();
  }

  /** Lets the page speak later: on iOS a first utterance must come from a click or a key, as a mic press does. */
  prime(): void {
    if (!this.supported || this.speaking()) return;
    const silent = new SpeechSynthesisUtterance('');
    silent.volume = 0;
    speechSynthesis.speak(silent);
  }

  /** Reads pieces aloud, one after the other, in place of anything being read. */
  say(pieces: readonly string[]): void {
    if (!this.supported || pieces.length === 0) return;
    this.stop();
    const voice = this.voice();
    this.reading = pieces.map((text, index) => {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = voice?.lang ?? 'nl-NL';
      if (voice !== undefined) utterance.voice = voice;
      if (index === pieces.length - 1) {
        const done = () => {
          if (this.reading.at(-1) === utterance) {
            this.reading = [];
            this.speaking.set(false);
          }
        };
        utterance.onend = done;
        utterance.onerror = done;
      }
      return utterance;
    });
    this.speaking.set(true);
    for (const utterance of this.reading) speechSynthesis.speak(utterance);
  }

  /** Stops reading. */
  stop(): void {
    this.reading = [];
    this.speaking.set(false);
    if (this.supported) speechSynthesis.cancel();
  }

  /** Picks the voice to read with, by name; empty for the best there is. */
  choose(name: string): void {
    this.chosen.set(name);
    if (name === '') localStorage.removeItem(VOICE_KEY);
    else localStorage.setItem(VOICE_KEY, name);
    this.say(['Zo klink ik.']);
  }

  /** The voice chosen, while the device has it; otherwise its best Dutch voice. */
  readonly voice = computed(() => {
    const voices = this.voices();
    return voices.find((voice) => voice.name === this.chosen()) ?? voices[0];
  });
}

/** Which of the device's Dutch voices reads the answers in voice mode. */
@Component({
  selector: 'app-voice-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (!voice.supported || voice.voices().length === 0) {
      <span class="why" title="This browser has no Dutch voice to read answers with">None</span>
    } @else {
      <select aria-label="Voice that reads the answers" [value]="voice.voice()?.name ?? ''" (change)="voice.choose($any($event.target).value)">
        @for (option of voice.voices(); track option.name) {
          <option [value]="option.name">{{ option.name }}{{ option.lang.toLowerCase().includes('be') ? ' (België)' : '' }}</option>
        }
      </select>
    }
  `,
  styles: `
    :host { display: inline-flex; min-width: 0; }
    select { max-width: 150px; height: 24px; padding: 0 6px; border: 1px solid var(--border-strong); border-radius: var(--r-sm); background: var(--surface); color: var(--text); font: inherit; font-size: var(--fs-xs); font-weight: 500; }
    .why { font-size: var(--fs-xs); font-weight: 500; color: var(--faint); }
    @media (pointer: coarse) { select { height: 32px; font-size: var(--fs-sm); } .why { font-size: var(--fs-sm); } }
  `,
})
export class VoicePicker {
  protected readonly voice = inject(Voice);
}

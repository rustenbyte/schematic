import { afterNextRender, ChangeDetectionStrategy, Component, computed, DestroyRef, effect, ElementRef, inject, input, output, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { Api, type Attached, type Chat, type Command } from '../api';
import { modelName } from '../format';
import { Icon } from '../icon';
import { Layout } from '../layout';
import { attachedKey, draftKey } from '../drafts';
import { ATTACHMENT_LIMIT, ATTACHMENTS, fileSize, splitAttached } from './attached';
import { readable } from './photo';
import { placeText, Speech } from '../speech';
import { Voice } from '../voice';

/** A Ctrl+M held at least this long (ms) is push-to-talk: letting go ends the dictation. A shorter one is a tap. */
const HOLD_MS = 350;

/** ⏸ as text: some systems draw it as an emoji otherwise. */
const PAUSE = '⏸︎';

/** The permission modes Shift+Tab steps through, as the terminal's footer shows them; another shows under its own name. */
const MODES: Record<string, { glyph: string; label: string }> = {
  default: { glyph: PAUSE, label: 'manual mode' },
  acceptEdits: { glyph: '⏵⏵', label: 'accept edits' },
  plan: { glyph: PAUSE, label: 'plan mode' },
  auto: { glyph: '⏵⏵', label: 'auto mode' },
  bypassPermissions: { glyph: '⏵⏵', label: 'bypass permissions' },
  dontAsk: { glyph: '⏵⏵', label: "don't ask" },
};

/** Commands the hub refuses. */
const HIDDEN = new Set(['login', 'logout']);

/** The hub's own commands, listed even before claude has said which it has: they set this chat's alone. */
const OWN: Record<string, string> = {
  model: "This chat's model; Claude restarts with it and the conversation goes on",
  effort: "This chat's effort; Claude restarts with it and the conversation goes on",
};

/**
 * What `/model` and `/effort` take. Each family's alias, which Claude Code points at a version of its choosing (often
 * the one before a release), and that family's newest version in full, to change as new models come out.
 */
const VALUES: Record<string, { value: string; description: string }[]> = {
  model: [
    { value: 'opus', description: 'Opus, as Claude Code picks it' },
    { value: 'claude-opus-5-6', description: 'Opus 5.6' },
    { value: 'sonnet', description: 'Sonnet, as Claude Code picks it' },
    { value: 'claude-sonnet-5-6', description: 'Sonnet 5.6' },
    { value: 'haiku', description: 'Haiku, as Claude Code picks it' },
    { value: 'claude-haiku-5-5', description: 'Haiku 5.5' },
    { value: 'fable', description: 'Fable, as Claude Code picks it' },
    { value: 'claude-fable-5-2', description: 'Fable 5.2' },
    { value: 'default', description: 'Your default model' },
    { value: 'auto', description: 'Model and effort by your first message' },
  ],
  effort: [
    { value: 'low', description: 'Least thinking, fastest' },
    { value: 'medium', description: 'Some thinking' },
    { value: 'high', description: 'More thinking' },
    { value: 'xhigh', description: 'Much more thinking' },
    { value: 'max', description: 'The most thinking, slowest' },
    { value: 'default', description: 'Your default effort' },
    { value: 'auto', description: 'Model and effort by your first message' },
  ],
};

/** A line of the list above the box: a command, or a value for the command typed; or, last, the way to the Skills page (`page`). */
type Suggestion = { key: string; label: string; description: string; fill: string; page?: true };

const SKILLS_PAGE: Suggestion = { key: '?', label: 'What to use when', description: 'Every skill, by what you want to do', fill: '', page: true };

/** The model and effort a chat runs on, in words, and whether the chat set them itself or runs on the defaults. */
export type Engine = { model: string; effort: string | null; own: boolean; title: string };

/**
 * What a chat runs on: as claude reports it, else as the chat sets it, else the defaults; or that its first message is
 * yet to choose it.
 */
export function engineOf(chat: Pick<Chat, 'auto' | 'model' | 'effort' | 'reported' | 'queue'>): Engine {
  if (chat.auto) {
    return {
      model: chat.queue.length > 0 ? 'Choosing the model…' : 'Model: auto',
      effort: null,
      own: false,
      title: 'Your first message chooses the model and effort, by the work it asks for. Click to set them yourself.',
    };
  }
  const model = chat.reported?.model ?? chat.model;
  const own = chat.model !== null || chat.effort !== null;
  return {
    model: model ? modelName(model) : 'Default model',
    effort: chat.reported?.effort ?? chat.effort,
    own,
    title: `${own ? 'Set for this chat' : 'Your defaults'}. Click to change them for this chat alone.`,
  };
}

/** A message to send: its words, and the names on the hub of the files attached to it. */
export type Outgoing = { text: string; files: string[] };

/** A file attached in the box: on its way to the hub (no name yet), kept there (its name), or refused (why). */
type Attaching = { key: number; label: string; size: number; name: string | null; image: boolean; error: string | null };

/** A file kept on the hub and not sent yet, as the box keeps it for the chat beside its draft. */
type KeptFile = { name: string; label: string; size: number; image: boolean };

function keptFiles(chatId: string): KeptFile[] {
  try {
    const kept = JSON.parse(localStorage.getItem(attachedKey(chatId)) ?? '[]') as unknown;
    return Array.isArray(kept) ? kept.filter((file): file is KeptFile => typeof (file as KeptFile | null)?.name === 'string').slice(0, ATTACHMENTS) : [];
  } catch {
    return [];
  }
}

function keepFiles(chatId: string, files: readonly KeptFile[]): void {
  if (files.length === 0) localStorage.removeItem(attachedKey(chatId));
  else localStorage.setItem(attachedKey(chatId), JSON.stringify(files));
}

/**
 * The message box: Enter sends on a keyboard (in an empty box while Claude works, it sends what is queued now), `/` lists
 * the chat's commands, Esc stops Claude.
 */
@Component({
  selector: 'app-composer',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="composer">
      @if (queue().length) {
        <div class="queue" aria-label="Queued messages">
          @for (queued of queued(); track $index) {
            <div class="queued">
              <span class="tag">Queued</span>
              <span class="ellipsis grow">{{ queued.text }}</span>
              @if (queued.files) {
                <span class="files-count" [title]="queued.files === 1 ? 'A file attached' : queued.files + ' files attached'"><app-icon name="paperclip" [size]="12" [stroke]="2" />{{ queued.files }}</span>
              }
              @if ($first && sendable()) {
                <button class="btn small now" (click)="sendNow.emit()" [title]="nowTitle()">{{ nowLabel() }}</button>
              }
              <button class="icon-btn small-x" (click)="unqueue.emit($index)" aria-label="Remove from the queue"><app-icon name="x" [size]="14" /></button>
            </div>
          }
        </div>
      }
      @if (suggestions().length) {
        <ul class="suggest" role="listbox" aria-label="Commands">
          @for (item of suggestions(); track item.key) {
            <li role="option" [class.page]="item.page" [class.active]="$index === picked()" [attr.aria-selected]="$index === picked()" (mousedown)="$event.preventDefault(); pick(item)" (mouseenter)="picked.set($index)">
              <span class="cmd">{{ item.label }}</span>
              <span class="desc ellipsis">{{ item.description }}</span>
              @if (item.page) {
                <app-icon name="chevron-right" [size]="14" />
              } @else if ($index === picked() && layout.desktop()) {
                <kbd>Tab</kbd>
              }
            </li>
          }
        </ul>
      }
      @if (speech.state() !== 'idle') {
        <div class="rec" role="status">
          @if (speech.state() === 'recording' && !speech.live()) {
            <span class="spinner" aria-hidden="true"></span>
            <span class="grow said">Opening the microphone…</span>
            <button class="icon-btn small-x" (click)="cancelDictation()" aria-label="Cancel dictation"><app-icon name="x" [size]="14" /></button>
          } @else if (speech.state() === 'recording') {
            <span class="dot" aria-hidden="true"></span>
            <span class="time">{{ clock(speech.elapsed()) }}</span>
            <span class="meter" aria-hidden="true"><span [style.transform]="'scaleX(' + speech.level() + ')'"></span></span>
            <span class="grow ellipsis said">Listening…{{ layout.desktop() ? (voiceMode() ? ' Ctrl+M or Enter sends it, Esc cancels' : ' Ctrl+M or Enter puts it in the box, Esc cancels') : '' }}</span>
            <button class="icon-btn small-x" (click)="cancelDictation()" aria-label="Cancel dictation"><app-icon name="x" [size]="14" /></button>
          } @else {
            <span class="spinner" aria-hidden="true"></span>
            <span class="grow said">Transcribing…</span>
          }
        </div>
      } @else if (voice.speaking()) {
        <div class="rec" role="status">
          <app-icon class="reading" name="sparkle" [size]="14" />
          <span class="grow ellipsis said">Reading the answer aloud…{{ layout.desktop() ? ' Esc stops' : '' }}</span>
          <button class="btn small" (click)="voice.stop()">Stop</button>
        </div>
      } @else if (unheard()) {
        <div class="rec" role="status"><span class="grow said">Nothing heard. Try again, a little closer to the microphone.</span></div>
      }
      <div class="box" [class.busy]="busy()" [class.with-files]="attached().length > 0">
        @if (attached().length) {
          <ul class="attached" aria-label="Attached files">
            @for (file of attached(); track file.key) {
              <li class="file" [class.picture]="file.image && file.name" [class.failed]="file.error" [title]="file.error ?? file.label + ', ' + size(file.size)">
                @if (file.error) {
                  <app-icon class="mark" name="alert" [size]="14" />
                  <span class="name ellipsis">{{ file.label }}</span>
                  <span class="why ellipsis">{{ file.error }}</span>
                } @else if (!file.name) {
                  <span class="spinner" aria-hidden="true"></span>
                  <span class="name ellipsis">{{ file.label }}</span>
                  <span class="why">Uploading…</span>
                } @else if (file.image) {
                  <img [src]="fileUrl(file.name)" [alt]="file.label" decoding="async" />
                } @else {
                  <app-icon class="mark" name="file" [size]="14" />
                  <span class="name ellipsis">{{ file.label }}</span>
                  <span class="why">{{ size(file.size) }}</span>
                }
                <button type="button" class="remove" (click)="detach(file.key)" [attr.aria-label]="'Remove ' + file.label"><app-icon name="x" [size]="12" [stroke]="2.4" /></button>
              </li>
            }
          </ul>
        }
        <textarea
          #area
          data-composer
          rows="1"
          [value]="text()"
          [placeholder]="placeholder()"
          (input)="onInput()"
          (keydown)="onKey($event)"
          (paste)="onPaste($event)"
          enterkeyhint="send"
          aria-label="Message"
        ></textarea>
        <div class="actions">
          @if (busy()) {
            <button class="btn small stop" (click)="interrupt.emit()" title="Stop Claude (Esc)"><app-icon name="stop" [size]="10" /> Stop</button>
          }
          <input #picker type="file" multiple hidden (change)="filesPicked()" />
          <button type="button" class="attach" (click)="picker.click()" aria-label="Attach files" title="Attach files: or paste a screenshot, or drop files here">
            <app-icon name="paperclip" [size]="17" [stroke]="2" />
          </button>
          @if (canDictate()) {
            <button
              class="mic"
              [class.on]="speech.state() === 'recording'"
              [disabled]="speech.state() === 'transcribing'"
              (click)="toggleDictation()"
              [attr.aria-label]="speech.state() === 'recording' ? (voiceMode() ? 'Stop and send it' : 'Stop and put it in the box') : voiceMode() ? 'Speak' : 'Dictate'"
              [title]="speech.state() === 'recording' ? (voiceMode() ? 'Stop and send it (Ctrl+M)' : 'Stop and put it in the box (Ctrl+M)') : voiceMode() ? 'Speak to Claude (hold or tap Ctrl+M)' : 'Dictate (hold or tap Ctrl+M)'"
            >
              <app-icon [name]="speech.state() === 'recording' ? 'stop' : 'mic'" [size]="speech.state() === 'recording' ? 12 : 17" [stroke]="2" />
            </button>
          }
          <button class="send" [disabled]="!sendReady()" (click)="submit()" [attr.aria-label]="busy() ? 'Queue' : 'Send'" [title]="uploading() ? 'Sends once the files are uploaded' : busy() ? 'Queue (Enter)' : 'Send (Enter)'">
            <app-icon name="arrow-up" [size]="16" [stroke]="2.4" />
          </button>
        </div>
      </div>
      @if (shownMode() || engine() || branch() || layout.desktop() || voiceMode()) {
        <div class="foot">
          @if (shownMode() || engine() || voiceMode()) {
            <div class="line">
              @if (voiceMode()) {
                <button type="button" class="voice-on" (click)="voiceOff.emit()" title="Voice mode: what you say is sent, and the answers are read aloud. Click to turn it off">
                  <app-icon name="mic" [size]="12" [stroke]="2" /> voice mode on
                </button>
              }
              @if (shownMode(); as m) {
                <!-- The terminal's footer line: manual mode in grey alone, any other in its colour with the hint after. -->
                <button type="button" class="mode" [attr.data-mode]="m.id" (click)="cycleMode.emit()" title="Next permission mode">
                  <span class="on"><span aria-hidden="true">{{ m.glyph }} </span>{{ m.label }} on</span>
                  @if (m.id !== 'default' || !layout.desktop()) {
                    <span class="hint"> ({{ layout.desktop() ? 'shift+tab' : 'tap' }} to cycle)</span>
                  }
                </button>
              }
              @if (engine(); as e) {
                <button
                  type="button"
                  class="engine"
                  [class.own]="e.own"
                  (click)="pickEngine.emit($any($event.currentTarget))"
                  aria-haspopup="menu"
                  [title]="e.title"
                  [attr.aria-label]="'Model ' + e.model + (e.effort ? ', ' + e.effort + ' effort' : '') + '. Change it'"
                >
                  {{ e.model }}@if (e.effort) {<span class="effort"> · {{ e.effort }}</span>}
                </button>
              }
            </div>
          }
          @if (layout.desktop() || branch()) {
            <div class="line keys">
              @if (layout.desktop()) {
                <div class="tips">
                  <span><kbd>↵</kbd> send</span>
                  <span><kbd>⇧↵</kbd> new line</span>
                  <span><kbd>/</kbd> commands</span>
                  <span><kbd>esc</kbd> stop</span>
                  @if (canDictate()) {
                    <span><kbd>ctrl M</kbd> dictate</span>
                  }
                </div>
              }
              @if (branch(); as b) {
                <span class="branch" [title]="'Works in its own worktree, on branch ' + b + (base() ? ', building on ' + base() : '')">
                  <app-icon name="branch" [size]="12" [stroke]="2" /><span class="ellipsis">{{ b }}</span>
                </span>
              }
            </div>
          }
        </div>
      }
    </div>
  `,
  styles: `
    .composer { position: relative; padding: 0 var(--s5) calc(var(--s3) + var(--bottom)); max-width: var(--measure); margin: 0 auto; width: 100%; }
    @media (max-width: 640px) { .composer { padding: 0 var(--s3) calc(var(--s3) + var(--bottom)); } }
    .box { display: flex; align-items: flex-end; gap: var(--s2); padding: var(--s2) var(--s2) var(--s2) var(--s4); border: 1px solid var(--border-strong); border-radius: var(--r-xl); background: var(--surface); box-shadow: 0 8px 24px rgb(0 0 0 / 12%), var(--shadow-sm); transition: border-color var(--t-fast) var(--ease), box-shadow var(--t-fast) var(--ease); }
    .box:focus-within { border-color: var(--ink-3); }
    textarea { flex: 1; resize: none; border: 0; outline: 0; background: transparent; padding: 6px 0; min-height: 32px; max-height: 40vh; font-size: var(--fs-body); line-height: 1.5; }
    .actions { display: flex; align-items: center; gap: 6px; flex: none; }
    .send { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 32px; height: 32px; border-radius: var(--r); border: 0; background: var(--primary); color: var(--primary-text); transition: background-color var(--t-fast) var(--ease), opacity var(--t-fast) var(--ease), transform var(--t-fast) var(--ease); }
    .send:hover:not(:disabled) { background: var(--primary-strong); }
    .send:active:not(:disabled) { transform: scale(0.94); }
    .send:disabled { background: var(--surface-3); color: var(--faint); }
    .stop { height: 32px; border-radius: 10px; }
    .mic, .attach { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 32px; height: 32px; border-radius: var(--r); border: 0; background: transparent; color: var(--muted); transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease); }
    .mic:hover:not(:disabled), .attach:hover { background: var(--surface-2); color: var(--text-strong); }
    .mic.on { background: var(--danger); color: #fff; }
    .mic.on:hover { background: var(--danger); color: #fff; filter: brightness(1.08); }
    .mic:disabled { color: var(--faint); }
    @media (pointer: coarse) { .mic, .attach { width: 40px; height: 40px; } }
    /* The files attached, on a line of their own above the words: a picture small, any other file by its name and size. */
    .box.with-files { flex-wrap: wrap; padding-top: var(--s3); }
    .attached { order: -1; flex: 1 0 100%; display: flex; flex-wrap: wrap; gap: var(--s2); margin: 0; padding: 0; list-style: none; }
    .file { position: relative; display: inline-flex; align-items: center; gap: 6px; max-width: 240px; height: 40px; padding: 0 30px 0 10px; border: 1px solid var(--border); border-radius: var(--r); background: var(--surface-2); font-size: var(--fs-sm); color: var(--text); }
    .file .name { min-width: 0; color: var(--text-strong); }
    .file .why { flex: none; max-width: 120px; color: var(--muted); }
    .file .mark { flex: none; color: var(--muted); }
    .file.failed .mark, .file.failed .why { color: var(--danger); }
    /* Why it failed is read in full: a phone has no tooltip for the rest. */
    .file.failed { max-width: 100%; height: auto; min-height: 40px; padding-block: 6px; }
    .file.failed .why { flex: 0 1 auto; min-width: 0; max-width: none; white-space: normal; }
    .file.picture { width: 56px; height: 56px; padding: 0; overflow: hidden; background: repeating-conic-gradient(var(--surface-2) 0 25%, var(--surface) 0 50%) 0 0 / 12px 12px; }
    .file.picture img { display: block; width: 100%; height: 100%; object-fit: cover; }
    .file .spinner { flex: none; width: 12px; height: 12px; border: 2px solid var(--border-strong); border-top-color: var(--text-strong); border-radius: 50%; animation: spin 0.8s linear infinite; }
    .remove { position: absolute; top: 50%; right: 4px; transform: translateY(-50%); display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--muted); }
    .remove:hover { background: var(--surface-3); color: var(--text-strong); }
    .picture .remove { top: 3px; right: 3px; transform: none; background: rgb(0 0 0 / 55%); color: #fff; opacity: 0; transition: opacity var(--t-fast) var(--ease); }
    .picture:hover .remove, .picture .remove:focus-visible { opacity: 1; }
    .picture .remove:hover { background: rgb(0 0 0 / 75%); color: #fff; }
    @media (pointer: coarse) { .picture .remove { opacity: 1; } }
    .files-count { flex: none; display: inline-flex; align-items: center; gap: 3px; font-size: var(--fs-sm); color: var(--muted); font-variant-numeric: tabular-nums; }
    /* Dictation under way: a red dot, the time, how loud the microphone is, and what to do next. */
    .rec { display: flex; align-items: center; gap: 10px; margin-bottom: var(--s2); padding: 4px var(--s1) 4px var(--s3); border-radius: var(--r); background: var(--surface-2); font-size: var(--fs-ui); animation: rise var(--t) var(--ease-out); }
    .rec .dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--danger); animation: pulse 1.2s ease-in-out infinite; }
    .rec .time { flex: none; font-family: var(--mono); font-size: var(--fs-sm); color: var(--text-strong); font-variant-numeric: tabular-nums; }
    .rec .meter { flex: none; width: 48px; height: 4px; border-radius: 2px; background: var(--surface-3); overflow: hidden; }
    .rec .meter span { display: block; height: 100%; background: var(--danger); transform-origin: left; transition: transform 80ms linear; }
    .rec .said { color: var(--muted); min-height: 26px; display: inline-flex; align-items: center; }
    .rec .reading { flex: none; color: var(--accent); }
    .voice-on { flex: none; display: inline-flex; align-items: center; gap: 4px; padding: 2px 0; border: 0; background: none; font-family: var(--mono); font-size: var(--fs-sm); line-height: 1.5; color: var(--accent); white-space: nowrap; cursor: pointer; }
    .voice-on:hover { text-decoration: underline; text-underline-offset: 3px; }
    @media (pointer: coarse) { .voice-on { padding: 6px 0; } }
    .rec .spinner { flex: none; width: 12px; height: 12px; border: 2px solid var(--border-strong); border-top-color: var(--text-strong); border-radius: 50%; animation: spin 0.8s linear infinite; }
    @keyframes pulse { 50% { opacity: 0.35; } }
    @keyframes spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { .rec .dot, .rec .spinner, .file .spinner { animation: none; } }
    @media (pointer: coarse) { .send, .stop { width: 40px; height: 40px; } .stop { width: auto; } }
    /* The mode on its own line under the box, as in the terminal, so the box keeps its place as the mode changes. */
    .foot { display: flex; flex-direction: column; align-items: stretch; gap: var(--s1); padding: var(--s1) var(--s2) 0; }
    .line { display: flex; align-items: center; gap: var(--s3); min-width: 0; }
    /* What the chat runs on, at the line's end: a click opens the menu to change it. It stays whole; the mode's hint gives way. */
    .engine { flex: none; margin-left: auto; padding: 2px 0; border: 0; background: none; font-family: var(--mono); font-size: var(--fs-sm); line-height: 1.5; color: var(--muted); white-space: nowrap; cursor: pointer; transition: color var(--t-fast) var(--ease); }
    .engine.own { color: var(--text); }
    .engine .effort { color: var(--faint); }
    .engine:hover { color: var(--text-strong); text-decoration: underline; text-underline-offset: 3px; text-decoration-color: var(--border-strong); }
    @media (pointer: coarse) { .engine { padding: 6px 0; } }
    .tips { flex: 0 1 auto; min-width: 0; display: flex; flex-wrap: wrap; gap: var(--s4); font-size: var(--fs-xs); color: var(--faint); }
    /* The chat's branch, under the model; where the keys leave it no room, on a line of its own, and cut short only there. */
    .keys { flex-wrap: wrap; row-gap: var(--s1); }
    .branch { flex: 0 1 auto; min-width: 0; margin-left: auto; display: inline-flex; align-items: center; gap: 5px; font-family: var(--mono); font-size: var(--fs-sm); line-height: 1.5; color: var(--muted); }
    .branch app-icon { flex: none; color: var(--faint); }
    /* Claude Code's own colours for each mode: its dark theme as the terminal draws it, and its light theme. */
    .mode { --tone: var(--faint); flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; display: inline-block; padding: 2px 0; border: 0; background: none; font-family: var(--mono); font-size: var(--fs-sm); line-height: 1.5; color: var(--tone); white-space: nowrap; cursor: pointer; }
    .mode .hint { color: var(--faint); }
    .mode:hover .on { text-decoration: underline; text-underline-offset: 3px; text-decoration-color: color-mix(in srgb, var(--tone) 50%, transparent); }
    .mode[data-mode='acceptEdits'] { --tone: light-dark(#8700ff, #afafff); }
    .mode[data-mode='plan'] { --tone: light-dark(#006666, #5fafaf); }
    .mode[data-mode='auto'] { --tone: light-dark(#966c1e, #ffd700); }
    .mode[data-mode='bypassPermissions'] { --tone: light-dark(#ab2b3f, #ff6b80); }
    @media (pointer: coarse) { .mode { padding: 6px 0; } }
    .tips span { display: inline-flex; align-items: center; gap: 5px; }
    .queue { display: flex; flex-direction: column; gap: var(--s1); margin-bottom: var(--s2); }
    .queued { display: flex; align-items: center; gap: 10px; padding: 3px var(--s1) 3px var(--s3); border-radius: var(--r); background: var(--surface-2); border: 1px dashed var(--border-strong); font-size: var(--fs-ui); animation: rise var(--t) var(--ease-out); }
    .now { flex: none; }
    .tag { flex: none; font-size: var(--fs-xs); font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--accent); }
    .grow { flex: 1; min-width: 0; }
    .small-x { width: 26px; height: 26px; }
    .suggest { position: absolute; left: var(--s5); right: var(--s5); bottom: calc(100% + 6px); margin: 0; padding: var(--s1); list-style: none; max-height: 320px; overflow-y: auto; background: var(--surface); border-radius: var(--r-lg); box-shadow: var(--shadow-lg); z-index: 5; animation: rise var(--t) var(--ease-out); }
    @media (max-width: 640px) { .suggest { left: var(--s3); right: var(--s3); } }
    .suggest li { display: flex; gap: var(--s3); align-items: center; height: 34px; padding: 0 10px; border-radius: var(--r-sm); cursor: pointer; }
    .suggest li.active { background: var(--accent-soft); }
    .suggest li.active .cmd { color: var(--accent); }
    /* The way to the Skills page stays in sight under the list. */
    .suggest li.page { position: sticky; bottom: calc(-1 * var(--s1)); margin: var(--s1) calc(-1 * var(--s1)) calc(-1 * var(--s1)); padding: 0 calc(10px + var(--s1)); height: 38px; border-top: 1px solid var(--border); border-radius: 0 0 var(--r-lg) var(--r-lg); background: var(--surface); }
    .suggest li.page.active { background: var(--surface-2); }
    .suggest li.page .cmd { font-family: inherit; color: var(--text); }
    .suggest li.page app-icon { flex: none; color: var(--faint); }
    .cmd { font-family: var(--mono); font-size: var(--fs-ui); font-weight: 500; flex: none; color: var(--text-strong); }
    .desc { flex: 1; color: var(--muted); font-size: var(--fs-sm); min-width: 0; }
  `,
})
export class Composer {
  readonly chatId = input.required<string>();
  readonly busy = input(false);
  readonly queue = input<readonly string[]>([]);
  readonly placeholder = input('Message Claude');
  /** The chat's permission mode (`default`, `acceptEdits`, `plan`, …), once claude has said it. */
  readonly mode = input<string | null>(null);
  /** The model and effort the chat runs on, at the end of the line under the box. */
  readonly engine = input<Engine | null>(null);
  /** The branch of the chat's own worktree, under the model. */
  readonly branch = input<string | null>(null);
  /** The branch its work builds on, once it chose one: said where the branch is pointed at. */
  readonly base = input<string | null>(null);
  /** The chat's project: its name is among the words Whisper is told to expect. */
  readonly projectId = input<string | null>(null);
  /** Voice mode on this device: what is said is sent as heard, and the answers are read aloud. */
  readonly voiceMode = input(false);
  /** A message to send: its words, and the files attached to it. */
  readonly send = output<Outgoing>();
  /** A message said in voice mode, sent as it was heard. */
  readonly said = output<string>();
  /** The voice mode line clicked: voice mode off. */
  readonly voiceOff = output<void>();
  /** What went wrong with dictation, for the chat to show: the microphone refused, speech off on the Mac. */
  readonly failed = output<string>();
  readonly interrupt = output<void>();
  readonly unqueue = output<number>();
  /** Send now, or Enter in an empty box while messages wait: Claude stops, and what is queued goes to it at once. */
  readonly sendNow = output<void>();
  /** What the chat runs on, clicked: its menu opens there. What is in the box stays. */
  readonly pickEngine = output<HTMLElement>();
  /** Shift+Tab, or a click on the mode line: the next permission mode, as at the terminal. */
  readonly cycleMode = output<void>();

  private readonly api = inject(Api);
  private readonly router = inject(Router);
  protected readonly layout = inject(Layout);
  private readonly area = viewChild.required<ElementRef<HTMLTextAreaElement>>('area');
  private readonly picker = viewChild.required<ElementRef<HTMLInputElement>>('picker');
  protected readonly text = signal('');
  /** The files attached in the box, kept for the chat (`attachedKey`) once the hub has them. */
  protected readonly attached = signal<Attaching[]>([]);
  private attachKeys = 0;
  /** Whether a file is still on its way to the hub: the message waits for it. */
  protected readonly uploading = computed(() => this.attached().some((file) => file.name === null && file.error === null));
  /** Whether Send sends: words or a file kept, and no file still on its way. */
  protected readonly sendReady = computed(() => !this.uploading() && (this.text().trim() !== '' || this.attached().some((file) => file.name !== null)));
  /** The queued messages as the list above the box shows them: their words, and how many files they name. */
  protected readonly queued = computed(() =>
    this.queue().map((message) => {
      const { text, files } = splitAttached(message);
      return { text, files: files.length };
    }),
  );
  private readonly commands = signal<Command[]>([]);
  private commandsFor = '';
  protected readonly picked = signal(0);
  private readonly dismissed = signal(false);
  protected readonly speech = inject(Speech);
  protected readonly voice = inject(Voice);
  /** Whether the mic is offered: the Mac has speech, and this browser can record. */
  protected readonly canDictate = computed(() => this.speech.offered() && this.speech.supported);
  /** A recording that held no speech, said for a moment. */
  protected readonly unheard = signal(false);
  private unheardTimer: ReturnType<typeof setTimeout> | undefined;
  /** Where dictated words go: the caret's place in the box when dictation began, or none for the end. */
  private dictateAt: { start: number; end: number } | null = null;
  /** When Ctrl+M went down to start dictation; 0 once it is up again or was a stop. */
  private heldSince = 0;
  /** Counts cancels, so that a transcription that comes back after one is dropped. */
  private takes = 0;

  /**
   * While the box holds only `/word`, the commands that start with it, or else hold it, as the hub orders them (skills
   * first, each with its plain line), and last the way to the Skills page; after `/model ` or
   * `/effort `, the values that start with what follows, with or without their `claude-` (`op` finds Opus 5.6 too).
   */
  protected readonly suggestions = computed<Suggestion[]>(() => {
    if (this.dismissed()) return [];
    const setting = /^\/(model|effort)\s+(\S*)$/.exec(this.text());
    if (setting !== null) {
      const [, name = '', typed = ''] = setting;
      const query = typed.toLowerCase();
      return (VALUES[name] ?? [])
        .filter((option) => option.value.startsWith(query) || option.value.replace(/^claude-/, '').startsWith(query))
        .map((option) => ({ key: option.value, label: option.value, description: option.description, fill: `/${name} ${option.value}` }));
    }
    const match = /^\/(\S*)$/.exec(this.text());
    if (match === null) return [];
    const query = (match[1] ?? '').toLowerCase();
    const listed = this.commands()
      .filter((command) => !HIDDEN.has(command.name))
      .map((command) => (OWN[command.name] === undefined ? command : { ...command, description: OWN[command.name], when: undefined }));
    const missing = Object.entries(OWN)
      .filter(([name]) => !listed.some((command) => command.name === name))
      .map(([name, description]) => ({ name, description }));
    const shown = [...listed, ...missing];
    const starts = shown.filter((command) => command.name.toLowerCase().startsWith(query));
    const contains = shown.filter((command) => !command.name.toLowerCase().startsWith(query) && command.name.toLowerCase().includes(query));
    const found = [...starts, ...contains].map((command: Command) => ({ key: command.name, label: `/${command.name}`, description: command.when ?? command.description, fill: `/${command.name} ` }));
    return found.length === 0 ? [] : [...found, SKILLS_PAGE];
  });

  /** How many queued messages Send now takes while Claude works: those before a slash command, which keeps its turn. */
  protected readonly sendable = computed(() => {
    if (!this.busy()) return 0;
    const queue = this.queue();
    const command = queue.findIndex((message) => message.startsWith('/'));
    return command === -1 ? queue.length : command;
  });
  protected readonly nowLabel = computed(() => {
    const count = this.sendable();
    return count === 1 ? 'Send now' : count === this.queue().length ? 'Send all now' : `Send ${count} now`;
  });
  protected readonly nowTitle = computed(
    () => `Stop Claude and send ${this.sendable() === 1 ? 'it' : 'them'} now, as one message${this.layout.desktop() ? ' (Enter in an empty box)' : ''}`,
  );

  protected readonly shownMode = computed(() => {
    const id = this.mode();
    return id ? { id, ...(MODES[id] ?? { glyph: '⏵⏵', label: id }) } : null;
  });

  /** Whether the box takes the keyboard as its chat opens: not where another chat beside it has it. */
  readonly focused = input(true);

  constructor() {
    // Another chat: its own draft, and its own commands.
    effect(() => {
      const id = this.chatId();
      this.text.set(localStorage.getItem(draftKey(id)) ?? '');
      this.attached.set(keptFiles(id).map((file) => ({ ...file, key: ++this.attachKeys, error: null })));
      this.commands.set([]);
      this.commandsFor = '';
      queueMicrotask(() => {
        this.resize();
        if (!this.layout.desktop() || !this.focused()) return;
        // A draft goes on where it ends, as after "Ask about this" on the map.
        const area = this.area().nativeElement;
        area.focus();
        area.setSelectionRange(area.value.length, area.value.length);
      });
    });
    // Another width wraps the text otherwise.
    const destroyed = inject(DestroyRef);
    afterNextRender(() => {
      if (typeof ResizeObserver === 'undefined') return;
      let width = 0;
      const observer = new ResizeObserver(([entry]) => {
        const now = entry?.contentRect.width ?? 0;
        if (now === width) return;
        width = now;
        this.resize();
      });
      observer.observe(this.area().nativeElement);
      destroyed.onDestroy(() => observer.disconnect());
    });
  }

  focus(): void {
    this.area().nativeElement.focus();
  }

  /** Puts `text` in the box, such as `/model ` to pick a value for, with the caret at its end. */
  insert(text: string): void {
    const area = this.area().nativeElement;
    area.value = text;
    this.setText(text);
    area.focus();
    area.setSelectionRange(text.length, text.length);
  }

  protected onInput(): void {
    this.setText(this.area().nativeElement.value);
  }

  private setText(value: string): void {
    this.text.set(value);
    this.picked.set(0);
    this.dismissed.set(false);
    if (value === '') localStorage.removeItem(draftKey(this.chatId()));
    else localStorage.setItem(draftKey(this.chatId()), value);
    if (value.startsWith('/')) void this.loadCommands();
    this.resize();
  }

  private async loadCommands(): Promise<void> {
    const id = this.chatId();
    if (this.commandsFor === id && this.commands().length > 0) return;
    this.commandsFor = id;
    try {
      const commands = await this.api.commands(id);
      if (this.chatId() === id) this.commands.set(commands.map((command) => ({ ...command, name: command.name.replace(/^\//, '') })));
    } catch {
      this.commandsFor = '';
    }
  }

  /** Makes the box as high as its text. The page has the text only at its next render: it is put there first. */
  private resize(): void {
    const area = this.area().nativeElement;
    if (area.value !== this.text()) area.value = this.text();
    area.style.height = 'auto';
    area.style.height = `${area.scrollHeight}px`;
  }

  protected pick(suggestion: Suggestion): void {
    if (suggestion.page) {
      this.setText('');
      void this.router.navigate(['/skills']);
      return;
    }
    this.setText(suggestion.fill);
    // `/model ` and `/effort ` go on to list their values.
    if (!/^\/(model|effort) $/.test(suggestion.fill)) this.dismissed.set(true);
    this.area().nativeElement.focus();
  }

  protected clock(seconds: number): string {
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  }

  /** Whether dictation is under way, recording or transcribing: Esc is then its, not Claude's. */
  dictating(): boolean {
    return this.speech.state() !== 'idle';
  }

  /** The mic button: starts dictation, or stops it and puts what was said in the box. */
  protected toggleDictation(): void {
    if (this.speech.state() === 'recording') void this.finishDictation();
    else if (this.speech.state() === 'idle') void this.startDictation();
  }

  /**
   * Ctrl+M down. Held, dictation runs until the keys are let go (`dictateKeyUp`); tapped, until the next Ctrl+M or
   * Enter. Key repeats while it is held are ignored.
   */
  dictateKeyDown(event: KeyboardEvent): void {
    event.preventDefault();
    if (event.repeat || !this.canDictate()) return;
    if (this.speech.state() === 'recording') {
      this.heldSince = 0;
      void this.finishDictation();
    } else if (this.speech.state() === 'idle') {
      this.heldSince = performance.now();
      void this.startDictation();
    }
  }

  /** Ctrl or M let go: a Ctrl+M held past a tap ends its dictation. */
  dictateKeyUp(): void {
    if (this.heldSince === 0) return;
    const held = performance.now() - this.heldSince;
    this.heldSince = 0;
    if (held >= HOLD_MS && this.speech.state() === 'recording') void this.finishDictation();
  }

  cancelDictation(): void {
    this.takes++;
    this.heldSince = 0;
    this.speech.cancel();
  }

  private async startDictation(): Promise<void> {
    if (!this.canDictate() || this.speech.state() !== 'idle') return;
    const area = this.area().nativeElement;
    this.dictateAt = document.activeElement === area ? { start: area.selectionStart, end: area.selectionEnd } : null;
    this.unheard.set(false);
    // The answer being read stops, so that the microphone does not hear it; and the press lets the page speak later.
    this.voice.stop();
    if (this.voiceMode()) this.voice.prime();
    try {
      await this.speech.start(() => void this.finishDictation());
    } catch (error) {
      this.failed.emit((error as Error).message);
    }
  }

  private async finishDictation(): Promise<void> {
    if (this.speech.state() !== 'recording') return;
    const chat = this.chatId();
    const take = this.takes;
    let said: string;
    try {
      said = await this.speech.stop(this.projectId());
    } catch (error) {
      if (take === this.takes) this.failed.emit((error as Error).message);
      return;
    }
    if (take !== this.takes) return;
    if (said === '') {
      this.unheard.set(true);
      clearTimeout(this.unheardTimer);
      this.unheardTimer = setTimeout(() => this.unheard.set(false), 3000);
      return;
    }
    if (this.voiceMode() && this.chatId() === chat) {
      this.said.emit(said);
      return;
    }
    if (this.chatId() !== chat) {
      // Another chat was opened meanwhile: the words go into the draft of the chat they were said in.
      localStorage.setItem(draftKey(chat), placeText(localStorage.getItem(draftKey(chat)) ?? '', said, null).value);
      return;
    }
    const area = this.area().nativeElement;
    const placed = placeText(this.text(), said, this.dictateAt);
    this.dictateAt = null;
    area.value = placed.value;
    this.setText(placed.value);
    // On a phone the keyboard stays down: the next tap is Send, or the mic again.
    if (this.layout.desktop()) area.focus();
    area.setSelectionRange(placed.caret, placed.caret);
  }

  protected onKey(event: KeyboardEvent): void {
    // While dictating, Enter puts what was said in the box and Esc drops it (neither sends nor stops Claude).
    if (this.dictating() && (event.key === 'Escape' || (event.key === 'Enter' && !event.isComposing))) {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') this.cancelDictation();
      else void this.finishDictation();
      return;
    }
    // Shift+Tab steps through the permission modes, as at the terminal, rather than moving the focus back.
    if (event.key === 'Tab' && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing) {
      event.preventDefault();
      this.cycleMode.emit();
      return;
    }
    const suggestions = this.suggestions();
    if (suggestions.length > 0) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        this.picked.set((this.picked() + step + suggestions.length) % suggestions.length);
        return;
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
        const suggestion = suggestions[this.picked()];
        // Enter on a command (or value) typed out in full sends it; otherwise it completes it first.
        if (suggestion !== undefined && (event.key === 'Tab' || this.text() !== suggestion.fill.trimEnd())) {
          event.preventDefault();
          this.pick(suggestion);
          return;
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.dismissed.set(true);
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && (this.layout.desktop() || event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      this.submit();
    }
  }

  protected submit(): void {
    if (this.uploading()) return;
    const text = this.text().trim();
    const files = this.attached().flatMap((file) => (file.name === null ? [] : [file.name]));
    if (!text && files.length === 0) {
      // Send now, as Ctrl+X Ctrl+S does at the terminal.
      if (this.sendable() > 0) this.sendNow.emit();
      return;
    }
    if (files.length > 0 && text.startsWith('/')) {
      this.failed.emit('Files go with a message, not with a command.');
      return;
    }
    this.send.emit({ text, files });
    this.setText('');
    this.attached.set([]);
    keepFiles(this.chatId(), []);
  }

  /**
   * Attaches files to the message in the box (picked, pasted or dropped): each goes to the hub at once, where the chat's
   * Claude may read it, and the message names it when it is sent. At most `ATTACHMENTS`, each up to `ATTACHMENT_LIMIT`.
   */
  attach(files: Iterable<File>): void {
    const chat = this.chatId();
    for (const file of files) {
      if (this.attached().length >= ATTACHMENTS) {
        this.failed.emit(`At most ${ATTACHMENTS} files go with one message.`);
        return;
      }
      const label = file.name || 'file';
      const entry: Attaching = { key: ++this.attachKeys, label, size: file.size, name: null, image: false, error: null };
      if (file.size === 0) entry.error = 'Empty';
      else if (file.size > ATTACHMENT_LIMIT) entry.error = `Too large: ${ATTACHMENT_LIMIT / 1024 / 1024} MB at most`;
      this.attached.update((list) => [...list, entry]);
      if (entry.error !== null) continue;
      // An iPhone's own photo goes as a JPEG, which Claude can read.
      readable(file).then((sent) => this.api.attach(chat, sent, sent.name || label)).then(
        (kept) => this.attachedNow(chat, entry, kept),
        (error: unknown) => this.attachedNow(chat, entry, null, (error as Error).message),
      );
    }
  }

  /** A file the hub kept, or refused: in the box if the chat is still open, else kept for the chat it was attached in. */
  private attachedNow(chat: string, entry: Attaching, kept: Attached | null, error = 'Not uploaded'): void {
    if (this.chatId() !== chat) {
      if (kept !== null) keepFiles(chat, [...keptFiles(chat), { name: kept.name, label: entry.label, size: kept.size, image: kept.image !== null }]);
      return;
    }
    const done: Partial<Attaching> = kept === null ? { error } : { name: kept.name, size: kept.size, image: kept.image !== null };
    this.attached.update((list) =>
      list.some((file) => file.key === entry.key)
        ? list.map((file) => (file.key === entry.key ? { ...file, ...done } : file))
        : // Attached before the chat was left and opened again: it comes back to the box once kept.
          kept === null
          ? list
          : [...list, { ...entry, ...done }],
    );
    this.keepAttached();
  }

  /** Takes a file out of the box; the hub keeps it a while, unnamed. */
  protected detach(key: number): void {
    this.attached.update((list) => list.filter((file) => file.key !== key));
    this.keepAttached();
    this.area().nativeElement.focus();
  }

  private keepAttached(): void {
    keepFiles(
      this.chatId(),
      this.attached().flatMap((file) => (file.name === null ? [] : [{ name: file.name, label: file.label, size: file.size, image: file.image }])),
    );
  }

  /** The files picked with the paperclip. */
  protected filesPicked(): void {
    const picker = this.picker().nativeElement;
    this.attach(Array.from(picker.files ?? []));
    picker.value = '';
    if (this.layout.desktop()) this.area().nativeElement.focus();
  }

  /**
   * A paste of files (a screenshot, files copied in Finder or Explorer) attaches them. A paste with text in it stays
   * text, as it is: an office program puts a picture of what was copied beside its text.
   */
  protected onPaste(event: ClipboardEvent): void {
    const data = event.clipboardData;
    if (data === null || data.files.length === 0 || data.types.includes('text/plain')) return;
    event.preventDefault();
    this.attach(Array.from(data.files));
  }

  protected fileUrl(name: string): string {
    return this.api.attachedUrl(this.chatId(), name);
  }

  protected size(bytes: number): string {
    return fileSize(bytes);
  }
}

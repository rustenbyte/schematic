import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, input, output, signal } from '@angular/core';
import type { Item, Question } from '../chat-model';
import { Icon } from '../icon';
import { isWriting } from '../keys';

type QuestionItem = Extract<Item, { kind: 'question' }>;

/** What is chosen for one question so far: options by index, and the person's own words (null: none). */
export type Choice = { picked: readonly number[]; other: string | null };

const NONE: Choice = { picked: [], other: null };

/** One answer as Claude reads it: the option's label, the labels chosen joined, or the person's own words; '' for none. */
export function answerOf(question: Question, choice: Choice): string {
  const own = choice.other?.trim() ?? '';
  if (question.free !== null) return own;
  const labels = question.options.filter((_, index) => choice.picked.includes(index)).map((option) => option.label);
  if (!question.multiSelect) return labels[0] ?? own;
  return [...labels, ...(own ? [own] : [])].join(', ');
}

/** One line of an option's description: what speaks for it (`pro`), against it (`con`), or plain words (`null`). */
export type Consideration = { sign: 'pro' | 'con' | null; text: string };

/**
 * An option's description, line by line, as Claude is asked to write it: `+ ` and a pro, `- ` (or `−`, `–`) and a con,
 * anything else plain words. A sign needs the space after it, so that "-1" or "+50%" stay words.
 */
export function considerationsOf(description: string): Consideration[] {
  return description
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => {
      const signed = /^([+\-−–])\s+(\S.*)$/u.exec(line);
      if (signed === null) return { sign: null, text: line };
      return { sign: signed[1] === '+' ? 'pro' : 'con', text: signed[2] };
    });
}

/** Picks an option: the only one of a single choice, or one more (or one less) of several. */
export function pickOption(question: Question, choice: Choice, index: number): Choice {
  if (!question.multiSelect) return { picked: [index], other: null };
  const picked = choice.picked.includes(index) ? choice.picked.filter((at) => at !== index) : [...choice.picked, index];
  return { ...choice, picked };
}

/** Types the person's own answer: of a single choice it is the answer, so no option stays picked. */
export function typeOther(question: Question, choice: Choice, text: string): Choice {
  const other = text === '' ? null : text;
  return question.multiSelect ? { ...choice, other } : { picked: other === null ? choice.picked : [], other };
}

/**
 * Claude's questions (AskUserQuestion), as the terminal's dialog asks them: an option to pick for each, several where
 * it says so, or the person's own words. Open, it is a form whose answers go to Claude (the dialog in the terminal
 * closes); otherwise it shows what was answered, or that the terminal is where to answer.
 *
 * With `keys`, digits pick an option of the question in focus (the last one past them is Other), and Enter sends.
 */
@Component({
  selector: 'app-question',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onKey($event)' },
  template: `
    @if (item().ask === 'open') {
      <div class="card" role="group" [attr.aria-label]="title()">
        <div class="head">
          <span class="tile"><app-icon name="question" [size]="15" /></span>
          <span class="grow">
            <span class="title">{{ title() }}</span>
            <span class="desc">The terminal asks too: whichever is answered first counts.</span>
          </span>
        </div>
        @for (question of item().questions; track $index; let i = $index) {
          <fieldset class="question" [class.current]="keys() && many() && i === current()" (focusin)="current.set(i)" (pointerdown)="current.set(i)">
            <legend>
              @if (question.header) {
                <span class="chip">{{ question.header }}</span>
              }
              <span class="text">{{ question.question }}</span>
            </legend>
            @if (question.description) {
              <p class="help">{{ question.description }}</p>
            }
            @if (question.free) {
              <div class="free">
                <input
                  class="field"
                  [attr.data-other]="i"
                  [type]="question.free === 'number' ? 'number' : 'text'"
                  [attr.min]="question.min ?? null"
                  [attr.max]="question.max ?? null"
                  [attr.step]="question.step ?? null"
                  [placeholder]="question.placeholder || (question.free === 'number' ? 'A number' : 'Your answer')"
                  [value]="choices()[i].other ?? ''"
                  (input)="type(i, $event)"
                  [attr.aria-label]="question.question"
                />
                @if (question.unit) {
                  <span class="unit">{{ question.unit }}</span>
                }
              </div>
            } @else {
              <div class="options" [attr.role]="question.multiSelect ? 'group' : 'radiogroup'" [attr.aria-label]="question.question">
                @for (option of question.options; track $index; let j = $index) {
                  <button
                    type="button"
                    class="option"
                    [class.on]="choices()[i].picked.includes(j)"
                    [attr.role]="question.multiSelect ? 'checkbox' : 'radio'"
                    [attr.aria-checked]="choices()[i].picked.includes(j)"
                    (click)="pick(i, j)"
                  >
                    <span class="mark" [class.box]="question.multiSelect">
                      @if (choices()[i].picked.includes(j)) {
                        <app-icon name="check" [size]="11" [stroke]="3" />
                      }
                    </span>
                    <span class="words">
                      <span class="label">{{ option.label }}</span>
                      @if (weighed()[i][j]; as lines) {
                        @if (lines.length) {
                          <span class="about">
                            @for (line of lines; track $index) {
                              <span class="line" [class.pro]="line.sign === 'pro'" [class.con]="line.sign === 'con'">
                                @if (line.sign) {
                                  <app-icon [name]="line.sign === 'pro' ? 'plus' : 'minus'" [size]="11" [stroke]="2.6" />
                                  <span class="sr">{{ line.sign === 'pro' ? 'For: ' : 'Against: ' }}</span>
                                }
                                <span>{{ line.text }}</span>
                              </span>
                            }
                          </span>
                        }
                      }
                    </span>
                    @if (keys() && i === current()) {
                      <kbd>{{ j + 1 }}</kbd>
                    }
                  </button>
                }
                <label class="option other" [class.on]="choices()[i].other !== null">
                  <span class="mark" [class.box]="question.multiSelect">
                    @if (choices()[i].other !== null) {
                      <app-icon name="check" [size]="11" [stroke]="3" />
                    }
                  </span>
                  <input
                    class="own"
                    [attr.data-other]="i"
                    [placeholder]="question.multiSelect ? 'Something else too' : 'Something else'"
                    [value]="choices()[i].other ?? ''"
                    (input)="type(i, $event)"
                    [attr.aria-label]="'Your own answer to: ' + question.question"
                  />
                  @if (keys() && i === current() && question.options.length < 9) {
                    <kbd>{{ question.options.length + 1 }}</kbd>
                  }
                </label>
              </div>
              @if (preview(i); as shown) {
                <pre class="preview">{{ shown }}</pre>
              }
            }
          </fieldset>
        }
        <div class="buttons">
          <button class="btn primary" type="button" (click)="send()" [disabled]="!complete() || sending()">
            {{ many() ? 'Send answers' : 'Send answer' }}
            @if (keys()) {
              <kbd>↵</kbd>
            }
          </button>
          <button class="btn ghost" type="button" (click)="decline()" [disabled]="sending()">Decline</button>
          @if (left(); as n) {
            <span class="left">{{ n === 1 ? 'One question' : n + ' questions' }} left</span>
          }
        </div>
        @if (error()) {
          <p class="error" role="alert"><app-icon name="alert" [size]="13" /> Couldn't answer: {{ error() }}</p>
        }
      </div>
    } @else {
      <div class="settled" [class.declined]="outcome().declined" [class.waiting]="outcome().waiting" role="group" [attr.aria-label]="outcome().label">
        <div class="said-line">
          <app-icon [name]="outcome().icon" [size]="14" />
          <span>{{ outcome().label }}</span>
          @if (outcome().waiting) {
            <button class="btn small" type="button" (click)="openConsole.emit()"><app-icon name="terminal" [size]="13" /> Open Console</button>
          }
        </div>
        @for (question of item().questions; track $index; let i = $index) {
          <div class="pair">
            <div class="asked">
              @if (question.header) {
                <span class="chip">{{ question.header }}</span>
              }
              {{ question.question }}
            </div>
            @if (outcome().waiting) {
              @if (question.options.length) {
                <ul class="listed">
                  @for (option of question.options; track $index) {
                    <li>{{ option.label }}</li>
                  }
                </ul>
              }
            } @else if (item().answers?.[i]; as answer) {
              <div class="answer">{{ answer }}</div>
            }
          </div>
        }
        @if (item().done && item().answers === null && item().text) {
          <div class="told">{{ item().text }}</div>
        }
      </div>
    }
  `,
  styles: `
    :host { display: block; }
    .card { border: 1px solid var(--border-strong); border-radius: var(--r-lg); padding: var(--s4); background: var(--surface); font-size: var(--fs-md); line-height: 1.5; box-shadow: var(--shadow-sm); animation: rise var(--t) var(--ease-out); }
    .head { display: flex; align-items: flex-start; gap: var(--s3); }
    .tile { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 30px; height: 30px; border-radius: var(--r); background: var(--surface-2); border: 1px solid var(--border); color: var(--waiting); }
    .grow { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: center; min-height: 30px; }
    .title { color: var(--text-strong); font-weight: 600; }
    .desc { font-size: var(--fs-ui); color: var(--muted); }
    .question { margin: var(--s4) 0 0; padding: 0; border: 0; min-width: 0; }
    legend { display: block; padding: 0; margin-bottom: var(--s2); color: var(--text-strong); font-weight: 500; overflow-wrap: anywhere; white-space: pre-wrap; }
    .chip { display: inline-block; margin-right: var(--s2); padding: 0 7px; border-radius: 999px; border: 1px solid var(--border-strong); background: var(--surface-2); color: var(--muted); font-size: var(--fs-xs); font-weight: 500; line-height: 18px; vertical-align: 1px; white-space: nowrap; }
    .help { margin: calc(var(--s1) * -1) 0 var(--s2); font-size: var(--fs-ui); color: var(--muted); }
    .options { display: flex; flex-direction: column; gap: 6px; }
    .option { display: flex; align-items: flex-start; gap: 10px; width: 100%; padding: 8px var(--s3); border: 1px solid var(--border); border-radius: var(--r); background: var(--surface); color: var(--text); text-align: left; font-size: var(--fs-ui); line-height: 1.45; cursor: pointer; transition: border-color var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease); }
    .option:hover { border-color: var(--border-strong); background: var(--surface-2); }
    .option.on { border-color: var(--accent); background: var(--accent-soft); }
    .option:focus-visible, .option:focus-within { outline: none; border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
    .mark { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 16px; height: 16px; margin-top: 1px; border-radius: 50%; border: 1.5px solid var(--border-strong); background: var(--surface); color: var(--accent-text); }
    .mark.box { border-radius: 4px; }
    .on .mark { border-color: var(--accent); background: var(--accent); }
    .words { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
    .label { color: var(--text-strong); font-weight: 500; overflow-wrap: anywhere; }
    .about { display: flex; flex-direction: column; gap: 1px; color: var(--muted); font-size: var(--fs-sm); overflow-wrap: anywhere; }
    .line { display: flex; align-items: flex-start; gap: 5px; min-width: 0; }
    .line > span:last-child { min-width: 0; }
    .line app-icon { flex: none; margin-top: 3px; }
    .pro app-icon { color: var(--added); }
    .con app-icon { color: var(--removed); }
    .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    .option kbd { flex: none; margin-top: 1px; }
    .other { align-items: center; cursor: text; }
    .own { flex: 1; min-width: 0; height: 22px; padding: 0; border: 0; background: transparent; color: var(--text-strong); font: inherit; outline: none; }
    .own::placeholder { color: var(--faint); }
    .free { display: flex; align-items: center; gap: var(--s2); }
    .field { flex: 1; min-width: 0; max-width: 420px; height: 34px; padding: 0 10px; border: 1px solid var(--border-strong); border-radius: var(--r); background: var(--surface); color: var(--text-strong); font: inherit; font-size: var(--fs-ui); outline: none; }
    .field:focus { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
    .unit { color: var(--muted); font-size: var(--fs-ui); }
    .preview { margin: var(--s2) 0 0; max-height: 260px; overflow: auto; padding: 10px var(--s3); border: 1px solid var(--border); border-radius: var(--r); background: var(--code-bg); font-size: var(--fs-sm); line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; }
    .buttons { display: flex; flex-wrap: wrap; gap: var(--s2); margin-top: var(--s4); align-items: center; }
    .left { font-size: var(--fs-sm); color: var(--faint); }
    .error { display: flex; align-items: center; gap: 6px; margin: var(--s2) 0 0; font-size: var(--fs-sm); color: var(--danger); }
    .settled { display: flex; flex-direction: column; gap: var(--s2); padding: var(--s3); border: 1px solid var(--border); border-radius: var(--r-lg); background: var(--surface); font-size: var(--fs-ui); line-height: 1.5; }
    .settled.waiting { border-color: var(--border-strong); }
    .said-line { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; color: var(--muted); font-size: var(--fs-sm); }
    .said-line app-icon { color: var(--idle); }
    .waiting .said-line, .waiting .said-line app-icon { color: var(--waiting); }
    .declined .said-line app-icon { color: var(--faint); }
    .said-line .btn { margin-left: auto; }
    .pair { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .asked { color: var(--text); overflow-wrap: anywhere; white-space: pre-wrap; }
    .declined .asked { color: var(--muted); }
    .answer { align-self: flex-start; max-width: 100%; padding: 2px 10px; border-radius: var(--r); background: var(--accent-soft); color: var(--text-strong); font-weight: 500; overflow-wrap: anywhere; white-space: pre-wrap; }
    .listed { margin: 0; padding-left: var(--s5); color: var(--muted); }
    .told { color: var(--muted); font-size: var(--fs-sm); white-space: pre-wrap; overflow-wrap: anywhere; }
  `,
})
export class QuestionCard {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly item = input.required<QuestionItem>();
  /** Whether digits and Enter answer it: the newest open request, on a keyboard. */
  readonly keys = input(false);
  /** Why the last answer did not go through, from the page. */
  readonly error = input('');
  /** The answers, one per question, or a decline (`allow: false`). */
  readonly answer = output<{ allow: boolean; answers?: string[] }>();
  readonly openConsole = output<void>();

  /** What is chosen so far, per question: kept per request, so a new one starts empty. */
  private readonly chosen = signal<{ askId: string | null; choices: readonly Choice[] }>({ askId: null, choices: [] });
  protected readonly choices = computed<readonly Choice[]>(() => {
    const { askId, choices } = this.chosen();
    const item = this.item();
    return item.questions.map((_, index) => (askId === item.askId ? choices[index] : undefined) ?? NONE);
  });
  /** The question that digits answer. */
  protected readonly current = signal(0);
  protected readonly sending = signal(false);

  /** Each option's description as its pros, cons and words, per question. */
  protected readonly weighed = computed(() => this.item().questions.map((question) => question.options.map((option) => considerationsOf(option.description))));
  protected readonly many = computed(() => this.item().questions.length > 1);
  protected readonly title = computed(() => (this.many() ? `Claude has ${this.item().questions.length} questions for you` : 'Claude asks you'));
  protected readonly answers = computed(() => this.item().questions.map((question, index) => answerOf(question, this.choices()[index] ?? NONE)));
  protected readonly complete = computed(() => this.answers().length > 0 && this.answers().every((answer) => answer !== ''));
  protected readonly left = computed(() => (this.many() ? this.answers().filter((answer) => answer === '').length : 0));

  /** How a request no longer open here ended, or why the terminal is where to answer it. */
  protected readonly outcome = computed(() => {
    const { ask, done, failed, auto } = this.item();
    if (ask === 'denied') return { label: 'You declined to answer', icon: 'x-circle' as const, declined: true, waiting: false };
    if (ask === 'allowed') return { label: auto ? 'Chosen for the chain: the recommended option' : 'You answered', icon: 'check-circle' as const, declined: false, waiting: false };
    if (done) {
      return failed
        ? { label: 'Not answered', icon: 'x-circle' as const, declined: true, waiting: false }
        : { label: 'Answered in the terminal', icon: 'check-circle' as const, declined: false, waiting: false };
    }
    if (ask === 'closed') return { label: 'Answered in the terminal', icon: 'check-circle' as const, declined: false, waiting: false };
    if (ask === 'ended') return { label: 'Ended without an answer', icon: 'x-circle' as const, declined: true, waiting: false };
    const label =
      ask === 'expired' ? 'No answer here in time: Claude waits for it in the terminal' : ask === 'left' ? 'The app restarted: Claude asks in the terminal' : 'Claude asks in the terminal';
    return { label, icon: 'question' as const, declined: false, waiting: true };
  });

  /** The preview of the option picked, for options that come with one (a mockup, a snippet). */
  protected preview(index: number): string {
    const question = this.item().questions[index];
    const picked = this.choices()[index]?.picked ?? [];
    return question?.options[picked.at(-1) ?? -1]?.preview ?? '';
  }

  private set(index: number, choice: Choice): void {
    const choices = [...this.choices()];
    choices[index] = choice;
    this.chosen.set({ askId: this.item().askId, choices });
  }

  protected pick(index: number, option: number): void {
    const question = this.item().questions[index];
    if (question === undefined) return;
    this.set(index, pickOption(question, this.choices()[index] ?? NONE, option));
    this.current.set(index);
    // One pick answers a single choice: the next question unanswered is the one the keys go to.
    if (!question.multiSelect) this.current.set(this.nextOpen(index));
  }

  protected type(index: number, event: Event): void {
    const question = this.item().questions[index];
    if (question === undefined) return;
    this.set(index, typeOther(question, this.choices()[index] ?? NONE, (event.target as HTMLInputElement).value));
  }

  /** The first question after `index` still without an answer; `index` itself where there is none. */
  private nextOpen(index: number): number {
    const answers = this.answers();
    const next = answers.findIndex((answer, at) => at > index && answer === '');
    return next === -1 ? index : next;
  }

  protected send(): void {
    if (!this.complete() || this.sending()) return;
    this.lock();
    this.answer.emit({ allow: true, answers: this.answers() });
  }

  protected decline(): void {
    if (this.sending()) return;
    this.lock();
    this.answer.emit({ allow: false });
  }

  /** No second answer while the first is on its way; one that failed (the error shows) may be sent again. */
  private lock(): void {
    this.sending.set(true);
    setTimeout(() => this.sending.set(false), 3000);
  }

  private focusOwn(index: number): void {
    this.host.nativeElement.querySelector<HTMLInputElement>(`[data-other="${index}"]`)?.focus();
  }

  protected onKey(event: KeyboardEvent): void {
    if (!this.keys() || this.item().ask !== 'open' || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target;
    if (isWriting(target)) {
      // In its own boxes Enter sends, or goes on to the question still open; elsewhere (what the composer holds) it is
      // not ours. An empty composer is not being written in: digits pick an option from it.
      if (!(target instanceof HTMLElement) || !this.host.nativeElement.contains(target)) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        if (this.complete()) this.send();
        else this.current.set(this.nextOpen(this.current()));
      } else if (event.key === 'Escape') {
        target.blur();
      }
      return;
    }
    const questions = this.item().questions;
    const question = questions[this.current()];
    if (question === undefined) return;
    if (/^[1-9]$/.test(event.key)) {
      const number = Number(event.key);
      event.preventDefault();
      if (question.free !== null || number === question.options.length + 1) this.focusOwn(this.current());
      else if (number <= question.options.length) this.pick(this.current(), number - 1);
      return;
    }
    // Enter on a button presses that button.
    if (event.key === 'Enter' && !(target instanceof HTMLButtonElement || target instanceof HTMLAnchorElement)) {
      event.preventDefault();
      if (this.complete()) this.send();
      else this.current.set(this.nextOpen(this.current()));
    }
  }
}

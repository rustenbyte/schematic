import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { Api } from '../api';
import { Icon } from '../icon';

/** What a starting claude's terminal shows, before the plugin connects. */
export type TerminalState =
  | { kind: 'trust'; choice: 'yes' | 'no' | null }
  | { kind: 'exited'; code: number; reason: string }
  | { kind: 'screen'; lines: string[] };

/** Box-drawing rules: 120 characters with nowhere to wrap. */
const RULE = /^[─━═╌┄—_\-\s]+$/;
/** Keys pressed after claude exited, echoed by the shell (`^[[B`). */
const ECHO = /^(\^\[\[?[0-9;]*[A-Za-z~]?)+$/;
/** The launcher's own last words when claude fails. */
const EXITED = /^claude exited with code (\d+)$/;

function lastIndex(lines: readonly string[], test: (line: string) => boolean, before = lines.length): number {
  for (let i = before - 1; i >= 0; i--) if (test(lines[i])) return i;
  return -1;
}

/** Reads the terminal text: Claude Code's folder trust question, claude having exited, or anything else. */
export function readTerminal(text: string): TerminalState {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !RULE.test(line) && !ECHO.test(line));
  const exit = lastIndex(lines, (line) => EXITED.test(line));
  if (exit >= 0) {
    const code = Number(EXITED.exec(lines[exit])![1]);
    // What claude said on its way out: the lines after the question it showed, at most three.
    const asked = lastIndex(lines, (line) => /enter to confirm|esc to cancel/i.test(line), exit);
    return { kind: 'exited', code, reason: lines.slice(Math.max(asked + 1, exit - 3), exit).join(' ') };
  }
  if (lines.some((line) => /trust this folder/i.test(line))) {
    const cursor = lines.find((line) => line.startsWith('❯'));
    const choice = cursor === undefined ? null : /\byes\b/i.test(cursor) ? 'yes' : /\bno\b/i.test(cursor) ? 'no' : null;
    return { kind: 'trust', choice };
  }
  return { kind: 'screen', lines };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A claude that hasn't connected yet, from what its terminal shows: Claude Code's one-time folder trust question with
 * a button to answer it, claude having exited (start it again), or the screen itself.
 */
@Component({
  selector: 'app-terminal-wait',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @switch (state().kind) {
      @case ('trust') {
        <div class="card" role="group" aria-labelledby="trust-title">
          <div class="head">
            <span class="tile"><app-icon name="shield" [size]="15" /></span>
            <span class="grow">
              <span class="title" id="trust-title">Claude Code asks whether you trust this folder</span>
              <span class="desc">It asks once per folder, and the chat starts after you answer.</span>
            </span>
          </div>
          <div class="path">{{ folder() }}</div>
          <p class="note">Claude will be able to read, edit and run the files in it. Trust only your own code or code you know.</p>
          <div class="buttons">
            <button class="btn primary" (click)="trust()" [disabled]="busy()">
              @if (busy()) {
                <span class="spin" aria-hidden="true"></span> Answering…
              } @else {
                <app-icon name="check" [size]="14" [stroke]="2.2" /> Trust this folder
              }
            </button>
            <button class="btn ghost" (click)="openConsole.emit()"><app-icon name="terminal" [size]="13" /> Answer in the Console</button>
          </div>
        </div>
      }
      @case ('exited') {
        <div class="card failed" role="alert">
          <div class="head">
            <span class="tile"><app-icon name="x-circle" [size]="15" /></span>
            <span class="grow">
              <span class="title">Claude exited before the chat could start</span>
              <span class="desc">{{ reason() || 'Its terminal says it exited with code ' + code() + '.' }}</span>
            </span>
          </div>
          <div class="buttons">
            <button class="btn primary" (click)="restart()" [disabled]="busy()"><app-icon name="play" [size]="12" /> Start again</button>
            <button class="btn ghost" (click)="openConsole.emit()"><app-icon name="terminal" [size]="13" /> Open Console</button>
          </div>
        </div>
      }
      @case ('screen') {
        <div class="card" role="status">
          <div class="head">
            <span class="tile"><app-icon name="terminal" [size]="15" /></span>
            <span class="grow">
              <span class="title">Claude is starting and waits in its terminal</span>
              <span class="desc">The chat connects once that is answered.</span>
            </span>
          </div>
          <pre class="screen">{{ screen() }}</pre>
          <div class="buttons">
            <button class="btn" (click)="openConsole.emit()"><app-icon name="terminal" [size]="13" /> Open Console</button>
          </div>
        </div>
      }
    }
  `,
  styles: `
    .card { border: 1px solid var(--waiting-line); border-radius: var(--r-lg); padding: var(--s4); background: linear-gradient(180deg, var(--waiting-soft), transparent 140%), var(--surface); font-size: var(--fs-md); line-height: 1.5; box-shadow: 0 0 0 4px var(--waiting-soft); animation: rise var(--t) var(--ease-out); min-width: 0; }
    .card.failed { border-color: color-mix(in srgb, var(--danger) 35%, transparent); background: linear-gradient(180deg, var(--danger-soft), transparent 140%), var(--surface); box-shadow: 0 0 0 4px var(--danger-soft); }
    .head { display: flex; align-items: flex-start; gap: var(--s3); }
    .tile { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 30px; height: 30px; border-radius: var(--r); background: var(--waiting-soft); border: 1px solid var(--waiting-line); color: var(--waiting); }
    .failed .tile { background: var(--danger-soft); border-color: color-mix(in srgb, var(--danger) 35%, transparent); color: var(--danger); }
    .grow { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: center; min-height: 30px; }
    .title { color: var(--text-strong); font-weight: 600; }
    .desc { font-size: var(--fs-ui); color: var(--muted); overflow-wrap: anywhere; }
    .path { margin-top: var(--s3); font: var(--fs-ui)/1.55 var(--mono); background: var(--code-bg); padding: 8px var(--s3); border-radius: var(--r); border: 1px solid var(--border); color: var(--text-strong); overflow-wrap: anywhere; }
    .note { margin: var(--s2) 0 0; font-size: var(--fs-sm); color: var(--muted); }
    .screen { margin: var(--s3) 0 0; max-height: 11.5em; overflow: auto; font: var(--fs-xs)/1.55 var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; background: var(--screen-bg); color: var(--screen-text); padding: 10px var(--s3); border-radius: var(--r); border: 1px solid var(--border); }
    .buttons { display: flex; flex-wrap: wrap; gap: var(--s2); margin-top: var(--s4); align-items: center; }
    .spin { width: 12px; height: 12px; border-radius: 50%; border: 2px solid color-mix(in srgb, currentColor 30%, transparent); border-top-color: currentColor; animation: spin 0.7s linear infinite; }
  `,
})
export class TerminalWait {
  private readonly api = inject(Api);
  readonly chatId = input.required<string>();
  /** The project folder claude runs in: the one it asks about. */
  readonly folder = input.required<string>();
  /** The bottom of the terminal, as the hub last read it. */
  readonly hint = input.required<string>();
  readonly openConsole = output<void>();
  readonly failed = output<string>();
  protected readonly busy = signal(false);
  protected readonly state = computed(() => readTerminal(this.hint()));
  protected readonly reason = computed(() => {
    const state = this.state();
    return state.kind === 'exited' ? state.reason : '';
  });
  protected readonly code = computed(() => {
    const state = this.state();
    return state.kind === 'exited' ? state.code : 0;
  });
  protected readonly screen = computed(() => {
    const state = this.state();
    return state.kind === 'screen' ? state.lines.join('\n') : '';
  });

  /**
   * Answers Yes. "No, exit" comes first and has the cursor, so Enter alone would refuse: read the live screen, move to
   * Yes, read it again, and press Enter only with the cursor on Yes. Anything unexpected leaves it to the Console.
   */
  protected async trust(): Promise<void> {
    const id = this.chatId();
    this.busy.set(true);
    try {
      let now = readTerminal((await this.api.screen(id)).text);
      if (now.kind === 'trust' && now.choice === 'no') {
        await this.api.keys(id, ['Down']);
        await pause(300);
        now = readTerminal((await this.api.screen(id)).text);
      }
      if (now.kind === 'trust' && now.choice === 'yes') {
        await this.api.keys(id, ['Enter']);
      } else {
        this.failed.emit('The terminal no longer shows the question as expected. Answer it in the Console.');
        this.openConsole.emit();
      }
    } catch (error) {
      this.failed.emit((error as Error).message);
    } finally {
      this.busy.set(false);
    }
  }

  /** claude is gone and its terminal only waits: close it and start over. */
  protected async restart(): Promise<void> {
    const id = this.chatId();
    this.busy.set(true);
    try {
      await this.api.stop(id);
      await this.api.start(id);
    } catch (error) {
      this.failed.emit((error as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
}

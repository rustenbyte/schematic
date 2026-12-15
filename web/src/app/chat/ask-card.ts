import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { toolSummary, type Hunk, type Item } from '../chat-model';
import { Diff } from '../diff';
import { Icon } from '../icon';

type AskItem = Extract<Item, { kind: 'ask' }>;

const STATE_LABEL = {
  open: '',
  allowed: 'You allowed',
  denied: 'You denied',
  closed: 'Answered in the terminal',
  expired: 'No answer in time, left to the terminal',
  left: 'The app restarted: answer it in the terminal',
  ended: 'Ended without an answer',
} as const;

function lines(text: unknown, mark: string): string[] {
  return typeof text === 'string' && text !== '' ? text.split('\n').map((line) => mark + line) : [];
}

/** A permission request: what Claude wants to do, and Allow / Always / Deny. */
@Component({
  selector: 'app-ask',
  imports: [Diff, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (item().state !== 'open') {
      <div class="answered" [class.denied]="item().state === 'denied'" [class.allowed]="item().state === 'allowed'">
        <app-icon [name]="item().state === 'denied' ? 'x-circle' : item().state === 'allowed' ? 'check-circle' : 'info'" [size]="14" />
        <span class="flex-none">{{ label() }}:</span>
        <span class="tool-name flex-none">{{ item().tool }}</span>
        <span class="ellipsis what-line">{{ summary() }}</span>
      </div>
    } @else {
      <div class="ask" role="group" [attr.aria-label]="'Permission request: ' + item().tool">
        <div class="head">
          <span class="shield"><app-icon name="shield" [size]="15" /></span>
          <span class="grow">
            <span class="title">Claude wants to use <b>{{ item().tool }}</b></span>
            @if (description()) {
              <span class="desc">{{ description() }}</span>
            }
          </span>
        </div>
        <div class="what" [class.mono]="mono()">{{ summary() }}</div>
        @if (preview(); as patch) {
          <div class="preview"><app-diff [patch]="patch" [numbers]="false" /></div>
        }
        <div class="buttons">
          <button class="btn primary" (click)="answer.emit({ allow: true, always: false })">
            Allow
            @if (keys()) {
              <kbd>Y</kbd>
            }
          </button>
          @if (item().canAlways) {
            <button class="btn" (click)="answer.emit({ allow: true, always: true })" title="Allow, and don't ask again for this in this project">
              Always allow
              @if (keys()) {
                <kbd>A</kbd>
              }
            </button>
          }
          <button class="btn danger" (click)="answer.emit({ allow: false, always: false })">
            Deny
            @if (keys()) {
              <kbd>N</kbd>
            }
          </button>
        </div>
        @if (error()) {
          <p class="error" role="alert"><app-icon name="alert" [size]="13" /> Couldn't answer: {{ error() }}</p>
        }
      </div>
    }
  `,
  styles: `
    .ask { border: 1px solid var(--border-strong); border-radius: var(--r-lg); padding: var(--s4); background: var(--surface); font-size: var(--fs-md); line-height: 1.5; box-shadow: var(--shadow-sm); animation: rise var(--t) var(--ease-out); }
    .head { display: flex; align-items: flex-start; gap: var(--s3); }
    .shield { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 30px; height: 30px; border-radius: var(--r); background: var(--surface-2); border: 1px solid var(--border); color: var(--waiting); }
    .grow { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: center; min-height: 30px; }
    .title { color: var(--text); }
    .title b { font-weight: 600; color: var(--text-strong); }
    .desc { font-size: var(--fs-ui); color: var(--muted); }
    .what { margin-top: var(--s3); overflow-wrap: anywhere; }
    .what.mono { font: var(--fs-ui)/1.55 var(--mono); white-space: pre-wrap; background: var(--code-bg); padding: 10px var(--s3); border-radius: var(--r); border: 1px solid var(--border); color: var(--text-strong); }
    .preview { margin-top: var(--s2); max-height: 260px; overflow: auto; border: 1px solid var(--border); border-radius: var(--r); }
    .buttons { display: flex; flex-wrap: wrap; gap: var(--s2); margin-top: var(--s4); align-items: center; }
    .answered { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: var(--fs-sm); color: var(--faint); }
    .answered.allowed app-icon { color: var(--idle); }
    .answered.denied, .answered.denied app-icon { color: var(--danger); }
    .tool-name { font-weight: 600; color: var(--muted); }
    .flex-none { flex: none; }
    .what-line { min-width: 0; font-family: var(--mono); font-size: var(--fs-xs); }
    .error { display: flex; align-items: center; gap: 6px; margin: var(--s2) 0 0; font-size: var(--fs-sm); color: var(--danger); }
  `,
})
export class AskCard {
  readonly item = input.required<AskItem>();
  readonly root = input('');
  /** Whether Y, A and N answer it (the newest open request, on a keyboard). */
  readonly keys = input(false);
  /** Why the last answer did not go through, from the page. */
  readonly error = input('');
  readonly answer = output<{ allow: boolean; always: boolean }>();

  protected readonly summary = computed(() => toolSummary(this.item().tool, this.item().input, this.root()));
  protected readonly mono = computed(() => ['Bash', 'Read', 'Write', 'Edit', 'MultiEdit', 'Glob', 'Grep'].includes(this.item().tool));
  protected readonly label = computed(() => STATE_LABEL[this.item().state] + (this.item().always ? ' (always)' : ''));
  protected readonly description = computed(() => {
    const value = this.item().input['description'];
    return this.item().tool === 'Bash' && typeof value === 'string' ? value : '';
  });

  /** What an edit would change, before it is allowed. */
  protected readonly preview = computed<Hunk[] | null>(() => {
    const { tool, input } = this.item();
    let body: string[] = [];
    if (tool === 'Edit') body = [...lines(input['old_string'], '-'), ...lines(input['new_string'], '+')];
    else if (tool === 'Write') body = lines(input['content'], '+').slice(0, 200);
    else if (tool === 'MultiEdit' && Array.isArray(input['edits'])) {
      body = (input['edits'] as { old_string?: unknown; new_string?: unknown }[]).flatMap((edit) => [
        ...lines(edit.old_string, '-'),
        ...lines(edit.new_string, '+'),
        ' ',
      ]);
    }
    if (body.length === 0) return null;
    return [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 0, lines: body }]; // one hunk, so no gap row
  });
}

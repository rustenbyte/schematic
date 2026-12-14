import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { toolSummary, type Hunk, type Item } from '../chat-model';
import { Diff } from '../diff';

type AskItem = Extract<Item, { kind: 'ask' }>;

const STATE_LABEL = {
  open: '',
  allowed: 'You allowed',
  denied: 'You denied',
  closed: 'Answered in the terminal',
  expired: 'No answer in time, left to the terminal',
} as const;

function lines(text: unknown, mark: string): string[] {
  return typeof text === 'string' && text !== '' ? text.split('\n').map((line) => mark + line) : [];
}

/** A permission request: what Claude wants to do, and Allow / Always / Deny. */
@Component({
  selector: 'app-ask',
  imports: [Diff],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (item().state !== 'open') {
      <div class="answered small muted" [class.denied]="item().state === 'denied'">
        <span class="flex-none">{{ label() }}: {{ item().tool }}</span> <span class="ellipsis">{{ summary() }}</span>
      </div>
    } @else {
      <div class="ask">
        <div class="head"><span class="dot waiting"></span> Claude wants to use <b>{{ item().tool }}</b></div>
        <div class="what" [class.mono]="item().tool === 'Bash'">{{ summary() }}</div>
        @if (preview(); as patch) {
          <div class="preview"><app-diff [patch]="patch" [numbers]="false" /></div>
        }
        @if (description()) {
          <div class="small muted">{{ description() }}</div>
        }
        <div class="buttons">
          <button class="btn primary" (click)="answer.emit({ allow: true, always: false })">Allow</button>
          @if (item().canAlways) {
            <button class="btn" (click)="answer.emit({ allow: true, always: true })" title="Allow, and don't ask again for this in this project">Always allow</button>
          }
          <button class="btn danger" (click)="answer.emit({ allow: false, always: false })">Deny</button>
          @if (keys()) {
            <span class="small muted keys">Y · A · N</span>
          }
        </div>
      </div>
    }
  `,
  styles: `
    .ask { border: 1px solid var(--waiting); border-radius: 12px; padding: 12px; background: var(--waiting-soft); font-size: 14px; }
    .head { display: flex; align-items: center; gap: 8px; }
    .what { margin-top: 4px; overflow-wrap: anywhere; }
    .what.mono { font: 12.5px/1.5 var(--mono); white-space: pre-wrap; background: var(--surface); padding: 6px 8px; border-radius: 8px; border: 1px solid var(--border); }
    .preview { margin-top: 8px; max-height: 260px; overflow: auto; border: 1px solid var(--border); border-radius: 8px; }
    .buttons { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; align-items: center; }
    .keys { margin-left: auto; }
    .answered { display: flex; gap: 4px; min-width: 0; padding: 0 2px; }
    .answered.denied { color: var(--danger); }
    .flex-none { flex: none; }
    .answered .ellipsis { min-width: 0; font-family: var(--mono); font-size: 12px; }
  `,
})
export class AskCard {
  readonly item = input.required<AskItem>();
  readonly root = input('');
  /** Whether Y, A and N answer it (the newest open request, on a keyboard). */
  readonly keys = input(false);
  readonly answer = output<{ allow: boolean; always: boolean }>();

  protected readonly summary = computed(() => toolSummary(this.item().tool, this.item().input, this.root()));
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

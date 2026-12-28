import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { Icon } from '../icon';
import { Markdown } from '../markdown';
import type { SideConclusion } from './side-note';

/** A side chat's conclusion in the main chat: what it came to, the files it changed, and the way back into it. */
@Component({
  selector: 'app-side-note',
  imports: [Icon, Markdown],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="head">
      <app-icon name="branch" [size]="13" />
      <span class="title ellipsis" [title]="conclusion().title">From the side chat <b>{{ conclusion().title }}</b></span>
      @if (known()) {
        <button type="button" class="btn small ghost" (click)="opened.emit()">Open</button>
      }
    </div>
    <app-markdown [text]="conclusion().text" />
    @if (count(); as n) {
      <button type="button" class="files" (click)="listed.set(!listed())" [attr.aria-expanded]="listed()">
        <app-icon name="diff" [size]="12" /> {{ n }} {{ n === 1 ? 'file' : 'files' }} changed
        <app-icon class="chev" [class.open]="listed()" name="chevron-right" [size]="11" [stroke]="2.2" />
      </button>
      @if (listed()) {
        <ul>
          @for (file of conclusion().files; track file) {
            <li class="ellipsis" [title]="file">{{ file }}</li>
          }
          @if (conclusion().more) {
            <li>and {{ conclusion().more }} more</li>
          }
        </ul>
      }
    }
  `,
  styles: `
    :host { display: block; width: min(85%, 620px); padding: var(--s3) var(--s4); border: 1px solid var(--border); border-radius: var(--r-lg); background: var(--surface); font-size: var(--fs-md); line-height: 1.55; }
    .head { display: flex; align-items: center; gap: 6px; min-height: 26px; margin-bottom: var(--s1); color: var(--muted); font-size: var(--fs-sm); }
    .title { flex: 1; min-width: 0; }
    .title b { font-weight: 600; color: var(--text); }
    .head .btn { margin: -2px -6px -2px 0; }
    .files { display: inline-flex; align-items: center; gap: 6px; margin: var(--s2) 0 0 -6px; padding: 2px 6px; border: 0; border-radius: var(--r-sm); background: none; color: var(--muted); font-size: var(--fs-sm); cursor: pointer; }
    .files:hover { background: var(--surface-2); color: var(--text); }
    .chev { transition: transform var(--t) var(--ease); }
    .chev.open { transform: rotate(90deg); }
    ul { margin: var(--s1) 0 0; padding: 0; list-style: none; font: var(--fs-xs)/1.7 var(--mono); color: var(--muted); }
  `,
})
export class SideNoteCard {
  readonly conclusion = input.required<SideConclusion>();
  /** Whether the side chat is still there to open. */
  readonly known = input(false);
  readonly opened = output<void>();
  protected readonly listed = signal(false);
  protected readonly count = computed(() => this.conclusion().files.length + this.conclusion().more);
}

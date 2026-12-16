import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { ClaudeMark } from '../../overlay/overlay';
import { Icon } from '../icon';
import { changeWords, type Markup, markWhat } from './marks';

/**
 * The Marks tab: the person's marks on the app not sent yet, each with its number, what it is on, what it asks and
 * what it changes; Send and Clear; then the marks sent (dimmed on the page until cleared), and Claude's.
 */
@Component({
  selector: 'app-marks-list',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let drafts = markup().drafts();
    @let sent = markup().sent();
    @let claude = markup().claude();
    @if (drafts.length || sent.length || claude.length) {
      @if (drafts.length) {
        <div class="bar">
          <span class="count">{{ drafts.length === 1 ? '1 mark' : drafts.length + ' marks' }} to send</span>
          @if (canPicture()) {
            <button
              type="button"
              class="icon-btn"
              [class.on]="markup().camera() || drawn()"
              [attr.aria-pressed]="markup().camera() || drawn()"
              [disabled]="drawn()"
              (click)="markup().camera.set(!markup().camera())"
              [title]="drawn() ? 'A drawing goes with a picture of the page' : 'A picture of the page with this message: your browser asks to share this tab'"
              aria-label="With a picture"
            >
              <app-icon name="camera" [size]="15" />
            </button>
          }
          <button type="button" class="btn small ghost" (click)="markup().clear()" title="Remove the marks not sent (⌘Z brings them back)">Clear</button>
          <button type="button" class="btn small primary" [disabled]="markup().sending()" (click)="send.emit()" title="Send them to the workflow's chat as your message">
            <app-icon name="send" [size]="13" /> {{ markup().sending() ? 'Sending…' : 'Send' }}
            @if (!touch()) {
              <kbd>⌘↵</kbd>
            }
          </button>
        </div>
        @if (markup().fault()) {
          <p class="fault">{{ markup().fault() }}</p>
        }
        <ol class="marks">
          @for (mark of drafts; track mark.id) {
            <li [class.on]="markup().selected() === mark.id">
              <button type="button" class="row" (click)="choose.emit(mark.id)" [attr.aria-current]="markup().selected() === mark.id">
                <span class="n">{{ mark.n }}</span>
                <span class="body">
                  <span class="what">{{ what(mark) }}</span>
                  @if (mark.note) {
                    <span class="note">{{ mark.note }}</span>
                  }
                  @for (line of changes(mark); track $index) {
                    <span class="change">{{ line }}</span>
                  }
                  @if (!mark.note && !changes(mark).length) {
                    <span class="faint">No note yet: Enter on the page writes one</span>
                  }
                </span>
              </button>
              <button type="button" class="icon-btn" (click)="markup().remove(mark.id)" [attr.aria-label]="'Remove mark ' + mark.n" title="Remove it (Backspace)">
                <app-icon name="x" [size]="13" />
              </button>
            </li>
          }
        </ol>
      } @else if (markup().fault()) {
        <p class="fault">{{ markup().fault() }}</p>
      }
      @if (claude.length) {
        <h3>From Claude</h3>
        <ol class="marks claude">
          @for (mark of claude; track $index) {
            <li>
              <span class="row static">
                <span class="n dashed">{{ letter($index) }}</span>
                <span class="body">
                  <span class="note">{{ mark.note }}</span>
                  <span class="what">{{ claudeWhat(mark) }}</span>
                </span>
              </span>
            </li>
          }
        </ol>
      }
      @if (sent.length) {
        <div class="bar sent-bar">
          <h3>Sent</h3>
          <button type="button" class="btn small ghost" (click)="markup().clearSent()" title="Take the marks sent off the page">Clear</button>
        </div>
        <ol class="marks sent">
          @for (mark of sent; track mark.id) {
            <li>
              <button type="button" class="row" (click)="choose.emit(mark.id)">
                <span class="n">{{ mark.n }}</span>
                <span class="body">
                  <span class="what">{{ what(mark) }}</span>
                  @if (mark.note) {
                    <span class="note">{{ mark.note }}</span>
                  }
                </span>
              </button>
            </li>
          }
        </ol>
      }
    } @else {
      <div class="empty-state">
        <span class="glyph"><app-icon name="markup" [size]="20" /></span>
        <h2>No marks</h2>
        <p>
          @if (touch()) {
            Turn on Mark up, then tap an element or a text, or draw: each mark is numbered, and Send gives them to Claude in one message.
          } @else {
            <kbd>M</kbd> turns on Mark up: notes on elements and areas (<kbd>C</kbd>), moves and resizes (<kbd>V</kbd>), new text (<kbd>T</kbd>), a pen (<kbd>P</kbd>) and arrows
            (<kbd>L</kbd>). Each mark is numbered, and <kbd>⌘↵</kbd> sends them to Claude in one message.
          }
        </p>
      </div>
    }
  `,
  styles: `
    :host { display: block; padding: var(--s2) var(--s3) var(--s3); font-size: var(--fs-ui); line-height: 1.45; overflow: auto; }
    .bar { display: flex; align-items: center; gap: var(--s2); margin-bottom: var(--s2); }
    .count { flex: 1; color: var(--muted); font-size: var(--fs-sm); }
    .icon-btn { width: 26px; height: 26px; flex: none; }
    .icon-btn.on { background: var(--surface-2); color: var(--text); }
    .fault { margin: 0 0 var(--s2); color: var(--fault); font-size: var(--fs-sm); }
    h3 { flex: 1; margin: var(--s3) 0 4px; color: var(--muted); font-size: var(--fs-xs); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
    .sent-bar { margin: var(--s2) 0 0; }
    .sent-bar h3 { margin: 0; }
    .marks { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 2px; }
    .marks li { display: flex; align-items: flex-start; gap: 2px; border-radius: var(--r-sm); }
    .marks li.on { background: var(--surface-2); }
    .row { flex: 1; min-width: 0; display: flex; align-items: flex-start; gap: var(--s2); padding: 6px; border: 0; border-radius: var(--r-sm); background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
    .row.static { cursor: default; }
    .row:hover { background: var(--surface-2); }
    .row.static:hover { background: none; }
    .row:focus-visible { outline: none; box-shadow: 0 0 0 1px var(--accent); }
    /* The pins' colour on the page (the overlay's ACCENT), so a number here is the one there. */
    .n { flex: none; display: grid; place-items: center; min-width: 20px; height: 20px; padding: 0 5px; border-radius: 10px; background: #0b9be6; color: #fff; font-size: 11px; font-weight: 650; font-variant-numeric: tabular-nums; }
    .n.dashed { background: none; border: 1.5px dashed var(--accent); color: var(--accent); }
    .sent .n { background: var(--surface-2); color: var(--muted); border: 1px solid var(--border); }
    .body { min-width: 0; display: flex; flex-direction: column; gap: 1px; }
    .what { color: var(--muted); font-size: var(--fs-sm); overflow-wrap: anywhere; }
    .note { color: var(--text); overflow-wrap: anywhere; white-space: pre-wrap; }
    .change { font-family: var(--mono, ui-monospace, monospace); font-size: var(--fs-xs); color: var(--text); overflow-wrap: anywhere; }
    .faint { color: var(--faint); font-size: var(--fs-sm); }
    .marks li > .icon-btn { margin-top: 4px; }
    .empty-state { padding: var(--s5) var(--s2); }
    kbd { font-size: 10px; }
  `,
})
export class MarksList {
  readonly markup = input.required<Markup>();
  /** On a phone: no keys to name. */
  readonly touch = input(false);
  /** Whether this browser can take a picture of the page (Chrome or Edge on a computer). */
  readonly canPicture = input(false);
  readonly send = output<void>();
  /** A mark chosen: brought into sight on the page. */
  readonly choose = output<string>();

  /** A drawing or an arrow goes with a picture where one can be taken. */
  protected readonly drawn = computed(() => this.markup().drafts().some((mark) => mark.kind === 'draw' || mark.kind === 'arrow'));
  protected readonly what = markWhat;
  protected readonly changes = changeWords;

  protected letter(index: number): string {
    return String.fromCharCode(65 + index);
  }

  protected claudeWhat(mark: ClaudeMark): string {
    return mark.mark !== null ? `On your mark ${mark.mark}` : (mark.selector ?? '');
  }
}

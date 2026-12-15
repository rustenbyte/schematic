import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { OverlayComponent, OverlaySelection } from '../../overlay/overlay';
import { Icon } from '../icon';
import { elementName, fileOf } from './model';

/**
 * The element selected in the app, in the dock: what it is, the components it is in (each file opens in the files,
 * or on the map), its box and layout, its HTML. What Claude sees of it too.
 */
@Component({
  selector: 'app-app-element',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (selection(); as picked) {
      <div class="head">
        <code class="name">{{ name() }}</code>
        <span class="found">Found by <code>{{ picked.selector }}</code></span>
      </div>
      @if (picked.components.length) {
        <h3>In</h3>
        <ul class="chain">
          @for (component of picked.components; track $index) {
            <li>
              <span class="component">{{ component.name }}</span>
              @if (fileOf(component); as file) {
                <button type="button" class="link" (click)="openFile.emit(component)" [title]="'Open ' + file + ' in the files'">{{ file }}</button>
                <button type="button" class="btn small ghost" (click)="onMap.emit(component)" title="Show this file on the schema">
                  <app-icon name="sheet" [size]="13" /> Schema
                </button>
              } @else {
                <span class="faint">&lt;{{ component.host }}&gt;</span>
              }
            </li>
          }
        </ul>
      } @else {
        <p class="faint small">No component named: the app is not an Angular dev build, or the element is outside its components.</p>
      }
      <h3>Box</h3>
      <p class="small">{{ picked.box.width }}×{{ picked.box.height }} at {{ picked.box.x }},{{ picked.box.y }} in a {{ picked.viewport.width }}×{{ picked.viewport.height }} viewport</p>
      @if (layout().length) {
        <h3>Layout</h3>
        <dl>
          @for (row of layout(); track row[0]) {
            <dt>{{ row[0] }}</dt>
            <dd>{{ row[1] }}</dd>
          }
        </dl>
      }
      @if (parent().length) {
        <h3>Its parent</h3>
        <dl>
          @for (row of parent(); track row[0]) {
            <dt>{{ row[0] }}</dt>
            <dd>{{ row[1] }}</dd>
          }
        </dl>
      }
      @if (picked.html) {
        <h3>HTML</h3>
        <pre>{{ picked.html }}</pre>
      }
      <button type="button" class="btn small" (click)="ask.emit()">
        Ask about it
        @if (!touch()) {
          <kbd>A</kbd>
        }
      </button>
    } @else {
      <div class="empty-state">
        <span class="glyph"><app-icon name="monitor" [size]="20" /></span>
        <h2>Nothing selected</h2>
        <p>
          {{ hint() }} Claude sees what you select, and
          @if (touch()) {
            Ask about it asks the workflow's chat about it.
          } @else {
            <kbd>A</kbd> asks the workflow's chat about it.
          }
        </p>
      </div>
    }
  `,
  styles: `
    :host { display: block; padding: var(--s3); font-size: var(--fs-ui); line-height: 1.5; overflow: auto; }
    .head { display: flex; flex-direction: column; gap: 2px; margin-bottom: var(--s2); }
    .name { font-weight: 600; overflow-wrap: anywhere; }
    .found { color: var(--muted); font-size: var(--fs-sm); overflow-wrap: anywhere; }
    h3 { margin: var(--s3) 0 4px; color: var(--muted); font-size: var(--fs-xs); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
    .chain { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 4px; }
    .chain li { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; }
    .component { font-weight: 600; }
    .link { padding: 0; border: 0; background: none; color: var(--accent); font: inherit; font-size: var(--fs-sm); font-family: var(--mono, ui-monospace, monospace); cursor: pointer; overflow-wrap: anywhere; text-align: left; }
    .link:hover { text-decoration: underline; }
    dl { display: grid; grid-template-columns: max-content 1fr; gap: 2px var(--s3); margin: 0; font-size: var(--fs-sm); }
    dt { color: var(--muted); }
    dd { margin: 0; overflow-wrap: anywhere; font-family: var(--mono, ui-monospace, monospace); }
    pre { margin: 0 0 var(--s3); padding: var(--s2); border: 1px solid var(--border); border-radius: var(--r-sm); background: var(--code-bg); font-size: var(--fs-xs); white-space: pre-wrap; overflow-wrap: anywhere; }
    .empty-state { padding: var(--s5) var(--s2); }
  `,
})
export class AppElement {
  readonly selection = input.required<OverlaySelection | null>();
  /** On a phone there is no Alt or A: the hint says to tap with Select on, and to ask with the button. */
  readonly touch = input(false);
  readonly openFile = output<OverlayComponent>();
  readonly onMap = output<OverlayComponent>();
  readonly ask = output<void>();

  protected readonly fileOf = fileOf;
  protected readonly name = computed(() => {
    const picked = this.selection();
    return picked === null ? '' : elementName(picked);
  });
  protected readonly layout = computed(() => Object.entries(this.selection()?.styles ?? {}));
  protected readonly parent = computed(() => Object.entries(this.selection()?.parent ?? {}));
  protected readonly hint = computed(() => (this.touch() ? 'Turn on Select, then tap an element of the app.' : 'Alt+click an element of the app to select it.'));
}

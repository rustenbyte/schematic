import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import type { Markup } from './marks';
import { parseNumber, ScrubField, shown } from './scrub-field';

/** A CSS colour as `#rrggbb`, for the system's colour picker: `rgb()` and `#rgb` read, anything else null. */
export function toHex(value: string): string | null {
  const trimmed = value.trim();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(trimmed);
  if (short !== null) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toLowerCase();
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed.toLowerCase();
  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(trimmed);
  if (rgb === null) return null;
  return `#${[rgb[1], rgb[2], rgb[3]].map((part) => Math.min(255, Number(part)).toString(16).padStart(2, '0')).join('')}`;
}

/** Whether a colour is none at all: transparent, or alpha 0. */
export function clear(value: string): boolean {
  return value === '' || value === 'transparent' || /^rgba\([^)]*,\s*0\)$/.test(value.replace(/\s+/g, ' ')) || /\/\s*0\)$/.test(value);
}

/** Whether a value is one the property takes, as the browser reads CSS: a word typed in a number's field is not. */
export function valid(name: string, value: string): boolean {
  return typeof CSS === 'undefined' || typeof CSS.supports !== 'function' || CSS.supports(name, value);
}

const WEIGHTS = ['100', '200', '300', '400', '500', '600', '700', '800', '900'];
const ALIGNS: readonly { value: string; label: string }[] = [
  { value: 'left', label: 'Left' },
  { value: 'center', label: 'Centre' },
  { value: 'right', label: 'Right' },
  { value: 'justify', label: 'Justify' },
];

/**
 * Properties, as a design tool has them, of what Select has picked on the app: its size and how far it moved, its
 * fill, stroke, corners and opacity, its type, and its spacing. Each change shows on the page as it is made, and is a
 * change on the element's mark: removing the mark undoes it, and ⌘Z steps back.
 */
@Component({
  selector: 'app-properties',
  imports: [NgTemplateOutlet, ScrubField],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let m = markup();
    @if (m.picked().length) {
      <div class="head">
        <h3>Properties</h3>
        @if (m.picked().length > 1) {
          <span class="faint">{{ m.picked().length }} elements: the first one's values, set on all</span>
        }
      </div>
      <section aria-label="Transform">
        <h4>Transform</h4>
        <div class="grid two">
          <app-scrub-field label="W" title="Width" [value]="value('width')" [min]="0" (changed)="set('width', $event)" (settled)="m.settle()" />
          <app-scrub-field label="H" title="Height" [value]="value('height')" [min]="0" (changed)="set('height', $event)" (settled)="m.settle()" />
          <app-scrub-field label="X" title="Moved sideways by" [value]="moved().dx + 'px'" (changed)="move('dx', $event)" (settled)="m.settle()" />
          <app-scrub-field label="Y" title="Moved down by" [value]="moved().dy + 'px'" (changed)="move('dy', $event)" (settled)="m.settle()" />
        </div>
      </section>
      <section aria-label="Appearance">
        <h4>Appearance</h4>
        <div class="colour-row">
          <span class="row-name">Fill</span>
          <ng-container *ngTemplateOutlet="colour; context: { name: 'background-color', label: 'Fill' }" />
        </div>
        <div class="colour-row">
          <span class="row-name">Stroke</span>
          <ng-container *ngTemplateOutlet="colour; context: { name: 'border-color', label: 'Stroke' }" />
          <app-scrub-field class="narrow" label="" title="Stroke weight" [value]="value('border-width')" [min]="0" [max]="100" (changed)="stroke('border-width', $event)" (settled)="m.settle()" />
        </div>
        <div class="grid two">
          <app-scrub-field label="◜" title="Corner radius" [value]="value('border-radius')" [min]="0" (changed)="set('border-radius', $event)" (settled)="m.settle()" />
          <app-scrub-field label="%" title="Opacity, in percent" [value]="opacity()" [min]="0" [max]="100" unit="" (changed)="setOpacity($event)" (settled)="m.settle()" />
        </div>
      </section>
      <section aria-label="Type">
        <h4>Type</h4>
        <div class="colour-row">
          <span class="row-name">Colour</span>
          <ng-container *ngTemplateOutlet="colour; context: { name: 'color', label: 'Text colour' }" />
        </div>
        <div class="grid two">
          <app-scrub-field label="Size" title="Text size" [value]="value('font-size')" [min]="1" [max]="400" (changed)="set('font-size', $event)" (settled)="m.settle()" />
          <app-scrub-field label="Line" title="Line height" [value]="value('line-height')" [min]="0" (changed)="set('line-height', $event)" (settled)="m.settle()" />
        </div>
        <div class="grid two">
          <select class="input" (change)="pick('font-weight', $any($event.target).value)" aria-label="Weight" title="Weight">
            <!-- Selected by each option: a value bound on the select comes before its options are there. -->
            @for (one of weights; track one) {
              <option [value]="one" [selected]="one === weight()">{{ one }}</option>
            }
          </select>
          <div class="seg" role="group" aria-label="Align">
            @for (align of aligns; track align.value) {
              <button type="button" [class.on]="aligned() === align.value" [attr.aria-pressed]="aligned() === align.value" (click)="pick('text-align', align.value)" [title]="align.label">
                {{ align.label.slice(0, 1) }}
              </button>
            }
          </div>
        </div>
      </section>
      <section aria-label="Spacing">
        <h4>Spacing</h4>
        <div class="grid three">
          <app-scrub-field label="In" title="Inside: padding" [value]="value('padding')" [min]="0" (changed)="set('padding', $event)" (settled)="m.settle()" />
          <app-scrub-field label="Gap" title="Between: gap" [value]="value('gap')" [min]="0" (changed)="set('gap', $event)" (settled)="m.settle()" />
          <app-scrub-field label="Out" title="Outside: margin" [value]="value('margin')" (changed)="set('margin', $event)" (settled)="m.settle()" />
        </div>
      </section>
      <ng-template #colour let-name="name" let-label="label">
        <span class="colour">
          <label class="swatch" [class.none]="isClear(value(name))" [style.background]="isClear(value(name)) ? null : value(name)" [title]="label + ': the system colour picker'">
            <input type="color" [value]="hexOf(value(name))" (input)="paint(name, $any($event.target).value, true)" (change)="m.settle()" [attr.aria-label]="label" />
          </label>
          <button type="button" class="value" (click)="toggle(name)" [attr.aria-expanded]="open() === name" [title]="m.swatches().length ? label + ': the project’s colours' : label">
            {{ isClear(value(name)) ? 'None' : value(name) }}
          </button>
        </span>
        @if (open() === name && m.swatches().length) {
          <div class="swatches" role="group" [attr.aria-label]="'The project’s colours, for ' + label">
            @for (swatch of m.swatches(); track swatch.name) {
              <button type="button" class="dot" [style.background]="swatch.value" (click)="paint(name, 'var(' + swatch.name + ')', false)" [title]="swatch.name + ': ' + swatch.value" [attr.aria-label]="swatch.name"></button>
            }
          </div>
        }
      </ng-template>
    }
  `,
  styles: `
    :host { display: block; }
    .head { display: flex; align-items: baseline; gap: var(--s2); }
    h3 { margin: 0 0 4px; color: var(--muted); font-size: var(--fs-xs); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
    h4 { margin: var(--s2) 0 4px; color: var(--faint); font-size: var(--fs-xs); font-weight: 560; }
    .faint { color: var(--faint); font-size: var(--fs-xs); }
    section { margin-bottom: var(--s2); }
    .grid { display: grid; gap: 4px; margin-bottom: 4px; }
    .grid.two { grid-template-columns: 1fr 1fr; }
    .grid.three { grid-template-columns: 1fr 1fr 1fr; }
    .colour-row { display: flex; align-items: center; gap: 6px; margin-bottom: 4px; flex-wrap: wrap; }
    .row-name { flex: none; width: 3.2rem; color: var(--muted); font-size: var(--fs-sm); }
    .colour { flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; }
    .swatch { position: relative; flex: none; width: 22px; height: 22px; border: 1px solid var(--border-strong); border-radius: var(--r-sm); cursor: pointer; overflow: hidden; }
    .swatch.none { background: linear-gradient(to top right, transparent 46%, var(--fault) 47%, var(--fault) 53%, transparent 54%), var(--surface); }
    .swatch input { position: absolute; inset: 0; opacity: 0; cursor: pointer; width: 100%; height: 100%; border: 0; padding: 0; }
    .swatch:focus-within { box-shadow: 0 0 0 1px var(--accent); }
    .value { flex: 1; min-width: 0; padding: 2px 4px; border: 0; border-radius: var(--r-sm); background: none; color: var(--text); font: inherit; font-size: var(--fs-xs); font-family: var(--mono, ui-monospace, monospace); text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; }
    .value:hover { background: var(--surface-2); }
    .value:focus-visible { outline: none; box-shadow: 0 0 0 1px var(--accent); }
    .narrow { width: 4.5rem; flex: none; }
    .swatches { display: flex; flex-wrap: wrap; gap: 4px; width: 100%; padding: 4px 0 4px 3.6rem; }
    .dot { width: 18px; height: 18px; padding: 0; border: 1px solid var(--border-strong); border-radius: 50%; cursor: pointer; }
    .dot:focus-visible { outline: none; box-shadow: 0 0 0 1px var(--accent); }
    select.input { height: 26px; padding-block: 0; font-size: var(--fs-sm); }
    .seg button { padding-inline: 0; flex: 1; }
  `,
})
export class Properties {
  readonly markup = input.required<Markup>();
  /** The page the changes are made on. */
  readonly path = input.required<string>();

  protected readonly weights = WEIGHTS;
  protected readonly aligns = ALIGNS;
  protected readonly isClear = clear;
  /** The colour whose project swatches are open. */
  protected readonly open = signal<string | null>(null);
  protected readonly moved = computed(() => this.markup().pickedMark()?.changes.move ?? { dx: 0, dy: 0, landing: null });
  protected readonly opacity = computed(() => {
    const parsed = parseNumber(this.value('opacity') || '1');
    return parsed === null ? '100' : shown(parsed.number * 100);
  });
  protected readonly weight = computed(() => {
    const given = this.value('font-weight');
    return given === 'bold' ? '700' : given === 'normal' ? '400' : given;
  });
  protected readonly aligned = computed(() => {
    const given = this.value('text-align');
    return given === 'start' ? 'left' : given === 'end' ? 'right' : given;
  });

  /** What a property is now: as changed on the mark, else as the page draws it. */
  protected value(name: string): string {
    const markup = this.markup();
    return markup.pickedMark()?.changes.style[name]?.after ?? markup.design()[name] ?? '';
  }

  protected hexOf(value: string): string {
    return toHex(value) ?? '#000000';
  }

  protected set(name: string, change: { value: string; scrubbing: boolean }): void {
    if (!valid(name, change.value)) return;
    this.markup().restyle(name, change.value, this.path(), change.scrubbing ? `${name}` : null);
  }

  protected pick(name: string, value: string): void {
    this.markup().restyle(name, value, this.path());
  }

  /**
   * A stroke's colour or weight: with a style, and a weight for a colour, where the element has none, so that it
   * shows. One step to undo.
   */
  protected stroke(name: string, change: { value: string; scrubbing: boolean }): void {
    const markup = this.markup();
    if (!valid(name, change.value)) return;
    const run = change.scrubbing ? name : `${name} ${Date.now()}`;
    markup.restyle(name, change.value, this.path(), run);
    if (this.value('border-style') === 'none' || this.value('border-style') === '') markup.restyle('border-style', 'solid', this.path(), run);
    if (name === 'border-color' && (parseNumber(this.value('border-width'))?.number ?? 0) === 0) markup.restyle('border-width', '1px', this.path(), run);
  }

  protected paint(name: string, value: string, live: boolean): void {
    if (name === 'border-color') this.stroke(name, { value, scrubbing: live });
    else this.markup().restyle(name, value, this.path(), live ? name : null);
  }

  protected setOpacity(change: { value: string; scrubbing: boolean }): void {
    const parsed = parseNumber(change.value);
    if (parsed === null) return;
    this.markup().restyle('opacity', shown(Math.min(100, Math.max(0, parsed.number)) / 100), this.path(), change.scrubbing ? 'opacity' : null);
  }

  protected move(axis: 'dx' | 'dy', change: { value: string; scrubbing: boolean }): void {
    const parsed = parseNumber(change.value);
    if (parsed === null) return;
    const now = this.moved();
    const run = change.scrubbing ? `move ${axis}` : null;
    this.markup().moveTo(axis === 'dx' ? Math.round(parsed.number) : now.dx, axis === 'dy' ? Math.round(parsed.number) : now.dy, this.path(), run);
  }

  protected toggle(name: string): void {
    this.open.set(this.open() === name ? null : name);
  }
}

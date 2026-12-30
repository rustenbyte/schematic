import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/** A round dot, as a closed path so that it strokes solid. */
function dot(x: number, y: number): string {
  return `M${x - 1} ${y}a1 1 0 1 0 2 0a1 1 0 1 0-2 0`;
}

/** A ring of radius `r` round (x, y), as a closed path. */
function ring(x: number, y: number, r: number): string {
  return `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
}

/** Drawn here, 24×24, stroked with the text colour: no icon font and nothing fetched. */
const ICONS: Record<IconName, readonly string[]> = {
  'chevron-left': ['M15 18l-6-6 6-6'],
  'chevron-right': ['M9 18l6-6-6-6'],
  'chevron-down': ['M6 9l6 6 6-6'],
  plus: ['M12 5v14', 'M5 12h14'],
  minus: ['M5 12h14'],
  x: ['M18 6L6 18', 'M6 6l12 12'],
  check: ['M20 6L9 17l-5-5'],
  'arrow-up': ['M12 19V5', 'M5 12l7-7 7 7'],
  'arrow-down': ['M12 5v14', 'M19 12l-7 7-7-7'],
  more: [dot(5, 12), dot(12, 12), dot(19, 12)],
  search: ['M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z', 'M20 20l-4-4'],
  terminal: ['M4 17l6-6-6-6', 'M12 19h8'],
  diff: ['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z', 'M14 3v5h5', 'M9 12h6', 'M12 9v6', 'M9 17h6'],
  file: ['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z', 'M14 3v5h5'],
  pencil: ['M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4z', 'M14 6l3 3'],
  globe: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M3 12h18', 'M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9s1.3-6.4 3.8-9z'],
  bolt: ['M13 2L4 14h7l-1 8 9-12h-7z'],
  list: ['M9 6h11', 'M9 12h11', 'M9 18h11', 'M4 6h.01', 'M4 12h.01', 'M4 18h.01'],
  agent: ['M4 4v7a4 4 0 0 0 4 4h12', 'M15 10l5 5-5 5'],
  sparkle: ['M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z', 'M19 17l.6 1.4L21 19l-1.4.6L19 21l-.6-1.4L17 19l1.4-.6z'],
  shield: ['M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z'],
  alert: ['M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z', 'M12 9v4', 'M12 17h.01'],
  info: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 16v-4', 'M12 8h.01'],
  'x-circle': ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M15 9l-6 6', 'M9 9l6 6'],
  'check-circle': ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M8.5 12.5l2.5 2.5 4.5-5'],
  question: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M9.6 9.4a2.5 2.5 0 1 1 3.4 2.4c-.6.3-1 .8-1 1.5v.5', dot(12, 17)],
  folder: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
  'folder-open': ['M3 17V7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v1', 'M3 17l2.4-5.6A2 2 0 0 1 7.2 10H20a1 1 0 0 1 .9 1.4l-2.4 6.4a2 2 0 0 1-1.9 1.2H5a2 2 0 0 1-2-2z'],
  code: ['M9 7l-5 5 5 5', 'M15 7l5 5-5 5'],
  goto: ['M13 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h4', 'M13 3l6 6v3', 'M13 3v6h6', 'M15 18h7', 'M19 15l3 3-3 3'],
  refresh: ['M20 12a8 8 0 1 1-2.6-5.9', 'M20 4v5h-5'],
  branch: ['M6 3v12', 'M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M18 9a9 9 0 0 1-9 9'],
  chat: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'],
  'thumbs-up': ['M7 10v11', 'M7 10l4-7.5a2 2 0 0 1 3 2.2L13 9h5.5a2 2 0 0 1 2 2.4l-1.6 8a2 2 0 0 1-2 1.6H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z'],
  'thumbs-down': ['M7 14V3', 'M7 14l4 7.5a2 2 0 0 0 3-2.2L13 15h5.5a2 2 0 0 0 2-2.4l-1.6-8a2 2 0 0 0-2-1.6H4a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1z'],
  grid: ['M4 4h6v6H4z', 'M14 4h6v6h-6z', 'M14 14h6v6h-6z', 'M4 14h6v6H4z'],
  sheet: ['M3 4h18v16H3z', 'M6.5 8h4v3.5h-4z', 'M13.5 12.5h4V16h-4z', 'M10.5 9.75h2v4.5h1'],
  // A sheet on its side or upright, with the way its calls run.
  landscape: ['M3 6h18v12H3z', 'M7.5 12h9', 'M13.5 9.5l3 2.5-3 2.5'],
  portrait: ['M6 3h12v18H6z', 'M12 7.5v9', 'M9.5 13.5l2.5 3 2.5-3'],
  issue: [ring(12, 12, 8.5), dot(12, 12)],
  pull: [ring(6, 6, 2), ring(6, 18, 2), ring(18, 18, 2), 'M6 8v8', 'M18 16V9.5a3.5 3.5 0 0 0-3.5-3.5H11', 'M13 3.5L10.5 6 13 8.5'],
  milestone: ['M5 21V3.5', 'M5 4.5h10.5l3 3.75-3 3.75H5'],
  board: ['M3.5 4.5h17v15h-17z', 'M9.25 4.5v15', 'M14.75 4.5v15', 'M5.5 8h1.75', 'M11 8h1.75', 'M16.5 8h1.75', 'M5.5 11h1.75', 'M11 11h1.75'],
  open: ['M14 4h6v6', 'M20 4l-9 9', 'M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5'],
  gauge: ['M4 20V10', 'M10 20V4', 'M16 20v-7', 'M22 20H2'],
  /** The view takes the whole window, and gives it back. */
  expand: ['M14 4h6v6', 'M20 4l-7 7', 'M10 20H4v-6', 'M4 20l7-7'],
  shrink: ['M19 10h-5V5', 'M14 10l6-6', 'M5 14h5v5', 'M10 14l-6 6'],
  copy: ['M9 9h11v11H9z', 'M5 15H4V4h11v1'],
  archive: ['M3 4h18v4H3z', 'M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8', 'M10 12h4'],
  play: ['M7 4l13 8-13 8z'],
  /** Steps that come after each other: a chain of workflows. */
  chain: [ring(4.5, 12, 2.5), ring(12, 12, 2.5), ring(19.5, 12, 2.5), 'M7 12h2.5', 'M14.5 12h2.5'],
  power: ['M12 3v9', 'M18.4 6.6a9 9 0 1 1-12.8 0'],
  stop: ['M7 7h10v10H7z'],
  pause: ['M8 5v14', 'M16 5v14'],
  mic: ['M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z', 'M19 11a7 7 0 0 1-14 0', 'M12 18v3'],
  logo: ['M7 5h10a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z', 'M10 5a2 2 0 0 0 4 0', 'M2 9h4M2 12h4M2 15h4M18 9h4M18 12h4M18 15h4'],
  panel: ['M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', 'M15 3v18'],
  sun: ['M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M12 2v2', 'M12 20v2', 'M4.9 4.9l1.4 1.4', 'M17.7 17.7l1.4 1.4', 'M2 12h2', 'M20 12h2', 'M4.9 19.1l1.4-1.4', 'M17.7 6.3l1.4-1.4'],
  moon: ['M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z'],
  monitor: ['M4 4h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z', 'M8 20h8', 'M12 16v4'],
  pointer: ['M5 4l13 5.5-5.5 2-2 5.5z', 'M13 14l5 5'],
  sidebar: ['M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', 'M9 3v18'],
  settings: ['M21 4h-7', 'M10 4H3', 'M21 12h-9', 'M8 12H3', 'M21 20h-5', 'M12 20H3', 'M14 2v4', 'M8 10v4', 'M16 18v4'],
  // Mark up's: a pen nib (the mode), a pin (Note), a T (Text), a stroke (Pen), an arrow, undo and redo, a camera.
  markup: ['M12 19l7-7 3 3-7 7z', 'M18 13l-1.5-7.5L2 2l3.5 14.5L13 18z', 'M2 2l7.6 7.6', ring(11, 11, 2)],
  pin: ['M12 21s-6-5.4-6-10a6 6 0 0 1 12 0c0 4.6-6 10-6 10z', ring(12, 11, 2)],
  type: ['M5 6V4h14v2', 'M12 4v16', 'M9 20h6'],
  pen: ['M3 17c3-1 4-9 7-9s2 8 5 8 3-4 6-6'],
  arrow: ['M5 19L19 5', 'M9 5h10v10'],
  undo: ['M9 14L4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 0 11H11'],
  redo: ['M15 14l5-5-5-5', 'M20 9H9.5a5.5 5.5 0 0 0 0 11H13'],
  camera: ['M4 8a2 2 0 0 1 2-2h2l2-2h4l2 2h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z', ring(12, 12.5, 3.5)],
  send: ['M22 2L11 13', 'M22 2l-7 20-4-9-9-4z'],
  lock: ['M6 11h12v9H6z', 'M8.5 11V8a3.5 3.5 0 0 1 7 0v3'],
  paperclip: ['M16.5 7v8.5a4.5 4.5 0 0 1-9 0V6.5a3 3 0 0 1 6 0v8.75a1.5 1.5 0 0 1-3 0V8'],
};

export type IconName =
  | 'chevron-left' | 'chevron-right' | 'chevron-down' | 'plus' | 'minus' | 'x' | 'check' | 'arrow-up' | 'arrow-down' | 'more' | 'search'
  | 'chain' | 'terminal' | 'diff' | 'file' | 'pencil' | 'globe' | 'bolt' | 'list' | 'agent' | 'sparkle' | 'shield' | 'alert'
  | 'info' | 'x-circle' | 'check-circle' | 'question' | 'folder' | 'branch' | 'chat' | 'thumbs-up' | 'thumbs-down' | 'grid' | 'gauge' | 'copy' | 'archive'
  | 'play' | 'power' | 'stop' | 'pause' | 'logo' | 'panel' | 'sun' | 'moon' | 'monitor' | 'folder-open' | 'code' | 'goto'
  | 'refresh' | 'sheet' | 'open' | 'issue' | 'pull' | 'milestone' | 'board' | 'mic' | 'pointer' | 'sidebar' | 'settings'
  | 'landscape' | 'portrait' | 'markup' | 'pin' | 'type' | 'pen' | 'arrow' | 'undo' | 'redo' | 'camera' | 'send' | 'lock' | 'paperclip'
  | 'expand' | 'shrink';

/** Which icon each of Claude's tools gets in a tool row. */
export function toolIcon(tool: string): IconName {
  switch (tool) {
    case 'Bash':
      return 'terminal';
    case 'Read':
      return 'file';
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit':
      return 'pencil';
    case 'Grep':
    case 'Glob':
      return 'search';
    case 'WebFetch':
    case 'WebSearch':
      return 'globe';
    case 'Agent':
    case 'Task':
      return 'agent';
    case 'TodoWrite':
      return 'list';
    default:
      return 'bolt';
  }
}

/** An inline icon. Decorative: the control around it carries the name. */
@Component({
  selector: 'app-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-hidden': 'true' },
  template: `
    <svg viewBox="0 0 24 24" [attr.width]="size()" [attr.height]="size()" [attr.stroke-width]="stroke()" [class.solid]="name() === 'stop' || name() === 'play'">
      @for (d of paths(); track $index) {
        <path [attr.d]="d" />
      }
    </svg>
  `,
  styles: `
    :host { display: inline-flex; flex: none; line-height: 0; }
    svg { fill: none; stroke: currentColor; stroke-linecap: round; stroke-linejoin: round; }
    svg.solid { fill: currentColor; }
  `,
})
export class Icon {
  readonly name = input.required<IconName>();
  readonly size = input(16);
  readonly stroke = input(1.8);
  protected readonly paths = computed<readonly string[]>(() => ICONS[this.name()]);
}

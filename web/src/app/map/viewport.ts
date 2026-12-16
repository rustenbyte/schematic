import { FAR } from './far';

/** A point on the stage, in px from its top left corner. */
export type At = { readonly x: number; readonly y: number };

/** Where the drawing stands on the stage: moved by x and y, and drawn k times its own size. */
export type View = { readonly x: number; readonly y: number; readonly k: number };

/** A region of the drawing, in its own units. */
export type Region = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

/** The room the page keeps clear round the drawing, in px of the stage: its toolbars, and what covers it. */
export type Room = { readonly top: number; readonly right: number; readonly bottom: number; readonly left: number };

export const ROOM: Room = { top: 64, right: 18, bottom: 96, left: 18 };

const MIN_K = 0.08;
const MAX_K = 4;
/** Below this the drawing's text can't be read: Fit shows the folder's own parts instead of the whole sheet. */
export const READABLE = 0.45;

function clampK(k: number): number {
  return Math.max(MIN_K, Math.min(MAX_K, k));
}

function middle(a: At, b: At): At {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function apart(a: At, b: At): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * One step of a pinch: two fingers went from `before` to `after`. The drawing scales by how much further apart they
 * are, and the point of it under their middle stays under their middle, as it moves.
 */
export function pinchStep(view: View, before: readonly [At, At], after: readonly [At, At]): View {
  const from = apart(...before);
  const to = apart(...after);
  const k = from > 0 ? clampK(view.k * (to / from)) : view.k;
  const ratio = k / view.k;
  const m0 = middle(...before);
  const m1 = middle(...after);
  return { x: m1.x - (m0.x - view.x) * ratio, y: m1.y - (m0.y - view.y) * ratio, k };
}

/** How far a press may move and still be a tap, in px: a finger is less steady than a mouse. */
function slop(event: PointerEvent): number {
  return event.pointerType === 'mouse' ? 3 : 8;
}

const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

/**
 * Pan and zoom of the drawing: drag with one finger or the mouse to move, pinch or scroll to zoom. Two fingers move
 * and zoom at once. The page says what room to keep clear round it (`room`), as its toolbars and a sheet cover it.
 */
export class Viewport {
  private readonly svg: SVGSVGElement;
  private readonly stage: Element;
  private readonly room: () => Room;
  private target: SVGGElement | null = null;
  private x = 0;
  private y = 0;
  private k = 1;
  /** The pointers down on the drawing, where each was last. */
  private readonly pointers = new Map<number, At>();
  private drag: { x: number; y: number; vx: number; vy: number; moved: boolean } | null = null;
  private dragged = false;
  /** Who is told how large the drawing is shown, each time it is placed. */
  private scaled: ((k: number) => void) | null = null;

  constructor(svg: SVGSVGElement, stage: Element, room: () => Room = () => ROOM) {
    this.svg = svg;
    this.stage = stage;
    this.room = room;
    svg.addEventListener('pointerdown', (event) => this.down(event));
    svg.addEventListener('pointermove', (event) => this.move(event));
    svg.addEventListener('pointerup', (event) => this.up(event));
    svg.addEventListener('pointercancel', (event) => this.up(event));
    svg.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        const box = stage.getBoundingClientRect();
        this.zoomAt(
          Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0018)),
          event.clientX - box.left,
          event.clientY - box.top,
        );
      },
      { passive: false },
    );
  }

  /** Whether the press that just ended moved the drawing, so it was no tap. */
  get dragging(): boolean {
    return this.dragged;
  }

  attach(target: SVGGElement): void {
    this.target = target;
    this.apply();
  }

  /** Tells `listener` how large the drawing is shown, now and each time it is placed: what draws it follows that. */
  onScale(listener: (k: number) => void): void {
    this.scaled = listener;
    listener(this.k);
  }

  /** The stage's room for the drawing, inside what the page keeps clear: where it stands, and how large. */
  private space(): { room: Room; across: number; down: number } {
    const box = this.stage.getBoundingClientRect();
    const room = this.room();
    return {
      room,
      across: Math.max(1, box.width - room.left - room.right),
      down: Math.max(1, box.height - room.top - room.bottom),
    };
  }

  /**
   * Fit the sheet into the room the page keeps clear. Where the whole of it would be drawn too small to read, as a wide
   * sheet on a phone is, `focus` is shown instead: the folder's own parts, with the rest of the sheet to move to.
   */
  fit(width: number, height: number, focus: Region | null = null): void {
    const { room, across, down } = this.space();
    const k = Math.max(0.05, Math.min(across / width, down / height, 1.2));
    if (focus !== null && k < READABLE) {
      this.show(focus, 16);
      return;
    }
    this.k = k;
    this.x = room.left + (across - width * this.k) / 2;
    this.y = room.top + (down - height * this.k) / 2;
    this.apply();
  }

  /** How large the drawing is shown: 1 is its own size. */
  get scale(): number {
    return this.k;
  }

  /**
   * Bring a region of the drawing into the middle of the room, as large as it fits: at most `most` times its size, a
   * little over it by default.
   */
  show(region: Region, pad = 48, most = 1.2): void {
    const { room, across, down } = this.space();
    this.k = Math.max(
      0.05,
      Math.min(across / (region.width + 2 * pad), down / (region.height + 2 * pad), most),
    );
    this.x = room.left + (across - region.width * this.k) / 2 - region.x * this.k;
    this.y = room.top + (down - region.height * this.k) / 2 - region.y * this.k;
    this.apply();
  }

  /** Whether all of a region of the drawing is in the room the page keeps clear. */
  inSight(region: Region): boolean {
    const box = this.stage.getBoundingClientRect();
    const room = this.room();
    const left = this.x + region.x * this.k;
    const top = this.y + region.y * this.k;
    return (
      left >= room.left - 1 &&
      top >= room.top - 1 &&
      left + region.width * this.k <= box.width - room.right + 1 &&
      top + region.height * this.k <= box.height - room.bottom + 1
    );
  }

  /** Move a region of the drawing into the middle of the room at the size it is shown, when any of it is out of sight. */
  keepInSight(region: Region): void {
    if (this.inSight(region)) return;
    const { room, across, down } = this.space();
    this.x = room.left + across / 2 - (region.x + region.width / 2) * this.k;
    this.y = room.top + down / 2 - (region.y + region.height / 2) * this.k;
    this.apply();
  }

  /** The point of the drawing under a point of the window. */
  toDrawing(clientX: number, clientY: number): At {
    const box = this.stage.getBoundingClientRect();
    return { x: (clientX - box.left - this.x) / this.k, y: (clientY - box.top - this.y) / this.k };
  }

  /** Move the drawing on screen, as when the stage's left edge moves and the drawing should stay where it was. */
  pan(dx: number): void {
    this.x += dx;
    this.apply();
  }

  /** Zoom about the middle of the room the page keeps clear. */
  zoomBy(factor: number): void {
    const { room, across, down } = this.space();
    this.zoomAt(factor, room.left + across / 2, room.top + down / 2);
  }

  private zoomAt(factor: number, cx: number, cy: number): void {
    const k = clampK(this.k * factor);
    const ratio = k / this.k;
    this.x = cx - (cx - this.x) * ratio;
    this.y = cy - (cy - this.y) * ratio;
    this.k = k;
    this.apply();
  }

  /** A pointer's place on the stage. */
  private at(event: PointerEvent): At {
    const box = this.stage.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }

  private down(event: PointerEvent): void {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (this.pointers.size === 0) this.dragged = false;
    this.pointers.set(event.pointerId, this.at(event));
    if (this.pointers.size === 1) {
      this.drag = { x: event.clientX, y: event.clientY, vx: this.x, vy: this.y, moved: false };
    } else {
      // A second finger: a pinch, which is no tap.
      this.drag = null;
      this.dragged = true;
      for (const id of this.pointers.keys()) this.capture(id);
    }
  }

  private move(event: PointerEvent): void {
    const last = this.pointers.get(event.pointerId);
    if (last === undefined) return;
    const now = this.at(event);
    if (this.pointers.size >= 2) {
      const [first, second] = [...this.pointers.keys()];
      if (first === undefined || second === undefined) return;
      const before: [At, At] = [this.pointers.get(first) ?? now, this.pointers.get(second) ?? now];
      this.pointers.set(event.pointerId, now);
      const after: [At, At] = [this.pointers.get(first) ?? now, this.pointers.get(second) ?? now];
      const view = pinchStep({ x: this.x, y: this.y, k: this.k }, before, after);
      this.x = view.x;
      this.y = view.y;
      this.k = view.k;
      this.apply();
      return;
    }
    this.pointers.set(event.pointerId, now);
    const drag = this.drag;
    if (drag === null) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) > slop(event)) {
      drag.moved = true;
      this.dragged = true;
      this.svg.classList.add('dragging');
      this.capture(event.pointerId);
    }
    if (drag.moved) {
      this.x = drag.vx + dx;
      this.y = drag.vy + dy;
      this.apply();
    }
  }

  private up(event: PointerEvent): void {
    if (!this.pointers.delete(event.pointerId)) return;
    const [left] = [...this.pointers.entries()];
    if (left !== undefined) {
      // One finger of a pinch lifted: the other goes on moving the drawing from where it is.
      const box = this.stage.getBoundingClientRect();
      this.drag = { x: left[1].x + box.left, y: left[1].y + box.top, vx: this.x, vy: this.y, moved: true };
      return;
    }
    this.drag = null;
    this.svg.classList.remove('dragging');
    setTimeout(() => {
      if (this.pointers.size === 0) this.dragged = false;
    }, 0);
  }

  private capture(pointer: number): void {
    try {
      this.svg.setPointerCapture(pointer);
    } catch {
      // The pointer is gone already.
    }
  }

  private apply(): void {
    this.target?.setAttribute('transform', `translate(${this.x},${this.y}) scale(${this.k})`);
    // A drawing shown small writes its names at one size on the screen (map.css): that takes its scale.
    this.svg.style.setProperty('--k', String(this.k));
    this.svg.classList.toggle('far', this.k < FAR);
    this.scaled?.(this.k);
    // On a touch screen a call stays as easy to tap at any size the drawing is shown at.
    if (coarse) this.svg.style.setProperty('--hit', String(Math.max(9, 22 / this.k)));
  }
}

import { Injectable } from '@angular/core';

/**
 * Lets any part of a chat (a tool row, the Changes panel) open a file in the chat's Files panel. The chat page
 * provides it; elsewhere there is none, and no part offers to open a file.
 */
@Injectable()
export class FileOpener {
  private handler: ((path: string, line: number | null, end: number | null) => void) | null = null;

  handle(handler: (path: string, line: number | null, end: number | null) => void): void {
    this.handler = handler;
  }

  /** `path` as Claude gave it: absolute, or relative to the project. `end` is the last line of a range marked from `line`. */
  open(path: string, line: number | null = null, end: number | null = null): void {
    this.handler?.(path, line, end);
  }
}

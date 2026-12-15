import { Injectable } from '@angular/core';

/**
 * Lets any part of a chat (a tool row, the Changes panel) open a file in the chat's Files panel. The chat page
 * provides it; elsewhere there is none, and no part offers to open a file.
 */
@Injectable()
export class FileOpener {
  private handler: ((path: string, line: number | null) => void) | null = null;

  handle(handler: (path: string, line: number | null) => void): void {
    this.handler = handler;
  }

  /** `path` as Claude gave it: absolute, or relative to the project. */
  open(path: string, line: number | null = null): void {
    this.handler?.(path, line);
  }
}

import { computed, inject, Injectable, signal } from '@angular/core';
import { Api, type FileManager } from '../api';
import type { MenuEntry } from '../context-menu';

/**
 * A project's files on the machine the hub runs on: a file opened in its default app, as a double-click would (one that would
 * run opens as text), or a file or folder shown in Finder or Explorer. Offered only where the page is on that machine,
 * as `/api/me` says (`manager`): on a phone or another computer it would open there, out of sight.
 */
@Injectable({ providedIn: 'root' })
export class Desktop {
  private readonly api = inject(Api);
  /** What shows the files here: Finder, Explorer; none away from the hub's machine. */
  readonly manager = signal<FileManager | null>(null);
  /** "Show in Finder", "Show in Explorer". */
  readonly revealLabel = computed(() => `Show in ${this.manager() ?? 'its folder'}`);
  /** What went wrong last, for the files to say; it clears itself. */
  readonly failure = signal<string | null>(null);
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** Whether files can be opened here: on the hub's machine, and the folder as it is (not a branch read at a commit). */
  offered(at: string | null): boolean {
    return this.manager() !== null && at === null;
  }

  /** A file, opened in the app that opens it on this machine. */
  open(projectId: string, path: string): void {
    void this.act(projectId, path, false);
  }

  /** A file or folder (`''` for the whole folder) shown in Finder or Explorer. */
  reveal(projectId: string, path: string): void {
    void this.act(projectId, path, true);
  }

  /** The menu of a file or folder in the tree; none away from the hub's machine. */
  menu(projectId: string, at: string | null, path: string, kind: 'file' | 'dir'): MenuEntry[] {
    if (!this.offered(at)) return [];
    return [
      ...(kind === 'file' ? [{ label: 'Open in default app', icon: 'open' as const, run: () => this.open(projectId, path) }] : []),
      { label: this.revealLabel(), icon: 'folder' as const, run: () => this.reveal(projectId, path) },
    ];
  }

  private async act(projectId: string, path: string, reveal: boolean): Promise<void> {
    clearTimeout(this.timer);
    this.failure.set(null);
    try {
      await this.api.openFile(projectId, path, reveal);
    } catch (error) {
      this.failure.set((error as Error).message);
      this.timer = setTimeout(() => this.failure.set(null), 6000);
    }
  }
}

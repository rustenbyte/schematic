import { Injectable, signal } from '@angular/core';

/** A sheet as the sidebar lists it under its project's map: indented by its depth, the open one marked. */
export type SheetLink = {
  readonly id: string;
  readonly title: string;
  readonly depth: number;
  /** Its files, or when comparing the changes in it. */
  readonly count: string;
  readonly status: string;
  readonly current: boolean;
  /** The first folder of a lower layer among the folders of one folder. */
  readonly layerStart: boolean;
  readonly hint: string;
};

/**
 * The open map's sheets, for the app's sidebar: there the map's folders stand under their project, beside its chats.
 * The map page fills this while it is open, and opens the sheet chosen there.
 */
@Injectable({ providedIn: 'root' })
export class MapNav {
  readonly projectId = signal<string | null>(null);
  /** The top sheet, the project's own folder, which the sidebar's Map stands for. */
  readonly top = signal<string | null>(null);
  /** The sheets below the top one, as far as they lead to the open one. */
  readonly sheets = signal<readonly SheetLink[]>([]);
  private opener: ((sheetId: string) => void) | null = null;

  attach(projectId: string, opener: (sheetId: string) => void): void {
    this.opener = opener;
    this.projectId.set(projectId);
  }

  detach(opener: (sheetId: string) => void): void {
    if (this.opener !== opener) return;
    this.opener = null;
    this.projectId.set(null);
    this.top.set(null);
    this.sheets.set([]);
  }

  open(sheetId: string): void {
    this.opener?.(sheetId);
  }
}

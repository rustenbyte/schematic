import { inject, Injectable } from '@angular/core';
import { Api, type AppSight, type FilesSight, type GitHubSight, type MapSight, type SurfaceName } from '../api';

/** How long a sight settles before the hub hears of it: scrolling and clicking around tell it once. */
export const SIGHT_DELAY = 300;

/**
 * Tells the hub what the person has in sight on a surface of the workbench, for Claude to ask about (`map_view`,
 * `files_view`, `github_view`): a moment after it changes, and only when it did. Leaving the surface clears it at once.
 */
@Injectable({ providedIn: 'root' })
export class Sight {
  private readonly api = inject(Api);
  private readonly waiting = new Map<string, ReturnType<typeof setTimeout>>();
  /** What the hub was last told of each surface, by project and surface. */
  private readonly told = new Map<string, string>();

  publish(projectId: string, surface: 'map', sight: MapSight | null): void;
  publish(projectId: string, surface: 'files', sight: FilesSight | null): void;
  publish(projectId: string, surface: 'github', sight: GitHubSight | null): void;
  publish(projectId: string, surface: 'app', sight: AppSight | null): void;
  publish(projectId: string, surface: SurfaceName, sight: MapSight | FilesSight | GitHubSight | AppSight | null): void {
    const key = `${projectId}\n${surface}`;
    clearTimeout(this.waiting.get(key));
    this.waiting.delete(key);
    if (sight === null) {
      this.told.delete(key);
      this.api.setSight(projectId, surface, null).catch(() => undefined);
      return;
    }
    const said = JSON.stringify(sight);
    if (this.told.get(key) === said) return;
    this.waiting.set(
      key,
      setTimeout(() => {
        this.waiting.delete(key);
        this.told.set(key, said);
        // The hub is away: it hears of the surface again with the next change.
        this.api.setSight(projectId, surface, sight).catch(() => this.told.delete(key));
      }, SIGHT_DELAY),
    );
  }
}

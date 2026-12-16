/** What of a schema's view is kept for the next time it opens: its sheet, its level and how its parts are grouped. */
const KEPT = ['sheet', 'level', 'group'] as const;

/** Where the place of a workflow's schema is kept on this device, or of a project's own schema. */
export function placeKey(projectId: string, chatId: string | null): string {
  return chatId === null ? `ci.schema.p.${projectId}` : `ci.schema.c.${chatId}`;
}

/** The part of a view that is kept as its place: a view is what the address holds after `#`. */
export function placeOf(view: URLSearchParams): string {
  const place = new URLSearchParams();
  for (const key of KEPT) {
    const value = view.get(key);
    if (value !== null) place.set(key, value);
  }
  return place.toString();
}

/**
 * The view a schema opens at. An address that names a sheet is opened as it says, as a link to a view is. Without
 * one, the schema opens at the place it was left at (`kept`), so that coming back from another view is no start at
 * the top sheet again; what else the address says still holds.
 */
export function startView(hash: string, kept: string | null): URLSearchParams {
  const asked = new URLSearchParams(hash.replace(/^#/, ''));
  if (asked.has('sheet') || kept === null) return asked;
  const view = new URLSearchParams(placeOf(new URLSearchParams(kept)));
  for (const [key, value] of asked) view.set(key, value);
  return view;
}

/** The place a schema was left at; null when it never was, or the device keeps nothing. */
export function keptPlace(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function keepPlace(key: string, view: URLSearchParams): void {
  try {
    localStorage.setItem(key, placeOf(view));
  } catch {
    // A device that keeps nothing opens the schema at its top sheet.
  }
}

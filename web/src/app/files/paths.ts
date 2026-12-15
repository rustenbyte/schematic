/** Paths in a project are relative to it, with `/` between folders; `''` is the project itself. */

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

export function dirName(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? '' : path.slice(0, slash);
}

export function childPath(folder: string, name: string): string {
  return folder === '' ? name : `${folder}/${name}`;
}

/** The folders that hold `path`, outermost first: `src/app/api.ts` → `src`, `src/app`. */
export function ancestors(path: string): string[] {
  const parts = path.split('/').slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join('/'));
}

/** A path Claude gave (absolute, as tools see it) relative to the project; null outside it. */
export function inProject(path: string, root: string): string | null {
  if (!path.startsWith('/')) return path.replace(/^\.\//, '');
  if (root === '' || !path.startsWith(`${root}/`)) return null;
  return path.slice(root.length + 1);
}

export function bytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10 * 1024 ? 1 : 0)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

const RECENT = 'ci.files.recent.';

/** The files opened lately in a project, the latest first. */
export function recentFiles(projectId: string): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(RECENT + projectId) ?? '[]') as unknown;
    return Array.isArray(stored) ? stored.filter((path): path is string => typeof path === 'string') : [];
  } catch {
    return [];
  }
}

export function rememberFile(projectId: string, path: string): void {
  const next = [path, ...recentFiles(projectId).filter((other) => other !== path)].slice(0, 20);
  localStorage.setItem(RECENT + projectId, JSON.stringify(next));
}

/** Where the letters of a match fall in a path, as runs of plain and matched text. */
export function marked(text: string, positions: ReadonlySet<number>, offset = 0): { text: string; hit: boolean }[] {
  const runs: { text: string; hit: boolean }[] = [];
  for (let index = 0; index < text.length; index++) {
    const hit = positions.has(index + offset);
    const last = runs.at(-1);
    if (last !== undefined && last.hit === hit) last.text += text[index];
    else runs.push({ text: text[index] ?? '', hit });
  }
  return runs;
}

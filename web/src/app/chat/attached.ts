/** The most one file may hold, as the hub takes it. */
export const ATTACHMENT_LIMIT = 25 * 1024 * 1024;
/** The most files one message names. */
export const ATTACHMENTS = 10;

/** A file a message names as attached: its name in the chat's folder on the hub, the name it came with, whether it is a picture. */
export type AttachedFile = { name: string; label: string; image: boolean };

/**
 * A line of a message that names a file attached to it, as the hub words it (hub/src/attachments.ts): `Attached: ` and
 * where the hub keeps it, in the chat's `attached` folder, under the time it came and its own name.
 */
const LINE = /^Attached: .*[\\/]attached[\\/](\d{8}-\d{6}-\d{3}-([^\\/]+))$/;

/** What a browser shows as a picture, by the file's extension. */
const PICTURE = /\.(png|jpe?g|gif|webp)$/i;

/** A file as a message names it, from its name on the hub. */
export function attachedFile(name: string, label = name.replace(/^\d{8}-\d{6}-\d{3}-/, '')): AttachedFile {
  return { name, label, image: PICTURE.test(name) };
}

/**
 * A message's own words, and the files it names as attached: their lines are taken out (wherever they are: Send now
 * joins messages), and the blank lines they leave at its end.
 */
export function splitAttached(text: string): { text: string; files: AttachedFile[] } {
  if (!text.includes('Attached: ')) return { text, files: [] };
  const files: AttachedFile[] = [];
  const kept: string[] = [];
  for (const line of text.split('\n')) {
    const match = LINE.exec(line);
    if (match === null) kept.push(line);
    else if (!files.some((file) => file.name === match[1])) files.push(attachedFile(match[1] ?? '', match[2]));
  }
  return files.length === 0 ? { text, files } : { text: kept.join('\n').replace(/\n{3,}/g, '\n\n').trim(), files };
}

/** A file's size in words: `512 B`, `48 KB`, `3.2 MB`. */
export function fileSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1000 * 1000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1000 / 1000).toFixed(bytes < 10 * 1000 * 1000 ? 1 : 0)} MB`;
}

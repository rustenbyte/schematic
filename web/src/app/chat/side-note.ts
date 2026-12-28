/** A side chat's conclusion, as it reached the main chat: which side chat, what it came to, the files it changed. */
export type SideConclusion = { side: string; title: string; text: string; files: readonly string[]; more: number };

/** The first line of a conclusion, and the line of its files, as the hub words them (hub/src/sides.ts, `tellConclusion`). */
const HEAD = /^Conclusion of the side chat “(.*)” \(([\w-]+)\):$/m;
const FILES = /^Files it changed: (`.+`)(?:, and (\d+) more)?$/m;

/**
 * A message's own words, and the conclusion it brings, if it does. Send now joins the messages that waited: what stands
 * before the conclusion, or after its files, is the person's.
 */
export function splitConclusion(text: string): { text: string; conclusion: SideConclusion | null } {
  const head = HEAD.exec(text);
  if (head === null) return { text, conclusion: null };
  const before = text.slice(0, head.index);
  const rest = text.slice(head.index + head[0].length);
  const files = FILES.exec(rest);
  const said = files === null ? rest : rest.slice(0, files.index);
  const after = files === null ? '' : rest.slice(files.index + files[0].length);
  return {
    text: [before, after]
      .map((part) => part.trim())
      .filter((part) => part !== '')
      .join('\n\n'),
    conclusion: {
      side: head[2] ?? '',
      title: head[1] ?? '',
      text: said.trim(),
      files: files === null ? [] : [...(files[1] ?? '').matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? ''),
      more: Number(files?.[2] ?? 0),
    },
  };
}

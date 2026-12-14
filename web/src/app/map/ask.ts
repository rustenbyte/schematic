import type { FlowPath, Level, Part } from './api';

/**
 * How a chat is told what on the map a question is about: names schematic's tools know, and the file, so that
 * Claude can look it up. Each ends in a colon, for the question to follow.
 */

/** A part's file, from the project's folder. */
function relative(path: string, root: string): string {
  const base = root.endsWith('/') ? root : `${root}/`;
  return path.startsWith(base) ? path.slice(base.length) : path;
}

export function aboutPart(part: Part, root: string): string {
  if (part.kind === 'library') {
    return `About the library \`${part.title}\`${part.owner ? ` (${part.owner})` : ''}:`;
  }
  const where = part.path ? ` (${relative(part.path, root)})` : '';
  return part.kind === 'package'
    ? `About the folder \`${part.id}\`${where}:`
    : `About \`${part.id}\`${where}:`;
}

export function aboutWire(from: Part, to: Part, methods: Iterable<string>): string {
  const called = [...methods].sort();
  const what = called.length
    ? ` (${called.slice(0, 6).join(', ')}${called.length > 6 ? ', …' : ''})`
    : '';
  return `About the calls from \`${from.id}\` to \`${to.id}\`${what}:`;
}

export function aboutFlow(flow: FlowPath): string {
  return flow.name === flow.test
    ? `About the flow \`${flow.test}\`:`
    : `About the flow “${flow.name}” (\`${flow.test}\`):`;
}

export function aboutSheet(sheet: string, level: Level): string {
  return `About the folder \`${sheet}\`, as its ${level} drawing shows it:`;
}

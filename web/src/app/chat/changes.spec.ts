import { describe, expect, it } from 'vitest';
import type { Item, ToolResult } from '../chat-model';
import { fileChanges } from './changes';

function edit(id: string, filePath: string, result: Partial<ToolResult>): Item {
  return { kind: 'tool', key: `tool:${id}`, id, tool: 'Edit', input: {}, agent: false, result: { ok: true, filePath, ...result } as ToolResult };
}

describe('fileChanges', () => {
  const items: Item[] = [
    edit('1', '/p/a.ts', { patch: [{ oldStart: 3, oldLines: 2, newStart: 3, newLines: 2, lines: [' a', '-b', '+c'] }] }),
    edit('2', '/p/b.ts', { content: 'x\ny\n', kind: 'create' } as Partial<ToolResult>),
    edit('3', '/p/a.ts', { patch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: [' a', '+d'] }] }),
  ];

  it('lists each file once, the one changed last first, with what its edits add and remove', () => {
    const files = fileChanges(items);
    expect(files.map((file) => [file.path, file.edits.length, file.added, file.removed, file.created])).toEqual([
      ['/p/a.ts', 2, 2, 1, false],
      ['/p/b.ts', 1, 2, 0, true],
    ]);
  });

  it('counts the lines its diffs show, for its height before it is drawn', () => {
    // a.ts: a gap line and three lines, then two lines; b.ts: its two lines.
    expect(fileChanges(items).map((file) => file.lines)).toEqual([6, 2]);
  });

  it('counts the same when the files are listed again, as at every event of a chat', () => {
    expect(fileChanges([...items])).toEqual(fileChanges(items));
  });
});

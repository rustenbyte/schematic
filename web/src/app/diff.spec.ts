import { describe, expect, it } from 'vitest';
import { diffLines, diffStats } from './diff';
import { renderMarkdown } from './markdown';

describe('diffLines', () => {
  it('numbers old and new lines across a hunk', () => {
    const lines = diffLines([{ oldStart: 3, oldLines: 2, newStart: 3, newLines: 2, lines: [' a', '-b', '+c'] }]);
    expect(lines).toEqual([
      { kind: 'gap', text: '@@ 3,2 → 3,2' },
      { kind: 'same', old: 3, new: 3, text: 'a' },
      { kind: 'del', old: 4, text: 'b' },
      { kind: 'add', new: 4, text: 'c' },
    ]);
    expect(diffStats(lines)).toEqual({ added: 1, removed: 1 });
  });

  it('shows a new file as all additions', () => {
    expect(diffLines([], 'x\ny\n')).toEqual([
      { kind: 'add', new: 1, text: 'x' },
      { kind: 'add', new: 2, text: 'y' },
    ]);
  });
});

describe('renderMarkdown', () => {
  it('shows raw HTML as text', () => {
    expect(renderMarkdown('<img src=x onerror=alert(1)>')).not.toContain('<img');
  });

  it('turns an image into a link, so nothing loads by itself', () => {
    const html = renderMarkdown('![pixel](https://example.com/p.png)');
    expect(html).not.toContain('<img');
    expect(html).toContain('href="https://example.com/p.png"');
  });

  it('keeps only web and mail links', () => {
    expect(renderMarkdown('[x](javascript:alert(1))')).not.toContain('href');
    expect(renderMarkdown('[x](https://a.b)')).toContain('rel="noopener noreferrer"');
  });
});

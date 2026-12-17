import { describe, expect, it } from 'vitest';
import { fileSize, splitAttached } from './attached';

describe('splitAttached', () => {
  it('takes the lines that name files attached out of the words, on the Mac and on Windows', () => {
    expect(splitAttached('Why is it grey?\n\nAttached: /Users/me/.schematic/shots/c1/attached/20261217-101530-123-shot.png\nAttached: C:\\Users\\Jo Ann\\.schematic\\shots\\c1\\attached\\20261217-101531-000-build.log')).toEqual({
      text: 'Why is it grey?',
      files: [
        { name: '20261217-101530-123-shot.png', label: 'shot.png', image: true },
        { name: '20261217-101531-000-build.log', label: 'build.log', image: false },
      ],
    });
  });

  it('finds them between messages sent together, once each, and leaves other lines alone', () => {
    const joined = 'one\n\nAttached: /d/shots/c/attached/20261217-101530-123-a.JPG\n\ntwo\n\nAttached: /d/shots/c/attached/20261217-101530-123-a.JPG';
    expect(splitAttached(joined)).toEqual({ text: 'one\n\ntwo', files: [{ name: '20261217-101530-123-a.JPG', label: 'a.JPG', image: true }] });
    // A line that only looks like one stays the person's words.
    expect(splitAttached('Attached: my CV, see below').files).toEqual([]);
    expect(splitAttached('Attached: /tmp/shot.png')).toEqual({ text: 'Attached: /tmp/shot.png', files: [] });
    expect(splitAttached('Attached: /d/shots/c/attached/20261217-101530-123-a.png')).toEqual({ text: '', files: [{ name: '20261217-101530-123-a.png', label: 'a.png', image: true }] });
  });

  it('says a size in words', () => {
    expect([fileSize(512), fileSize(48_200), fileSize(3_240_000), fileSize(24_000_000)]).toEqual(['512 B', '48 KB', '3.2 MB', '24 MB']);
  });
});

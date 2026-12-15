import { describe, expect, it } from 'vitest';
import { readTerminal } from './terminal-wait';

const rule = '─'.repeat(120);
const question = (cursorOnYes: boolean) =>
  [
    rule,
    ' Accessing workspace:',
    '',
    ' /Users/dev/dev/projects/claude-interface',
    '',
    " Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source",
    " project, or work from your team). If not, take a moment to review what's in this folder first.",
    '',
    " Claude Code'll be able to read, edit, and execute files here.",
    '',
    ' Security guide',
    '',
    cursorOnYes ? '   No, exit' : ' ❯ No, exit',
    cursorOnYes ? ' ❯ Yes, I trust this folder' : '   Yes, I trust this folder',
    '',
    ' enter to confirm · esc to cancel',
  ].join('\n');

describe('readTerminal', () => {
  it('reads the folder trust question and where its cursor is', () => {
    expect(readTerminal(question(false))).toEqual({ kind: 'trust', choice: 'no' });
    expect(readTerminal(question(true))).toEqual({ kind: 'trust', choice: 'yes' });
  });

  it('reads claude having exited, with what it said, over the question still on screen', () => {
    const screen = [
      question(false),
      '',
      "Claude Code didn't start because this folder isn't trusted.",
      'Run claude again and choose Yes, or run it in another folder.',
      '',
      'claude exited with code 1',
      '^[[B^[[B',
      '',
      '',
    ].join('\n');
    expect(readTerminal(screen)).toEqual({
      kind: 'exited',
      code: 1,
      reason: "Claude Code didn't start because this folder isn't trusted. Run claude again and choose Yes, or run it in another folder.",
    });
  });

  it('gives anything else as its lines, without the rules that cannot wrap', () => {
    expect(readTerminal(`${rule}\n  Choose a theme\n\n ❯ Dark\n   Light\n${rule}\n`)).toEqual({ kind: 'screen', lines: ['Choose a theme', '❯ Dark', 'Light'] });
  });
});

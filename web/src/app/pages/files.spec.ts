import { describe, expect, it } from 'vitest';
import { aboutFile } from './files';

describe('aboutFile', () => {
  it('names the file, and the line when one is marked, for the question to follow', () => {
    expect(aboutFile('hub/src/chats.ts', null)).toBe('About `hub/src/chats.ts`:');
    expect(aboutFile('hub/src/chats.ts', 12)).toBe('About `hub/src/chats.ts` at line 12:');
    expect(aboutFile('hub/src/chats.ts', 12, 18)).toBe('About `hub/src/chats.ts` at lines 12–18:');
    expect(aboutFile('hub/src/chats.ts', 12, 12)).toBe('About `hub/src/chats.ts` at line 12:');
    expect(aboutFile('hub/src/chats.ts', 12, null, 'origin/release/2.0')).toBe('About `hub/src/chats.ts` on origin/release/2.0 at line 12:');
    expect(aboutFile('hub/src/chats.ts', null, null, 'release/2.0')).toBe('About `hub/src/chats.ts` on release/2.0:');
  });
});

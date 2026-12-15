import { describe, expect, it } from 'vitest';
import { IDLE_MS, using } from './presence';

describe('using', () => {
  const now = 1_000_000;
  const front = { path: '/c/abc-1', visible: true, focused: true, lastInput: now - 1000, now };

  it('is the chat a window shows while someone works in it', () => {
    expect(using(front)).toBe('abc-1');
    expect(using({ ...front, path: '/c/abc-1?x=1' })).toBe('abc-1');
  });

  it("is the workflow open at any of its views, its chat in the middle or docked, and none on a project's", () => {
    expect(using({ ...front, path: '/c/abc-1/schema' })).toBe('abc-1');
    expect(using({ ...front, path: '/c/abc-1/app?x=1' })).toBe('abc-1');
    expect(using({ ...front, path: '/p/proj/schema' })).toBeNull();
    expect(using({ ...front, path: '/c/abc-1/files', focused: false })).toBeNull();
  });

  it('is nothing on a page that is not a chat', () => {
    expect(using({ ...front, path: '/' })).toBeNull();
    expect(using({ ...front, path: '/p/proj/files' })).toBeNull();
  });

  it('is nothing for a window hidden, behind another, or left alone for two minutes', () => {
    expect(using({ ...front, visible: false })).toBeNull();
    expect(using({ ...front, focused: false })).toBeNull();
    expect(using({ ...front, lastInput: now - IDLE_MS })).toBeNull();
    expect(using({ ...front, lastInput: now - IDLE_MS + 1 })).toBe('abc-1');
  });
});

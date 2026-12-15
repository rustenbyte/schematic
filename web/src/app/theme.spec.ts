import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Theme } from './theme';

describe('Theme', () => {
  const root = document.documentElement;
  const meta = (scheme: string) => document.querySelector<HTMLMetaElement>(`meta[media="(prefers-color-scheme: ${scheme})"]`)!;

  beforeEach(() => {
    document.head.innerHTML = `
      <meta name="theme-color" content="#fff" media="(prefers-color-scheme: light)" />
      <meta name="theme-color" content="#000" media="(prefers-color-scheme: dark)" />`;
  });

  afterEach(() => {
    localStorage.clear();
    delete root.dataset['theme'];
    document.head.innerHTML = '';
  });

  it('follows the system until one is chosen', () => {
    const theme = new Theme();
    expect(theme.mode()).toBe('system');
    expect(root.dataset['theme']).toBeUndefined();
    expect([meta('light').content, meta('dark').content]).toEqual(['#fff', '#000']);
  });

  it('pins a theme, its bar colour, and remembers it', () => {
    new Theme().set('dark');
    expect(root.dataset['theme']).toBe('dark');
    expect([meta('light').content, meta('dark').content]).toEqual(['#000', '#000']);
    expect(new Theme().mode()).toBe('dark');
  });

  it('goes back to the system', () => {
    const theme = new Theme();
    theme.set('light');
    theme.set('system');
    expect(root.dataset['theme']).toBeUndefined();
    expect([meta('light').content, meta('dark').content]).toEqual(['#fff', '#000']);
    expect(localStorage.getItem('ci.theme')).toBeNull();
  });

  it('ignores a stored value it does not know', () => {
    localStorage.setItem('ci.theme', 'sepia');
    expect(new Theme().mode()).toBe('system');
  });
});

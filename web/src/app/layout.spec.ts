import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Layout } from './layout';

describe('Layout', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('min-width'), media: query, addEventListener: () => undefined }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('shows the sidebar until it is folded away', () => {
    const layout = new Layout();
    expect(layout.wide()).toBe(true);
    expect(layout.folded()).toBe(false);
  });

  it('folds the sidebar away and back, and remembers it on this device', () => {
    new Layout().fold();
    expect(new Layout().folded()).toBe(true);
    new Layout().fold();
    expect(new Layout().folded()).toBe(false);
    new Layout().fold(true);
    new Layout().fold(true);
    expect(new Layout().folded()).toBe(true);
  });
});

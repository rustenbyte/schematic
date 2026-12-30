import { afterEach, describe, expect, it, vi } from 'vitest';
import { Api } from './api';

describe('Api', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends an attached file past the service worker, as bytes read before', async () => {
    const fetched = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ name: 'kept', size: 4, image: null })));
    vi.stubGlobal('fetch', fetched);
    await new Api().attach('c1', new File(['abcd'], 'a b.jpg'), 'a b.jpg');
    const [url, init] = fetched.mock.calls[0] ?? ['', {}];
    expect(url).toBe('/api/chats/c1/attached?name=a%20b.jpg&ngsw-bypass=1');
    expect(init.body).not.toBeInstanceOf(Blob);
    expect(new TextDecoder().decode(init.body as ArrayBuffer)).toBe('abcd');
  });
});

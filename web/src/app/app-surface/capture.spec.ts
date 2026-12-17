import { describe, expect, it, vi } from 'vitest';
import { base64, canCapture, capture } from './capture';

/** A window whose browser shares a tab (or does not), with a track that stops when told. */
function browser(given: { share?: boolean; crop?: boolean; refuse?: boolean } = {}) {
  const stop = vi.fn();
  const cropTo = vi.fn(async () => undefined);
  const track = { stop, ...(given.crop === false ? {} : { cropTo }) };
  const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
  const getDisplayMedia = vi.fn(async () => {
    if (given.refuse) throw new DOMException('Permission denied', 'NotAllowedError');
    return stream;
  });
  const fromElement = vi.fn(async () => ({}));
  const win = {
    navigator: { mediaDevices: given.share === false ? {} : { getDisplayMedia } },
    ...(given.crop === false && given.share !== false ? {} : { CropTarget: { fromElement } }),
    document,
  } as unknown as Window;
  return { win, stop, cropTo, getDisplayMedia, fromElement };
}

describe('capture', () => {
  it('is there only where the browser shares a tab and crops it to an element', () => {
    expect(canCapture(browser().win)).toBe(true);
    expect(canCapture(browser({ share: false }).win)).toBe(false);
    expect(canCapture(browser({ crop: false }).win)).toBe(false);
  });

  it('says why where it cannot, and asks for nothing', async () => {
    const { win, getDisplayMedia } = browser({ crop: false });
    await expect(capture(document.createElement('iframe'), win)).rejects.toThrow(/Chrome or Edge/);
    expect(getDisplayMedia).not.toHaveBeenCalled();
  });

  it('asks for this tab only, and stops sharing whatever happens', async () => {
    const refused = browser({ refuse: true });
    await expect(capture(document.createElement('iframe'), refused.win)).rejects.toMatchObject({ name: 'NotAllowedError' });

    const shared = browser();
    // The frame drawn needs a video that plays: not in jsdom, so the picture fails after the crop, and the share stops.
    vi.stubGlobal('MediaStream', class {});
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(new Error('no video here'));
    const frame = document.createElement('iframe');
    await expect(capture(frame, shared.win)).rejects.toThrow(/no video here/);
    expect(shared.getDisplayMedia).toHaveBeenCalledWith(expect.objectContaining({ preferCurrentTab: true, audio: false, selfBrowserSurface: 'include', surfaceSwitching: 'exclude' }));
    expect(shared.fromElement).toHaveBeenCalledWith(frame);
    expect(shared.cropTo).toHaveBeenCalled();
    expect(shared.stop).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('gives a picture to the hub in base 64', async () => {
    expect(await base64(new Blob([new Uint8Array([0x52, 0x49, 0x46, 0x46])]))).toBe('UklGRg==');
  });
});

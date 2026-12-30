import { afterEach, describe, expect, it, vi } from 'vitest';
import { isHeic, readable } from './photo';

describe('photo', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('knows a HEIC photo by its type, or by its name where it has no type', () => {
    expect(isHeic(new File(['x'], 'IMG_1', { type: 'image/heic' }))).toBe(true);
    expect(isHeic(new File(['x'], 'IMG_1.HEIC'))).toBe(true);
    // Safari hands over a JPEG under the photo's old name at times: it is one already.
    expect(isHeic(new File(['x'], 'IMG_1.HEIC', { type: 'image/jpeg' }))).toBe(false);
  });

  it('makes a HEIC photo a JPEG, no larger than a phone can draw', async () => {
    vi.stubGlobal('createImageBitmap', async () => ({ width: 8192, height: 6144, close: () => undefined }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: () => undefined } as never);
    let drawn: number[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, done) {
      drawn = [this.width, this.height];
      done(new Blob(['jpeg'], { type: 'image/jpeg' }));
    });
    const made = await readable(new File(['heic'], 'IMG_1.HEIC', { type: 'image/heic' }));
    expect([made.name, made.type]).toEqual(['IMG_1.jpg', 'image/jpeg']);
    expect(drawn).toEqual([4096, 3072]);
  });

  it('leaves any other file as it is, and a photo the browser cannot read', async () => {
    vi.stubGlobal('createImageBitmap', async () => {
      throw new Error('cannot decode');
    });
    const log = new File(['log'], 'build.log');
    const photo = new File(['heic'], 'IMG_1.HEIC', { type: 'image/heic' });
    expect(await readable(log)).toBe(log);
    expect(await readable(photo)).toBe(photo);
  });
});

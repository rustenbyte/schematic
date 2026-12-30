/**
 * A picture of the app as it is on the workbench, marks and drawings included, for the message a drawing goes in: the
 * browser shares this tab (it asks the person each time), the picture is cropped to the app's frame (Region Capture,
 * which refuses any tab but this one), one frame is taken, and the sharing stops. Chrome and Edge on a desktop have
 * what it takes; elsewhere there is no picture, and the drawing goes in words alone.
 */

/** The longest side a picture has: one CSS pixel each up to there, so the boxes in the message are its own. */
export const PICTURE_SIDE = 1568;

type CropTargetLike = object;
type Cropping = { fromElement(element: Element): Promise<CropTargetLike> };
type CroppableTrack = MediaStreamTrack & { cropTo?(target: CropTargetLike): Promise<void> };

/** Whether this browser can take the picture: it shares a tab, and crops to an element of it. */
export function canCapture(win: Window = window): boolean {
  const devices = win.navigator.mediaDevices as MediaDevices | undefined;
  return typeof devices?.getDisplayMedia === 'function' && typeof (win as unknown as { CropTarget?: Cropping }).CropTarget?.fromElement === 'function';
}

/** The size a picture of a frame `width` by `height` CSS pixels is: as big, unless a side is longer than `PICTURE_SIDE`. */
export function pictureSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, PICTURE_SIDE / Math.max(width, height, 1));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** The next frame of a track, as a bitmap. */
async function grab(track: MediaStreamTrack, doc: Document): Promise<ImageBitmap> {
  const video = doc.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = new MediaStream([track]);
  await video.play();
  // A frame drawn after the crop: Region Capture crops the frames that follow it.
  await new Promise<void>((done) => {
    const frames = video as HTMLVideoElement & { requestVideoFrameCallback?: (callback: () => void) => number };
    if (typeof frames.requestVideoFrameCallback === 'function') frames.requestVideoFrameCallback(() => done());
    else setTimeout(done, 120);
  });
  const bitmap = await createImageBitmap(video);
  video.pause();
  video.srcObject = null;
  return bitmap;
}

/** Waits until what changed is on the screen: a frame drawn with it, and the next one begun. A tab not drawn waits a moment. */
function painted(win: Window): Promise<void> {
  return new Promise((done) => {
    win.requestAnimationFrame(() => win.requestAnimationFrame(() => done()));
    setTimeout(done, 300);
  });
}

/**
 * Takes a picture of `frame` as it is on the screen, WebP where the browser makes it (else PNG). It asks the person to
 * share this tab first; a refusal, or a browser that cannot, is an error that says so. The picture is a crop of the tab,
 * so what lies over the frame would be in it: `bare` puts that out of sight once the tab is shared, and back after.
 */
export async function capture(frame: HTMLIFrameElement, win: Window = window, bare?: (on: boolean) => void): Promise<Blob> {
  if (!canCapture(win)) throw new Error('This browser cannot take a picture of the app: Chrome or Edge on a computer can.');
  const options = { video: { displaySurface: 'browser' }, audio: false, preferCurrentTab: true, selfBrowserSurface: 'include', surfaceSwitching: 'exclude' };
  const stream = await win.navigator.mediaDevices.getDisplayMedia(options as DisplayMediaStreamOptions);
  try {
    const track = stream.getVideoTracks()[0] as CroppableTrack | undefined;
    if (track === undefined || typeof track.cropTo !== 'function') throw new Error('The shared screen cannot be cropped to the app.');
    if (bare !== undefined) {
      bare(true);
      await painted(win);
    }
    const target = await (win as unknown as { CropTarget: Cropping }).CropTarget.fromElement(frame);
    // Refused for any tab but this one: what is in the picture is the app, and nothing else.
    await track.cropTo(target);
    const bitmap = await grab(track, win.document);
    const size = pictureSize(frame.clientWidth, frame.clientHeight);
    const canvas = win.document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext('2d');
    if (context === null) throw new Error('The picture could not be drawn.');
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    bitmap.close();
    return await new Promise<Blob>((done, fail) => canvas.toBlob((blob) => (blob === null ? fail(new Error('The picture could not be made.')) : done(blob)), 'image/webp', 0.85));
  } finally {
    bare?.(false);
    for (const track of stream.getTracks()) track.stop();
  }
}

/** A picture's bytes in base 64, as the hub takes them. */
export async function base64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

/** The most pixels a converted photo's longest side has: under what a phone's canvas takes, and more than Claude looks at. */
const LONGEST = 4096;

/** A photo as an iPhone keeps it: HEIC, which neither Claude nor most browsers read. By its type, or its name where it has none. */
export function isHeic(file: File): boolean {
  return /^image\/hei[cf]/i.test(file.type) || (file.type === '' && /\.hei[cf]$/i.test(file.name));
}

/**
 * A file as Claude can read it: a HEIC photo becomes a JPEG, upright, made on this device (Safari reads HEIC). Any
 * other file stays as it is, and so does a photo this browser cannot read.
 */
export async function readable(file: File): Promise<File> {
  if (!isHeic(file)) return file;
  try {
    const photo = await createImageBitmap(file);
    const scale = Math.min(1, LONGEST / Math.max(photo.width, photo.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(photo.width * scale);
    canvas.height = Math.round(photo.height * scale);
    canvas.getContext('2d')?.drawImage(photo, 0, 0, canvas.width, canvas.height);
    photo.close();
    const jpeg = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.9));
    return jpeg === null ? file : new File([jpeg], `${file.name.replace(/\.hei[cf]$/i, '')}.jpg`, { type: 'image/jpeg' });
  } catch {
    return file;
  }
}

import { createHash } from 'node:crypto'

/** An image a tool result held (a screenshot, an image file Claude read), as the hub keeps it. */
export type Image = {
  /** Its SHA-256, so the same picture is kept once. */
  id: string
  type: ImageType
  /** In pixels, where the bytes say; 0 where they do not. */
  width: number
  height: number
  bytes: Buffer
}

export type ImageType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'

/** The most bytes one image may have. */
export const IMAGE_LIMIT = 8 * 1024 * 1024

/**
 * The image these bytes are, by their own signature, never by what the sender says: PNG, JPEG, GIF or WebP, with its
 * size where the header gives it. Undefined for anything else (SVG included: it can carry script).
 */
export function imageOf(bytes: Buffer): Image | undefined {
  const sized = sniff(bytes)
  if (sized === undefined) return undefined
  return { id: createHash('sha256').update(bytes).digest('hex'), ...sized, bytes }
}

function sniff(b: Buffer): { type: ImageType; width: number; height: number } | undefined {
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.toString('latin1', 12, 16) === 'IHDR') {
    return { type: 'image/png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) }
  }
  if (b.length >= 10 && b.toString('latin1', 0, 4) === 'GIF8') {
    return { type: 'image/gif', width: b.readUInt16LE(6), height: b.readUInt16LE(8) }
  }
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { type: 'image/jpeg', ...jpegSize(b) }
  if (b.length >= 16 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    return { type: 'image/webp', ...webpSize(b) }
  }
  return undefined
}

/** A JPEG's size, from its first start-of-frame marker. */
function jpegSize(b: Buffer): { width: number; height: number } {
  let at = 2
  while (at + 9 <= b.length) {
    if (b[at] !== 0xff) break
    const marker = b[at + 1] as number
    if (marker === 0xff) {
      at += 1 // fill byte
      continue
    }
    // SOF0–SOF15, but for DHT (C4), JPG (C8) and DAC (CC), which share the range.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { width: b.readUInt16BE(at + 7), height: b.readUInt16BE(at + 5) }
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2 // markers without a length
      continue
    }
    at += 2 + b.readUInt16BE(at + 2)
  }
  return { width: 0, height: 0 }
}

/** A WebP's size, from its first chunk: lossy (VP8), lossless (VP8L) or extended (VP8X). */
function webpSize(b: Buffer): { width: number; height: number } {
  const chunk = b.toString('latin1', 12, 16)
  if (chunk === 'VP8 ' && b.length >= 30) return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff }
  if (chunk === 'VP8L' && b.length >= 25) {
    const bits = b.readUInt32LE(21)
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
  }
  if (chunk === 'VP8X' && b.length >= 30) return { width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 }
  return { width: 0, height: 0 }
}

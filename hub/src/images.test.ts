import assert from 'node:assert/strict'
import { test } from 'node:test'
import { imageOf } from './images.ts'
import { png } from './testing.ts'

test('a PNG is known by its signature, with its size', () => {
  const image = imageOf(png(1280, 800))
  assert.equal(image?.type, 'image/png')
  assert.deepEqual([image?.width, image?.height], [1280, 800])
  assert.match(image?.id ?? '', /^[0-9a-f]{64}$/)
  assert.equal(imageOf(png(1280, 800))?.id, image?.id, 'the same bytes are the same image')
  assert.notEqual(imageOf(png(800, 1280))?.id, image?.id)
})

test('a JPEG gives its size in its start-of-frame, past the segments before it', () => {
  const app0 = [0xff, 0xe0, 0x00, 0x10, ...Buffer.from('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0]
  const dht = [0xff, 0xc4, 0x00, 0x04, 0x00, 0x00]
  const sof = [0xff, 0xc0, 0x00, 0x11, 8, 0x01, 0xe0, 0x02, 0x80, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]
  const image = imageOf(Buffer.from([0xff, 0xd8, ...app0, ...dht, ...sof, 0xff, 0xd9]))
  assert.deepEqual([image?.type, image?.width, image?.height], ['image/jpeg', 640, 480])
  // One whose frame cannot be found is still an image, of no known size.
  assert.deepEqual([imageOf(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))?.type, imageOf(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))?.width], ['image/jpeg', 0])
})

test('a GIF and the three kinds of WebP give their sizes', () => {
  const gif = Buffer.from([...Buffer.from('GIF89a'), 0x20, 0x00, 0x10, 0x00])
  assert.deepEqual([imageOf(gif)?.type, imageOf(gif)?.width, imageOf(gif)?.height], ['image/gif', 32, 16])
  const webp = (chunk: string, body: number[]) => Buffer.from([...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBP'), ...Buffer.from(chunk), 0, 0, 0, 0, ...body])
  const lossy = webp('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a, 0x90, 0x01, 0x2c, 0x01])
  assert.deepEqual([imageOf(lossy)?.width, imageOf(lossy)?.height], [400, 300])
  const bits = (400 - 1) | ((300 - 1) << 14)
  const lossless = webp('VP8L', [0x2f, bits & 0xff, (bits >> 8) & 0xff, (bits >> 16) & 0xff, (bits >>> 24) & 0xff])
  assert.deepEqual([imageOf(lossless)?.width, imageOf(lossless)?.height], [400, 300])
  const extended = webp('VP8X', [0, 0, 0, 0, 0x8f, 0x01, 0x00, 0x2b, 0x01, 0x00])
  assert.deepEqual([imageOf(extended)?.type, imageOf(extended)?.width, imageOf(extended)?.height], ['image/webp', 400, 300])
})

test('anything else is no image: SVG, text, too little', () => {
  assert.equal(imageOf(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), undefined)
  assert.equal(imageOf(Buffer.from('hello')), undefined)
  assert.equal(imageOf(Buffer.alloc(0)), undefined)
  assert.equal(imageOf(png(1, 1).subarray(0, 20)), undefined)
})

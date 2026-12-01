import 'piu/MC'
import Modules from 'modules'
import { WIDTH, HEIGHT, PATCH, PALETTE, BASE, EYES } from './visitor-face-data'
import { bitmapTarget, prepareRGB565LE } from './bitmap-format'

// A single bitmap keeps the avatar within the host's 8KB Piu display list.
// Replacing the eye strip animates the face without a second draw.
function decode565(rle, pixels, background) {
  const bytes = new Uint8Array(pixels * 2)
  let at = 0
  for (let i = 0; i < rle.length; i += 4) {
    const count = parseInt(rle.slice(i, i + 2), 16)
    const index = parseInt(rle.slice(i + 2, i + 4), 16) * 4
    const low = index === 0 ? background[0] : parseInt(PALETTE.slice(index, index + 2), 16)
    const high = index === 0 ? background[1] : parseInt(PALETTE.slice(index + 2, index + 4), 16)
    for (let run = 0; run < count; run++) { bytes[at++] = low; bytes[at++] = high }
  }
  if (at !== bytes.length) throw new Error('Invalid visitor avatar data')
  return bytes
}

// Exported separately so blink/gaze timing can be tested without starting the device animation clock.
export function faceFrameAt(elapsed, state = 'recognized') {
  const time = Math.max(0, elapsed) % 7000
  const blink = state === 'success' || state === 'done' ? 1200 : 2850
  const at = time - blink
  let eyes = 0
  if (at >= 0 && at < 65) eyes = 1
  else if (at >= 65 && at < 180) eyes = 2
  else if (at >= 180 && at < 245) eyes = 1
  else if (time >= 4200 && time < 4800) eyes = 3
  else if (time >= 5400 && time < 6000) eyes = 4
  // Tiny on-screen movement makes the illustration feel alive; it never commands a physical servo.
  return { eyes, x: time >= 3500 ? 1 : 0, y: time >= 1750 && time < 5250 ? 1 : 0 }
}

export default function createVisitorFace({ left = 110, top = 42, width = WIDTH, height = HEIGHT, state = 'recognized' } = {}) {
  if (width < WIDTH || height < HEIGHT) throw new RangeError('Visitor avatar needs a 100 by 100 pixel area')
  const RuntimeBitmapPort = Modules.importNow('runtime-bitmap-port')
  const Bitmap = Modules.importNow('commodetto/Bitmap')
  if (typeof RuntimeBitmapPort !== 'function' || typeof RuntimeBitmapPort.prototype.drawBitmap !== 'function' ||
      typeof Bitmap !== 'function' || Bitmap.RGB565LE === undefined) throw new Error('Visitor avatar renderer unavailable')
  const target = bitmapTarget(Bitmap)
  const background = state === 'success' || state === 'done' ? [0x07, 0xe9] : [0x64, 0x00]
  let buffers = [decode565(BASE, WIDTH * HEIGHT, background), ...EYES.map(data => decode565(data, PATCH.width * PATCH.height, background))]
  buffers = buffers.map(bytes => prepareRGB565LE(bytes, target))
  let pixels = new Uint8Array(buffers[0])
  let bitmap = new Bitmap(WIDTH, HEIGHT, target.format, pixels.buffer, 0)
  let drawnEyes = -1
  let disposed = false
  const x = Math.floor((width - WIDTH) / 2), y = Math.floor((height - HEIGHT) / 2)
  const port = new RuntimeBitmapPort(null, {
    left, top, width, height, interval: 80,
    Behavior: class extends Behavior {
      onCreate(content) { this.frame = faceFrameAt(0, state); content.interval = 80 }
      onDisplaying(content) { if (!disposed) { content.start(); content.invalidate() } }
      onShow(content) { if (!disposed) { content.start(); content.invalidate() } }
      onUndisplaying(content) { content.stop() }
      onHide(content) { content.stop() }
      onTimeChanged(content) {
        if (disposed) return
        this.frame = faceFrameAt(content.time, state)
        content.invalidate()
      }
      onDraw(content) {
        if (disposed) return
        const frame = this.frame || faceFrameAt(0, state)
        // Fill the exposed edges before shifting the avatar by one pixel.
        content.fillColor(state === 'success' || state === 'done' ? '#EF223A' : '#000D25', 0, 0, width, height)
        if (drawnEyes !== frame.eyes) {
          pixels.set(buffers[0])
          const patch = buffers[frame.eyes + 1]
          for (let row = 0; row < PATCH.height; row++) {
            pixels.set(patch.subarray(row * PATCH.width * 2, (row + 1) * PATCH.width * 2),
              ((PATCH.y + row) * WIDTH + PATCH.x) * 2)
          }
          drawnEyes = frame.eyes
        }
        // RuntimeBitmapPort retains a single deferred bitmap. Compose first, then issue ONE call.
        content.drawBitmap(bitmap, x + frame.x, y + frame.y)
      }
      onDispose(content) {
        content.stop()
        if (disposed) return
        disposed = true
        content.clearBitmap()
        bitmap = undefined
        pixels = undefined
        buffers = undefined
      }
    },
  })
  return port
}

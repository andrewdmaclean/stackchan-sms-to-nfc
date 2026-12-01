import 'piu/MC'
import Modules from 'modules'
import { bitmapTarget, copyRGB565 } from './bitmap-format'

const WIDTH = 160
const HEIGHT = 120
const FRAME_BYTES = WIDTH * HEIGHT * 2
const BACKGROUND = '#ffffff'
const GUIDE = '#ffffff'

// Full-area MainContent for ui.setMain: the caller owns the existing capture loop and frame.close().
export default function createScanScreen({ font = '24px Open Sans', onBack, onMoreTime } = {}) {
  // Load native APIs here so older hosts can fail inside the caller's fallback boundary.
  const RuntimeBitmapPort = Modules.importNow('runtime-bitmap-port')
  const Bitmap = Modules.importNow('commodetto/Bitmap')
  if (typeof RuntimeBitmapPort !== 'function' || typeof RuntimeBitmapPort.prototype.drawBitmap !== 'function' ||
      typeof Bitmap !== 'function' || Bitmap.RGB565LE === undefined) {
    throw new Error('Camera preview renderer unavailable')
  }
  const target = bitmapTarget(Bitmap)
  let bytes = new Uint8Array(FRAME_BYTES)
  let bitmap = new Bitmap(WIDTH, HEIGHT, target.format, bytes.buffer, 0)
  let closed = false
  let hasFrame = false
  let backAction = onBack
  const preview = new RuntimeBitmapPort(null, {
    left: 80, top: 40, width: WIDTH, height: HEIGHT,
    Behavior: class extends Behavior {
      onDraw(port) {
        if (closed) return
        if (hasFrame) port.drawBitmap(bitmap, 0, 0)
        else port.fillColor(BACKGROUND, 0, 0, WIDTH, HEIGHT)
        // Eight corner strokes form a framing guide without covering the QR's center.
        port.fillColor(GUIDE, 4, 4, 14, 2)
        port.fillColor(GUIDE, 4, 4, 2, 14)
        port.fillColor(GUIDE, 142, 4, 14, 2)
        port.fillColor(GUIDE, 154, 4, 2, 14)
        port.fillColor(GUIDE, 4, 114, 14, 2)
        port.fillColor(GUIDE, 4, 102, 2, 14)
        port.fillColor(GUIDE, 142, 114, 14, 2)
        port.fillColor(GUIDE, 154, 102, 2, 14)
      }
    },
  })
  const hint = new Label(null, {
    left: 0, right: 0, top: 164, height: 24,
    style: new Style({ font: '16px Open Sans', color: '#000D25' }), string: 'Hold your phone screen steady',
  })
  const back = new Label(null, {
    left: 8, width: 304, top: 193, height: 40, active: true, skin: new Skin({ fill: '#e9edf3' }),
    style: new Style({ font: '20px Open Sans', color: '#000D25' }), string: 'Back to start',
    Behavior: class extends Behavior { onTouchEnded() { if (!closed) backAction?.(); return true } },
  })
  const more = new Label(null, {
    left: 164, width: 148, top: 193, height: 40, active: false, visible: false, skin: new Skin({ fill: '#EF223A' }),
    style: new Style({ font: '24px Open Sans', color: '#ffffff' }), string: 'More time',
    Behavior: class extends Behavior { onTouchEnded() { if (!closed) onMoreTime?.(); return true } },
  })
  const view = new Container(null, {
    left: 0, right: 0, top: 0, bottom: 0,
    skin: new Skin({ fill: BACKGROUND }),
    Behavior: class extends Behavior {
      onShow() { if (!closed) preview.invalidate() }
      onDispose() { close() }
    },
    contents: [new Label(null, {
      left: 0, right: 0, top: 4, height: 28,
      style: new Style({ font, color: '#000D25' }), string: 'Show the QR from your text',
    }), preview, hint, back, more],
  })
  function close() {
    if (closed) return
    closed = true
    hasFrame = false
    backAction = undefined
    preview.clearBitmap()
    bitmap = undefined
    bytes = undefined
  }
  return {
    view,
    update(frame) {
      if (closed || !frame || frame.width !== WIDTH || frame.height !== HEIGHT || !['rgb565le', 'rgb565be'].includes(frame.imageType)) return
      try {
        const buffer = frame.buffer
        if (!buffer || buffer.byteLength !== FRAME_BYTES) return
        // DataView validates a real readable buffer (including XS HostBuffer) without copying pixels.
        // It rejects array-like impostors before Uint8Array could allocate storage for their contents.
        const readable = new DataView(buffer, 0, FRAME_BYTES)
        // Both transient views own no pixels; copy before the caller releases its disposable camera frame.
        const source = new Uint8Array(readable.buffer, 0, FRAME_BYTES)
        copyRGB565(bytes, source, frame.imageType === 'rgb565be', target)
      } catch { return }
      hasFrame = true
      preview.invalidate()
      return true
    },
    setWarning(warning) {
      if (closed) return
      back.width = warning ? 148 : 304
      more.visible = more.active = Boolean(warning)
      hint.string = warning ? 'Scanning ends in 10 seconds' : 'Hold your phone screen steady'
    },
    setHint(text) { if (!closed) hint.string = text },
    close,
  }
}

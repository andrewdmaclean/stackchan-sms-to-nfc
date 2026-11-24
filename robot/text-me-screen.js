import 'piu/MC'
import codes from 'text-me-qr'

// The "text me your link" screen shown between glances: the robot's SMS number as a QR code (generated at
// build time into text-me-qr.js) above a caption and the number itself, for people who would rather type it. Each horizontal run of dark modules is one fillColor, about
// 150 rectangles for a 21x21 code. The face is hidden meanwhile, which keeps the frame well inside Piu's
// 8 KB display list (long balloon text over the face overflowed it and restarted the robot).
const QUIET = 4 // full white quiet zone, including on the green WhatsApp screen
// Light theme: Ink modules on White, caption in Twilio Red, number in Ink. On the 320x240 screen the QR takes
// the top 150 px (6 px modules for a 21x21 code), then two 24 px lines.
export default function createSMSQRView({ caption, number, font, onTap, channel = 'sms' }) {
  const qr = codes[channel]
  if (!qr) return
  const whatsapp = channel === 'whatsapp'
  const background = whatsapp ? '#128C7E' : '#ffffff'
  const color = whatsapp ? '#ffffff' : '#EF223A'
  const cells = qr.size + QUIET * 2
  const scale = Math.floor((number ? 152 : 176) / cells)
  const side = cells * scale
  const runs = []
  qr.rows.forEach((row, y) => {
    for (let x = 0; x < qr.size;) {
      if (row[x] !== '1') { x++; continue }
      let width = 1
      while (row[x + width] === '1') width++
      runs.push((x + QUIET) * scale, (y + QUIET) * scale, width * scale)
      x += width
    }
  })
  class QRBehavior extends Behavior {
    onDraw(port) {
      port.fillColor('#ffffff', 0, 0, side, side)
      for (let i = 0; i < runs.length; i += 3) port.fillColor('#000D25', runs[i], runs[i + 1], runs[i + 2], scale)
    }
  }
  return new Container(null, {
    left: 0, right: 0, top: 0, bottom: 0, active: true, skin: new Skin({ fill: background }),
    Behavior: class extends Behavior { onTouchEnded() { onTap?.(); return true } },
    contents: [
      new Port(null, { top: number ? 4 : 12, width: side, height: side, Behavior: QRBehavior }),
      new Label(null, { left: 0, right: 0, bottom: number ? 44 : 12, height: 32, style: new Style({ font, color }), string: caption }),
      ...(number ? [new Label(null, { left: 0, right: 0, bottom: 8, height: 32, style: new Style({ font, color: whatsapp ? '#ffffff' : '#000D25' }), string: number })] : []),
    ],
  })
}

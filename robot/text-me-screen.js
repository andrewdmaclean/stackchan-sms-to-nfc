import 'piu/MC'
import Modules from 'modules'
import codes from 'text-me-qr'
import { bitmapTarget, prepareRGB565LE } from './bitmap-format'

const INK = '#000D25', WHITE = '#ffffff'
const COLORS = {
  blue: { stripe: '#006DFF', tint: '#79B8FF', pill: '#174778' },
  red: { stripe: '#B10F23', tint: '#FF8995', pill: '#662838' },
  green: { stripe: '#006B4B', tint: '#59DFA9', pill: '#115444' },
  yellow: { stripe: '#FFD600', tint: '#FFDF54', pill: '#574312' },
}

function welcomeFits(text, style, width, max) {
  const measuredWidth = style.measure?.(text)?.width
  return Number.isFinite(measuredWidth) ? measuredWidth <= width : Array.from(text).length <= max
}

export function welcomeLines(value, style, width, max = 18) {
  const chars = Array.from(String(value || '').trim())
  const whole = chars.join('')
  if (welcomeFits(whole, style, width, max)) return [whole]
  if (chars.length > max * 2) chars.splice(max * 2 - 3, chars.length, '.', '.', '.')
  const middle = Math.ceil(chars.length / 2)
  let split = middle
  let distance = Infinity
  // Prefer a word boundary close to the middle, provided both lines still fit.
  for (let i = 1; i < chars.length; i++) {
    if (chars[i] !== ' ' || Math.abs(i - middle) >= distance) continue
    if (!welcomeFits(chars.slice(0, i).join(''), style, width, max) ||
        !welcomeFits(chars.slice(i + 1).join(''), style, width, max)) continue
    split = i
    distance = Math.abs(i - middle)
  }
  return [chars.slice(0, split).join('').trim(), chars.slice(split).join('').trim()]
}

function createNamePill(lines, style, top, fill) {
  const height = lines.length === 1 ? 26 : 32
  const textWidth = Math.max(...lines.map(line => style.measure?.(line)?.width ?? Array.from(line).length * 12))
  const width = Math.min(308, Math.max(48, Math.ceil(textWidth) + 26))
  const radius = height / 2
  const insets = Array.from({ length: radius }, (_, y) => {
    const distance = radius - y - 0.5
    return Math.round(radius - Math.sqrt(radius * radius - distance * distance))
  })
  return new Port(null, { left: Math.floor((320 - width) / 2), top, width, height,
    Behavior: class extends Behavior {
      onDraw(port) {
        for (let y = 0; y < radius; y++) {
          const inset = insets[y], span = width - inset * 2
          port.fillColor(fill, inset, y, span, 1)
          port.fillColor(fill, inset, height - y - 1, span, 1)
        }
      }
    },
  })
}

export function createWelcomeHeader(name, color, showTitle = true) {
  const text = String(name || 'Twill').trim() || 'Twill'
  const { stripe, tint: nameColor = WHITE, pill = '#29364C' } = COLORS[color] || {}
  let nameStyle = new Style({ font: '20px Open Sans', color: nameColor })
  let lines = [text]
  if (!welcomeFits(text, nameStyle, 304, 15)) {
    nameStyle = new Style({ font: '16px Open Sans', color: nameColor })
    lines = welcomeLines(text, nameStyle, 304)
  }
  const height = showTitle ? 63 : 36
  const nameTop = lines.length === 1 ? (showTitle ? 34 : 5) : (showTitle ? 30 : 1)
  return new Container(null, { left: 0, right: 0, top: 0, height, skin: new Skin({ fill: INK }), contents: [
    ...(stripe ? [new Container(null, { left: 0, top: 0, bottom: 0, width: 5, skin: new Skin({ fill: stripe }) })] : []),
    ...(showTitle ? [new Label(null, {
      left: 8, right: 8, top: 1, height: 29, style: new Style({ font: '24px Open Sans', color: WHITE }), string: 'Make your NFC card',
    })] : []),
    createNamePill(lines, nameStyle, nameTop, pill),
    ...lines.map((string, index) => new Label(null, {
      left: 8, right: 8, top: nameTop + index * 16, height: lines.length === 1 ? 26 : 16, style: nameStyle, string,
    })),
  ] })
}

export function createWelcomeAction(text, onTap, { left = 8, right = 8, primary = false, size = 20 } = {}) {
  return new Label(null, {
    left, right, bottom: 7, height: 40, active: true,
    skin: new Skin({ fill: primary ? '#B10F23' : '#e9edf3' }),
    style: new Style({ font: `${size}px Open Sans`, color: primary ? WHITE : INK }), string: text,
    Behavior: class extends Behavior { onTouchEnded() { onTap?.(); return true } },
  })
}

// The optional button starts the robot camera. The welcome QR is a target for phone cameras.
export default function createSMSQRView({ number, onTap, channel = 'sms', qr: welcomeQR, name = '', color = 'none', retained = false,
  enabled = true, paused = false, available = true, qrEnabled = true, phoneEnabled = true, checking = false } = {}) {
  const qr = welcomeQR === undefined ? codes[channel] : welcomeQR
  const ready = !retained && available && enabled && !paused && (!phoneEnabled || qr)
  const header = createWelcomeHeader(name, color, ready)
  if (!ready) {
    const title = retained ? 'Visit needs staff review' : !enabled ? 'Please use another robot' : paused ? 'Taking a short break' : checking ? 'Connecting...' : 'Waiting for connection'
    const hint = retained ? 'A previous visit is still reserved.' : !enabled || paused ? 'Staff can help with your NFC card.' : 'Please ask staff for help.'
    const label = (text, top, size = 20) => new Label(null, { left: 6, right: 6, top, height: 30,
      style: new Style({ font: `${size}px Open Sans`, color: '#000D25' }), string: text })
    return new Container(null, { left: 0, right: 0, top: 0, bottom: 0, skin: new Skin({ fill: '#ffffff' }), contents: [
      header, label(title, 83, 20), label(hint, 125, 16), label(retained ? 'Ask staff to check this robot.' : 'Your text stays in the waiting list.', 166, 16),
    ] })
  }
  if (!phoneEnabled) {
    const label = (text, top, size = 20, height = 30) => new Label(null, { left: 6, right: 6, top, height,
      style: new Style({ font: `${size}px Open Sans`, color: INK }), string: text })
    const phoneNumber = String(number || '').replace(/^Or text /, '')
    return new Container(null, { left: 0, right: 0, top: 0, bottom: 0, skin: new Skin({ fill: '#ffffff' }), contents: [
      header,
      ...(qrEnabled ? [
        label('1. Text your website to', 76), label(phoneNumber, 106),
        label('2. Scan the QR in our reply.', 149), createWelcomeAction('Scan reply QR', onTap, { primary: true }),
      ] : [
        label('1. Text your website to', 86, 22), label(phoneNumber, 120, 28, 38),
        label('2. Show staff the reply.', 183, 22),
      ]),
    ] })
  }
  if (!Number.isInteger(qr.size) || qr.size < 21 || qr.size > 41 || !Array.isArray(qr.rows) || qr.rows.length !== qr.size) throw new Error('Invalid welcome QR')
  const hex = qr.encoding === 'hex' || qr.rows[0]?.length === Math.ceil(qr.size / 4)
  if (qr.rows.some(row => typeof row !== 'string' || (hex ? !new RegExp(`^[0-9a-f]{${Math.ceil(qr.size / 4)}}$`, 'i').test(row) : !new RegExp(`^[01]{${qr.size}}$`).test(row)))) throw new Error('Invalid welcome QR pixels')
  const Bitmap = Modules.importNow('commodetto/Bitmap')
  const target = bitmapTarget(Bitmap)
  const RuntimeBitmapPort = Modules.importNow('runtime-bitmap-port')
  // Give the phone QR the full body height when there is no reply-scanning button.
  const bounds = qrEnabled ? 123 : 164
  const cells = qr.size + 8, scale = Math.floor(bounds / cells), side = cells * scale
  if (scale < 2) throw new Error('Welcome QR is too dense for the screen')
  const bytes = new Uint8Array(side * side * 2); bytes.fill(255)
  for (let y = 0; y < qr.size; y++) for (let x = 0; x < qr.size; x++) if (hex ? Boolean(parseInt(qr.rows[y][x >> 2], 16) & (1 << (3 - (x & 3)))) : qr.rows[y][x] === '1') {
    for (let py = 0; py < scale; py++) for (let px = 0; px < scale; px++) {
      const i = (((y + 4) * scale + py) * side + (x + 4) * scale + px) * 2
      bytes[i] = 0x64; bytes[i + 1] = 0 // Ink in RGB565LE
    }
  }
  prepareRGB565LE(bytes, target)
  const bitmap = new Bitmap(side, side, target.format, bytes.buffer, 0)
  const inset = Math.floor((bounds - side) / 2)
  const port = new RuntimeBitmapPort(null, { left: 6 + inset, top: (qrEnabled ? 64 : 69) + inset, width: side, height: side,
    Behavior: class extends Behavior { onDraw(port) { port.drawBitmap(bitmap, 0, 0) } },
  })
  const label = (text, top) => new Label(null, {
    left: qrEnabled ? 134 : 176, right: 4, top, height: 26,
    style: new Style({ font: '20px Open Sans', color: INK }), string: text,
  })
  return new Container(null, { left: 0, right: 0, top: 0, bottom: 0, skin: new Skin({ fill: '#ffffff' }), contents: [
    header, port,
    ...(qrEnabled ? [
      label('1. Scan this QR', 75), label('with your phone.', 98),
      label('2. Text your', 131), label('website address.', 154),
      createWelcomeAction('Scan reply QR', onTap),
    ] : [
      label('1. Scan with', 92), label('your phone.', 116),
      label('2. Text your', 160), label('website link.', 184),
    ]),
  ] })
}

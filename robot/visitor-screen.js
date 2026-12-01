import 'piu/MC'
import Modules from 'modules'

const WHITE = '#ffffff', INK = '#000D25', RED = '#EF223A'
const style = (size, color = INK) => new Style({ font: `${size}px Open Sans`, color })
const label = (text, top, size = 20, color = INK, extra = {}) => new Label(null, {
  left: 6, right: 6, top, height: size === 24 ? 30 : 24, style: style(size, color), string: text, ...extra,
})
const action = (text, onTap, { left = 8, right = 8, color = INK, fill = '#e9edf3', size } = {}) => new Label(null, {
  left, right, bottom: 7, height: 40, active: true, skin: new Skin({ fill }), style: style(size || (fill === RED ? 24 : 20), color), string: text,
  Behavior: class extends Behavior { onTouchEnded() { onTap?.(); return true } },
})

export function recoveryFor(text = '') {
  if (/cannot reach server/i.test(text)) return 'connection'
  if (/NFC card written/i.test(text)) return 'written'
  if (/don.t know|not found/i.test(text)) return 'unknown'
  if (/already used|already been written/i.test(text)) return 'used'
  if (/another|elsewhere|in use|^Visit at robot:/i.test(text)) return 'another-robot'
  if (/too slow/i.test(text)) return 'visit-timeout'
  if (/expired/i.test(text)) return 'expired'
  if (/camera|preview|frame/i.test(text)) return 'camera-unavailable'
  if (/key|401|staff/i.test(text)) return 'staff'
  if (/pending|saving cards/i.test(text)) return 'saving'
  return 'offline'
}

// The pictogram uses the same CoreS3 head and flat NFC-card geometry as the mockup.
function placement(top = 66, color = INK) {
  try {
    const createVisitorPlacement = Modules.importNow('visitor-placement')
    return createVisitorPlacement({ left: 88, top, dark: color !== INK })
  } catch (error) {
    trace(`[event] placement artwork unavailable: ${String(error)}\n`)
    // Keep instructions usable on a host without bitmap support.
    return new Port(null, { left: 104, top, width: 112, height: 58,
      Behavior: class extends Behavior { onDraw(port) {
        port.fillColor(color, 28, 20, 56, 38)
        port.fillColor(color === INK ? WHITE : INK, 31, 23, 50, 32)
        port.fillColor(RED, 20, 10, 72, 4)
        port.fillColor(color, 42, 34, 5, 7); port.fillColor(color, 65, 34, 5, 7)
      } },
    })
  }
}

export default function createVisitorScreen({ state, url = '', text = '', onBack, onCancel, onRetry, onKeepGoing } = {}) {
  const dark = ['claiming', 'claimed', 'writing', 'acknowledging'].includes(state)
  const background = state === 'done' ? RED : dark ? INK : WHITE
  const foreground = background === WHITE ? INK : WHITE
  let face, closed = false
  const hasBack = Boolean(onBack)
  const whileOpen = callback => () => { if (!closed) callback?.() }
  onBack = whileOpen(onBack); onCancel = whileOpen(onCancel); onRetry = whileOpen(onRetry); onKeepGoing = whileOpen(onKeepGoing)
  const contents = []
  const addFace = mode => {
    try {
      const createVisitorFace = Modules.importNow('visitor-face')
      face = createVisitorFace({ left: 110, top: 38, width: 100, height: 100, state: mode })
      contents.push(face)
    } catch (error) {
      trace(`[event] visitor face unavailable: ${String(error)}\n`)
      contents.push(label('^    ^', 60, 24, foreground), label('\\____/', 93, 24, foreground))
    }
  }
  if (state === 'claiming') {
    contents.push(label(/^QR read/.test(text) ? 'QR code read!' : 'Starting your visit', 5, 24, foreground)); addFace('recognized')
    contents.push(label('Getting your website...', 142, 20, foreground), label('Wait to place your NFC card.', 205, 16, foreground))
  } else if (state === 'awaiting_card' || state === 'card_left') {
    if (state === 'card_left') {
      const reason = !text || /^Remove/.test(text) ? 'An NFC card is on my head.' : /^Lift/.test(text) ? 'Setup did not finish.' : text
      contents.push(label('Remove the NFC card first', 8, 20), label(reason, 72, 16), label('Lift the NFC card off.', 105, 20), label('Then place your NFC card.', 138, 16))
    } else {
      contents.push(label('Place your NFC card', 5, 24), label('flat on my head', 34, 24), placement(), label(url, 128, 16),
        label(text && !/^Place your|Lay card/.test(text) ? text : 'Keep the NFC card still.', 157, 16))
    }
    contents.push(action('Back', onCancel))
  } else if (state === 'writing' || state === 'acknowledging') {
    contents.push(label('Setting up your NFC card', 8, 20, foreground), placement(47, foreground),
      label('Keep the NFC card flat and still.', 120, 16, foreground), label(state === 'writing' ? 'Saving and checking...' : 'Saving your result...', 160, 20, foreground),
      label('Wait for "NFC card ready".', 210, 16, foreground))
  } else if (state === 'claimed') {
    contents.push(label('Website ready!', 4, 24, WHITE)); addFace('recognized')
    contents.push(label(url, 142, 16, WHITE), label('NFC writing is off.', 168, 16, WHITE), action('Back to start', onBack))
  } else if (state === 'done') {
    contents.push(label('NFC card ready!', 4, 24, WHITE)); addFace('success')
    contents.push(label('Take your NFC card.', 148, 24, WHITE), label('Hold it near your phone.', 184, 24, WHITE))
  } else if (state === 'interrupted') {
    contents.push(label('Visit interrupted', 8, 24), label('An NFC card may be written.', 66, 20),
      label('Ask staff to check it first.', 103, 20), label(text || 'No new visit will start yet.', 141, 16), action('Release visit', onCancel))
  } else if (state === 'interrupted_confirm') {
    contents.push(label('Staff: check the NFC card', 8, 20), label('Check or set aside the NFC card.', 67, 16),
      label('If it works, remove this visit', 101, 16), label('from the staff waiting list after release.', 124, 16),
      action('Back', onKeepGoing, { right: 220 }), action('Staff: release visit', onCancel, { left: 108, fill: RED, color: WHITE, size: 20 }))
  } else if (state === 'cancel' || state === 'cancel_failed') {
    contents.push(label(state === 'cancel_failed' ? 'Could not cancel yet' : 'Cancel this visit?', 8, 24), label(text ? 'Setup is not finished yet.' : 'Your NFC card is unchanged.', 73, 20), label(text ? 'Keep going to retry setup.' : 'You can use your QR code later.', 109, 16),
      action(state === 'cancel_failed' ? 'Try canceling' : 'Cancel visit', onCancel, { right: 164 }), action('Keep going', onKeepGoing, { left: 164, color: WHITE, fill: RED }))
  } else if (state === 'canceling') {
    contents.push(label('Canceling your visit...', 62, 24), label('Please wait a moment.', 110, 20))
  } else if (state === 'card_removed') {
    contents.push(label('Take your NFC card with you', 15, 20), label('Then I am ready for a new visit.', 92, 20))
  } else if (state === 'wifi') {
    contents.push(label('Wi-Fi not connected', 8, 24), label('!', 59, 24, RED),
      label('Ask staff to connect this robot.', 105, 20), label('Your QR code still works.', 140, 16),
      new Container(null, { left: 8, right: 8, top: 190, height: 44, skin: new Skin({ fill: INK }), contents: [
        label('Staff: press RST, then tap', 0, 16, WHITE, { height: 22 }),
        label('Settings within 3 seconds.', 20, 16, WHITE, { height: 22 }),
      ] }))
  } else {
    const kind = state === 'error' ? recoveryFor(text) : state
    const recovery = {
      written: ['Your NFC card is ready', 'Your website is saved.', 'Please ask staff about the text.'],
      unknown: ['I do not know that QR code', 'Text your website again', 'to get a new QR code.'],
      used: ['That QR code was used', 'Want another NFC card?', 'Text your website again.'],
      'visit-timeout': ['This visit timed out', 'Your QR code still works.', 'Go back and scan it again.'],
      expired: ['That QR code has expired', 'Text your website again', 'to get a new QR code.'],
      'another-robot': ['Visit already in progress', /^Visit at robot: /.test(text) ? text.slice(16) : 'Return to your first robot.', 'Finish or cancel there first.'],
      'camera-unavailable': ['Camera is not ready', 'Try again, or use', 'another robot.'],
      staff: ['Please ask staff for help', 'This robot needs attention.', 'Use another robot for now.'],
      saving: ['Saving previous NFC cards', 'Please use another robot.', 'Your QR code still works.'],
      offline: ['I am taking a short break', 'Please use another robot.', 'Your QR code still works.'],
      connection: ['Cannot reach the server', 'Check Wi-Fi or ask staff.', 'Your QR code still works.'],
      stopped: ['Twill is stopped', 'Staff can choose Restart.', ''],
    }[kind] || ['Please try again', 'Your QR code still works.', '']
    contents.push(label(recovery[0], 8, 20), label('!', 54, 24, RED))
    if (kind === 'another-robot' && /^Visit at robot: /.test(text)) {
      const name = text.slice(16)
      contents.push(label(name.slice(0, 13), 91, 20))
      if (name.length > 13) contents.push(label(name.slice(13), 119, 20))
      contents.push(label('Finish or cancel there first.', 156, 16))
    } else contents.push(label(recovery[1], 105, 20), label(recovery[2], 137, 20))
    if (kind === 'camera-unavailable' || kind === 'connection') contents.push(action('Back', onBack, { right: 164 }), action('Try again', onRetry, { left: 164, fill: RED, color: WHITE }))
    else if (kind !== 'stopped' && hasBack) contents.push(action('Back to start', onBack))
  }
  const view = new Container(null, { left: 0, right: 0, top: 0, bottom: 0, skin: new Skin({ fill: background }), contents,
    Behavior: class extends Behavior { onDispose() { close() } },
  })
  function close() { if (closed) return; closed = true; face?.close?.(); face?.behavior?.onUndisplaying?.(face) }
  return { view, close }
}

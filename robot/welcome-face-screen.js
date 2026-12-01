import 'piu/MC'
import Modules from 'modules'
import { createWelcomeAction, createWelcomeHeader, welcomeLines } from './text-me-screen'

const INK = '#000D25', WHITE = '#ffffff'

export default function createWelcomeFaceScreen({ name, color, message = 'Hi! Make an NFC card.', qrEnabled = true,
  phoneEnabled = true, hostFace = true, onShowWelcome, onScanReply } = {}) {
  let closed = false, fallbackFace
  const style = new Style({ font: '16px Open Sans', color: INK })
  const line = (top, height) => new Label(null, { left: 6, right: 6, top, height, style, string: '' })
  const centerLine = line(2, 28)
  const firstLine = line(0, 16)
  const secondLine = line(16, 16)
  const bubble = new Container(null, { left: 12, right: 12, top: 42, height: 32, skin: new Skin({ fill: WHITE }),
    contents: [centerLine, firstLine, secondLine] })
  const tail = new Container(null, { left: 156, top: 74, width: 8, height: 4, skin: new Skin({ fill: WHITE }) })
  function setMessage(text) {
    if (closed) return
    const [first, second] = welcomeLines(text, style, 284)
    centerLine.string = second ? '' : first
    firstLine.string = second ? first : ''
    secondLine.string = second || ''
    bubble.visible = tail.visible = Boolean(first)
  }
  setMessage(message)

  const contents = []
  if (!hostFace) {
    try {
      const createFace = Modules.importNow('visitor-face')
      fallbackFace = createFace({ left: 110, top: 83, width: 100, height: 100, state: 'recognized' })
      contents.push(fallbackFace)
    } catch (error) {
      trace(`[event] welcome face unavailable: ${String(error)}\n`)
      const fallbackStyle = new Style({ font: '24px Open Sans', color: WHITE })
      contents.push(new Label(null, { left: 8, right: 8, top: 100, height: 26, style: fallbackStyle, string: '^     ^' }),
        new Label(null, { left: 8, right: 8, top: 135, height: 26, style: fallbackStyle, string: '\\____/' }))
    }
  }
  const whileOpen = callback => () => { if (!closed) callback?.() }
  contents.push(createWelcomeHeader(name, color, false), bubble, tail,
    createWelcomeAction(phoneEnabled ? 'Show welcome QR' : 'How to start', whileOpen(onShowWelcome),
      { primary: true, right: qrEnabled ? 164 : 8, size: qrEnabled ? 16 : 20 }))
  if (qrEnabled) contents.push(createWelcomeAction('Scan reply QR', whileOpen(onScanReply), { left: 164, size: 16 }))

  const view = new Container(null, { left: 0, right: 0, top: 0, bottom: 0, active: true,
    ...(hostFace ? {} : { skin: new Skin({ fill: INK }) }), contents,
    // Child buttons receive their own touches. The surrounding overlay consumes taps before the host face.
    Behavior: class extends Behavior { onTouchEnded() { return true } },
  })
  return {
    view, setMessage,
    close() {
      if (closed) return
      closed = true
      fallbackFace?.behavior?.onDispose?.(fallbackFace)
    },
  }
}

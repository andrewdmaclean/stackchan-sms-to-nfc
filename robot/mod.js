import Timer from 'timer'
import Preference from 'preference'
import Modules from 'modules'
import config from 'event-config'
import { EventController } from './controller'
import { createPost } from './http'
import { LookAround } from './look-around'

// Shown in the robot's log. Bump per build.
const VERSION = '0.7.0'
const ACTIVE = ['claiming', 'awaiting_card', 'writing', 'acknowledging']
// Values of the host's face-state Emotion; hand names are its built-in on-screen hand animations.
const Emotion = { NEUTRAL: 0, SAD: 2, HAPPY: 3, SLEEPY: 4, DOUBTFUL: 5, HOT: 7 }
// Twilio brand themes: only Twilio Red, Ink and White. `surface` is the face background (and balloon text);
// `content` is the eyes, mouth and balloon. Red attracts attention, dark is the default, light gives pacing.
const RED = [0xef, 0x22, 0x3a], INK = [0x00, 0x0d, 0x25], WHITE = [0xff, 0xff, 0xff]
const Theme = { RED: { surface: RED, content: WHITE }, DARK: { surface: INK, content: WHITE }, LIGHT: { surface: WHITE, content: INK } }
const FACES = {
  looking: [Emotion.NEUTRAL, 'none', Theme.RED], idle: [Emotion.NEUTRAL, 'none', Theme.DARK],
  claiming: [Emotion.DOUBTFUL, 'thinking', Theme.DARK], acknowledging: [Emotion.HAPPY, 'none', Theme.DARK],
  awaiting_card: [Emotion.HAPPY, 'none', Theme.LIGHT], writing: [Emotion.HOT, 'none', Theme.LIGHT],
  done: [Emotion.HAPPY, 'clap', Theme.RED], claimed: [Emotion.HAPPY, 'none', Theme.RED],
  error: [Emotion.SAD, 'none', Theme.DARK], napping: [Emotion.SLEEPY, 'none', Theme.DARK],
}
const BALLOON_LIMIT = 28
// After a guest, Twill is looking for the next QR this soon: long enough to read the result (and dance).
const NEXT_GUEST_MS = { done: 3500, claimed: 5000, error: 3500 }
const CELEBRATE_MS = 3000
const ATTRACT_FACE_MS = 6000 // while waiting: the face and a line this long,
const ATTRACT_QR_MS = 9000 // then the "text me" QR this long. The camera keeps looking throughout.
const FRAME_MS = 250, NAP_FRAME_MS = 1000 // pause between camera frames while looking (cooler while napping)
const SMS_CAPTION = 'Scan me to text your link!'
// The robot's number as people read it: (866) 328-5544 for a US/Canada number, otherwise as configured.
const readableNumber = number => String(number || '').replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3')

let cleanup
export function onContextCreated(robot) {
  cleanup?.()
  // Open Sans 24 px is built into the CoreS3 and simulator hosts (ASCII only). The balloon measures its font
  // when created, so a missing font throws here and the default 12 px font is used instead.
  // Long balloon text overflows Piu's 8 KB display list while drawing ("display list overflowed"): an
  // uncatchable abort that restarts the robot. The face's vector eyes, mouth and hands share that list, so
  // the room left for text varies: 42 characters rendered once, while 42-56 crashed in either font.
  // Every balloon is therefore capped at 28 characters; the full text goes to the log.
  let font = '24px Open Sans'
  const say = message => {
    const text = message.length > BALLOON_LIMIT ? message.slice(0, BALLOON_LIMIT - 3).trimEnd() + '...' : message
    if (text !== message) trace(`[event] balloon shortened: ${message}\n`)
    if (font) {
      try { robot.ui.showBalloon(text, { font }); return }
      catch (error) { trace(`[event] ${font} unavailable: ${String(error)}\n`); font = undefined }
    }
    robot.ui.showBalloon(text)
  }
  if (!robot.camera?.available) {
    say('Event MOD requires the CoreS3 camera.')
    return
  }
  if (config.enableNFCWrite && !device.sensor?.RFID) {
    say('NFC writer requires M5StackChan CoreS3.')
    return
  }
  // express() sets the theme for each mode. The host draws the face background and balloon text in
  // `secondary`, and the features and balloon in `primary`.
  robot.face?.setColor('primary', ...WHITE)
  robot.face?.setColor('secondary', ...RED)
  // The last step reached is kept in flash, so after an unexpected reset the robot can say where it stopped.
  const step = {
    mark(name) { trace(`[event] step: ${name}\n`); try { Preference.set('event', 'step', name) } catch {} },
    clear() { try { Preference.delete('event', 'step') } catch {} },
  }
  const interrupted = Preference.get('event', 'step')
  step.clear()
  // Every robot runs the same build, so each makes up its own station ID once (kept in flash): two robots must
  // never share a station, or both could hold the same guest's claim.
  let id = Preference.get('event', 'id')
  if (!id) {
    id = Math.floor(Math.random() * 0x1000000).toString(16).padStart(6, '0')
    try { Preference.set('event', 'id', id) } catch {}
  }
  const station = `${config.station || 'twill'}-${id}`
  const napAfterMs = (config.napAfterSeconds ?? 180) * 1000
  // While waiting, each time the face comes back between "text me" QRs, the next line.
  const number = readableNumber(config.smsNumber)
  const IDLE_LINES = ['Got a QR? Show me!', ...(number ? [`Text ${number}`] : []), "Hi, I'm Twill!",
    'Text me a link, get a card!', 'I write links to NFC cards!']
  const NAP_TEXT = 'Zzz... show me a QR!'
  let idleLine = 0, decoder, bootTimer, nextTimer, napTimer, celebrateTimer, attractTimer, qrView
  let qrShowing = false, closed = false, waiting = false, napping = false
  const express = state => {
    const [emotion, hands, theme] = FACES[state] ?? FACES.looking
    robot.face?.setEmotion(emotion)
    robot.face?.setColor('primary', ...theme.content)
    robot.face?.setColor('secondary', ...theme.surface)
    robot.ui.setHandAnimation?.(hands)
  }
  const lights = robot.lighting?.led?.head ? robot.lighting : undefined
  // While waiting for a guest, each glance also changes the face: a smile toward the aisle, mostly neutral to the sides.
  const glanceFaces = [Emotion.NEUTRAL, Emotion.NEUTRAL, Emotion.DOUBTFUL, Emotion.HAPPY]
  const onGlance = ahead => {
    if (waiting) robot.face?.setEmotion(ahead ? Emotion.HAPPY : glanceFaces[Math.floor(Math.random() * glanceFaces.length)])
  }
  // config.motion === false keeps the servos untouched (diagnosing resets).
  const lookAround = robot.motion && config.motion !== false ? new LookAround({ motion: robot.motion, schedule: (fn, ms) => Timer.set(fn, ms),
    cancel: timer => Timer.clear(timer), onGlance, log: error => trace(`[event] head motion: ${String(error)}\n`) })
    : { pause: async () => {}, resume: async () => {}, rest: async () => {}, doze: async () => {}, close: async () => {}, dance: async () => false }
  const clearTimers = () => {
    for (const timer of [nextTimer, napTimer, celebrateTimer, attractTimer]) if (timer !== undefined) Timer.clear(timer)
    nextTimer = napTimer = celebrateTimer = attractTimer = undefined
    hideQR()
    lights?.lightOff('head')
  }
  // Between faces, a QR that opens a text to the robot's number (and the number itself). The head holds still so
  // phones can scan it; a guest's QR read by the camera brings the face straight back (clearTimers).
  const showQR = () => {
    try { qrView ??= Modules.importNow('text-me-screen')({ caption: SMS_CAPTION, number: number && `or text ${number}`, font }) }
    catch (error) { trace(`[event] text-me QR unavailable: ${String(error)}\n`); qrView = null }
    if (!qrView) return
    robot.ui.hideBalloon?.()
    robot.ui.setMain(qrView)
    qrShowing = true
    if (!napping) void lookAround.pause() // a napping head stays at rest
  }
  function hideQR() {
    if (!qrShowing) return
    qrShowing = false
    robot.ui.showFace()
  }
  const attract = () => {
    attractTimer = Timer.set(() => {
      attractTimer = undefined
      if (!waiting && !napping) return
      if (qrShowing) {
        hideQR()
        say(napping ? NAP_TEXT : IDLE_LINES[idleLine++ % IDLE_LINES.length])
        if (!napping) void lookAround.resume()
      } else showQR()
      attract()
    }, qrShowing ? ATTRACT_QR_MS : ATTRACT_FACE_MS)
  }
  // Rest the servos when nobody has come by for a while: the head droops and the servos switch off. The camera
  // keeps looking (more slowly), so a guest's QR wakes Twill straight into the flow.
  const nap = () => {
    waiting = false
    napping = true
    express('napping')
    if (!qrShowing) say(NAP_TEXT)
    void lookAround.doze()
    controller.pace(NAP_FRAME_MS)
  }
  // Waiting for the next guest: look around, chat, show the "text me" QR, and keep the camera looking for a claim QR.
  const lookForGuests = () => {
    if (closed) return
    clearTimers()
    waiting = true; napping = false
    express('looking')
    say(IDLE_LINES[0]); idleLine = 1
    attract()
    napTimer = Timer.set(() => { napTimer = undefined; nap() }, napAfterMs)
    void lookAround.resume()
    controller.pace(FRAME_MS)
    void controller.look()
  }
  const celebrate = () => {
    lights?.lightRainbow('head')
    celebrateTimer = Timer.set(() => { celebrateTimer = undefined; lights?.lightOff('head'); robot.ui.setHandAnimation?.('none') }, CELEBRATE_MS)
    void lookAround.pause().then(() => lookAround.dance())
  }
  const receipt = {
    load() { const saved = Preference.get('event', 'receipt'); return saved ? JSON.parse(saved) : undefined },
    save(value) { Preference.set('event', 'receipt', JSON.stringify(value)) },
    clear() { Preference.delete('event', 'receipt') },
  }
  const controller = new EventController({
    camera: robot.camera, post: createPost(config), station, enableNFCWrite: config.enableNFCWrite,
    decode: frame => {
      const started = Date.now()
      try { return decoder.decode(frame) } finally { trace(`[event] decode ${Date.now() - started} ms\n`) }
    },
    makeReader: () => {
      // The stock ST25R3916 driver checks CRC on the tag's 4-bit WRITE ACK.
      // This MOD-local copy fixes that receive setting without reflashing the host.
      const RFID = Modules.importNow('vendor/st25r3916')
      return new RFID({ sensor: { ...device.i2c.internal, io: device.io.SMBus, address: 0x50, hz: 400_000 } })
    },
    report(state, text) {
      trace(`[event] ${state}${text === undefined ? '' : `: ${text}`}\n`)
      if (closed || state === 'looking') return // lookForGuests() already set the scene
      clearTimers()
      waiting = napping = false
      say(text)
      express(state)
      if (ACTIVE.includes(state)) {
        step.mark(state)
        // Network and NFC run with the servos off: the reader's RF field, Wi-Fi/TLS and holding servos together
        // are the suspected cause of resets after a scan.
        void lookAround.rest()
        return
      }
      step.clear()
      if (state === 'done') celebrate()
      else void lookAround.resume()
      // Stopped from the menu: stay stopped until Restart.
      if (state !== 'idle') nextTimer = Timer.set(() => { nextTimer = undefined; lookForGuests() }, NEXT_GUEST_MS[state] ?? NEXT_GUEST_MS.error)
    },
    schedule: (fn, ms) => Timer.set(fn, ms), cancel: timer => Timer.clear(timer),
    receipt, checkpoint: name => step.mark(name), log: message => trace(`[event] ${message}\n`),
  })
  // Staff controls in the menu drawer.
  robot.ui.drawer.addDrawerButton({ key: 'event-restart', label: 'Restart', callback: async () => {
    trace('[event] Restart pressed\n')
    robot.ui.closeDrawer()
    await controller.stop()
    lookForGuests()
  } })
  robot.ui.drawer.addDrawerButton({ key: 'event-stop', label: 'Stop event', callback: () => {
    clearTimers()
    waiting = napping = false
    return controller.stop()
  } })
  cleanup = () => {
    closed = true
    clearTimers()
    if (bootTimer !== undefined) Timer.clear(bootTimer)
    void lookAround.close()
    void controller.stop()
    decoder?.close()
    robot.ui.drawer.removeDrawerButton('event-restart')
    robot.ui.drawer.removeDrawerButton('event-stop')
  }
  trace(`[event] ready; station ${station}; NFC writing ${config.enableNFCWrite ? 'enabled' : 'disabled'}; v${VERSION}\n`)
  express('looking')
  // A reset mid-guest is shown briefly for staff (and logged), then Twill carries on.
  if (interrupted) trace(`[event] previous run reset during: ${interrupted}\n`)
  say(interrupted ? `Reset at: ${interrupted}` : 'Waking up...')
  // Let the screen paint before loading the QR decoder, which blocks for a moment.
  bootTimer = Timer.set(() => {
    bootTimer = undefined
    try {
      const ClaimQRDecoder = Modules.importNow('qr-decoder')
      decoder = new ClaimQRDecoder()
    } catch (error) {
      trace(`[event] QR decoder failed to load: ${String(error)}\n`)
      express('error')
      say('Camera broke. Get staff!')
      return
    }
    lookForGuests()
  }, interrupted ? 3000 : 250)
}

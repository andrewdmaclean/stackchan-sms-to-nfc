import Timer from 'timer'
import Preference from 'preference'
import Modules from 'modules'
import 'piu/MC'
import config from 'event-config'
import { EventController, displayURL } from './controller'
import { createPost } from './http'
import { LookAround } from './look-around'
import hideVisitorChrome from './visitor-chrome'
import { BoothSession } from './booth-session'
import { CHIRPS } from './personality'

const VERSION = '0.12.7'
const SCAN_MS = 45000, WARNING_MS = 35000, RETRY_MS = 20000
const WELCOME_MS = 15000, FACE_MS = 6000, WELCOME_HOLD_MS = 30000
const ACTIVE = ['claiming', 'awaiting_card', 'card_left', 'writing', 'acknowledging', 'canceling', 'cancel_failed']
// Native face-state's existing emotion IDs and hand animations.
const HAPPY = 3, SLEEPY = 4, DOUBTFUL = 5, COLD = 6
const IDLE_ACTS = [
  { message: 'Hello, human!', emotion: HAPPY, notes: CHIRPS.hello },
  { message: 'Wait... what?', emotion: DOUBTFUL, movement: 'doubleTake', notes: CHIRPS.random[1] },
  { message: 'Yaaawn...', emotion: SLEEPY, movement: 'doze', notes: CHIRPS.yawn },
  { message: 'Rock, paper, scissors?', emotion: HAPPY, hands: 'rock-paper-scissors', notes: CHIRPS.random[2] },
  { message: 'Brr! Is it cold in here?', emotion: COLD, notes: CHIRPS.random[3] },
  { message: 'Link in, card out!', emotion: HAPPY, notes: CHIRPS.random[4] },
]
const readableNumber = number => String(number || '').replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3')
let cleanup

export function onContextCreated(robot) {
  cleanup?.()
  let closed = false, scene = 0, mode = 'boot', currentScreen, preview, decoder
  let booth, desired, homeStamp = '', homeChecking = true, celebrateOnIdle = false
  let identityTimer, identityId = Preference.get('event', 'identify')
  let idleTimer, idleSlide, idleRun = 0, nextIdleAct = 0, soundRun = 0, tonePlaying = Promise.resolve()
  let bootTimer, warningTimer, timeoutTimer, retryTimer, removalTimer, invalidFrames = 0, missingFrames = 0
  const clearTimer = timer => { if (timer !== undefined) Timer.clear(timer) }
  const visitorChrome = hideVisitorChrome(robot.ui, message => trace(`[event] ${message}\n`))
  // Muting the host speaker also prevents unrelated host UI/TTS sounds while this MOD runs.
  try { if (robot.audio) robot.audio.volume = 0 } catch (error) { trace(`[event] volume: ${String(error)}\n`) }
  // Reuse the host's battery reader so the MOD does not open another I2C connection.
  let readBatteryLevel
  try { if (Modules.has('battery-status')) readBatteryLevel = Modules.importNow('battery-status') } catch {}
  const lookAround = robot.motion && config.motion !== false ? new LookAround({ motion: robot.motion,
    schedule: (fn, ms) => Timer.set(fn, ms), cancel: timer => Timer.clear(timer), log: error => trace(`[event] head: ${String(error)}\n`) })
    : undefined
  function chirp(notes) {
    if (!robot.audio?.tone || !booth?.desired?.beepVolume || !booth.available()) return
    const run = ++soundRun
    tonePlaying = tonePlaying.then(async () => {
      try {
        for (const [hz, ms] of notes) {
          const volume = booth.desired?.beepVolume
          if (closed || run !== soundRun || !volume || !booth.available()) return
          await robot.audio.tone(hz, ms, volume / 100)
        }
      } catch (error) { trace(`[event] chirp: ${String(error)}\n`) }
    })
  }
  function clearIdle() {
    clearTimer(idleTimer); idleTimer = undefined; idleSlide = undefined
    ++soundRun
    return ++idleRun
  }
  function stopIdle() {
    clearIdle()
    void lookAround?.rest()
  }
  const clearPreview = () => {
    clearTimer(warningTimer); clearTimer(timeoutTimer)
    warningTimer = timeoutTimer = undefined
    preview?.close(); preview = undefined
  }
  const closeScreen = () => { currentScreen?.close?.(); currentScreen = undefined }
  const present = screen => {
    closeScreen(); currentScreen = screen
    robot.ui.hideBalloon?.()
    robot.ui.setHandAnimation?.('none')
    robot.ui.setMain(screen.view || screen)
  }
  const showScreen = (state, text = '') => {
    stopIdle(); clearPreview(); closeScreen()
    const createScreen = Modules.importNow('visitor-screen')
    const website = controller?.claim ? displayURL(controller.claim.url).split(/[/?#]/)[0] : ''
    present(createScreen({ state, text, url: website.length > 24 ? `${website.slice(0, 21)}...` : website,
      onBack: () => { void returnHome() }, onRetry: () => { void startPreview() },
      onCancel: state === 'interrupted' ? () => controller.confirmRecoveryRelease()
        : state === 'interrupted_confirm' ? () => { void controller.releaseInterrupted() }
        : ['cancel', 'cancel_failed'].includes(state) ? () => { void controller.cancelClaim() } : () => {
        if (controller.confirmCancel()) { mode = 'cancel'; showScreen('cancel', controller.writeAttempted ? 'A write was attempted.' : '') }
      },
      onKeepGoing: () => controller.claim?.recovered ? controller.confirmRecoveryRelease() : controller.keepGoing(),
    }))
  }
  const receipt = {
    load() {
      try { const saved = Preference.get('event', 'receipt'); return saved ? JSON.parse(saved) : undefined }
      catch (error) { trace(`[event] unreadable receipt: ${String(error)}\n`); throw new Error('Pending receipt needs staff help.') }
    },
    save(value) { Preference.set('event', 'receipt', JSON.stringify(value)) },
    clear() { Preference.delete('event', 'receipt') },
  }
  const reservation = {
    load() { const saved = Preference.get('event', 'reservation'); return saved ? JSON.parse(saved) : undefined },
    save(value) { Preference.set('event', 'reservation', JSON.stringify(value)) },
    clear() { Preference.delete('event', 'reservation') },
  }
  let id = Preference.get('event', 'id')
  if (!id) { id = Math.floor(Math.random() * 0x1000000).toString(16).padStart(6, '0'); Preference.set('event', 'id', id) }
  const station = `${config.station || 'twill'}-${id}`
  const step = {
    mark(name) { trace(`[event] step: ${name}\n`); try { Preference.set('event', 'step', name) } catch {} },
    clear() { try { Preference.delete('event', 'step') } catch {} },
  }
  const interrupted = Preference.get('event', 'step')
  if (interrupted) trace(`[event] previous run stopped during: ${interrupted}\n`)
  step.clear()
  const post = createPost(config)
  const controller = new EventController({
    camera: robot.camera, station, enableNFCWrite: config.enableNFCWrite !== false, post, receipt, reservation,
    confirmClaim: claim => booth.activate(claim),
    schedule: (fn, ms) => Timer.set(fn, ms), cancel: timer => Timer.clear(timer),
    checkpoint: name => step.mark(name), log: message => trace(`[event] ${message}\n`),
    decode: (frame, options) => decoder.decodeAsync ? decoder.decodeAsync(frame, options) : decoder.decode(frame),
    yieldToUI: () => new Promise(resolve => Timer.set(resolve, 0)),
    onFrame(frame) {
      if (closed || !preview || mode !== 'scanning') return
      if (!frame) { if (++missingFrames >= 8) throw new Error('Camera unavailable: no frames'); return }
      missingFrames = 0
      if (!preview.update(frame)) { if (++invalidFrames >= 4) throw new Error('Camera unavailable: unsupported frames'); return }
      invalidFrames = 0
      if (warningTimer !== undefined) preview.setHint(decoder.observation === 'wrong' ? 'Open the QR attached to my reply' :
        decoder.observation === 'detected' ? 'Hold your phone screen steady' : 'Fit the QR code in the frame')
    },
    makeReader: () => {
      const RFID = Modules.importNow('vendor/st25r3916')
      return new RFID({ sensor: { ...device.i2c.internal, io: device.io.SMBus, address: 0x50, hz: 400_000 } })
    },
    report(state, text) {
      trace(`[event] ${state}${text ? ': ' + text : ''}\n`)
      if (closed || state === 'looking' || state === 'idle') return
      if (state === 'ready') { step.clear(); void returnHome({ celebrate: mode === 'done' }); return }
      ++scene
      mode = state
      showScreen(state, text)
      if (ACTIVE.includes(state)) { step.mark(state); return }
      step.clear()
      if (state === 'error') chirp(CHIRPS.sad)
      if (state === 'done') {
        chirp(CHIRPS.done)
        // Keep the success instructions visible, and protect this NFC card until removal.
        clearTimer(removalTimer)
        removalTimer = Timer.set(() => { removalTimer = undefined; if (!closed && controller.state === 'done') controller.watchRemoval() }, 1500)
      }
    },
  })
  function hasPending() { try { return controller.pending().length > 0 } catch { return true } }
  function homeAvailable() { return !homeChecking && booth?.available() === true }
  function welcomeStamp() { return JSON.stringify([homeChecking, homeAvailable(), desired]) }
  function canAttract() {
    return !closed && mode === 'home' && homeAvailable() && !controller.claim && !hasPending()
  }
  function showIdleFace({ celebrate = false } = {}) {
    if (!canAttract()) return
    const run = clearIdle()
    idleSlide = 'face'
    const isCurrent = () => !closed && run === idleRun && mode === 'home' && booth.available()
    const act = celebrate ? { message: 'Link secured!', emotion: HAPPY, hands: 'clap', movement: 'dance' } : IDLE_ACTS[nextIdleAct++ % IDLE_ACTS.length]
    const hostFace = ['showFace', 'addEffect', 'removeEffect'].every(capability => typeof robot.ui[capability] === 'function')
    const createFace = Modules.importNow('welcome-face-screen')
    const screen = createFace({ name: desired.name, color: desired.color, message: act.message,
      qrEnabled: desired.options.qr, phoneEnabled: desired.options.phone && Boolean(desired.welcome_qr), hostFace,
      onShowWelcome: () => { if (isCurrent()) void showWelcome(WELCOME_HOLD_MS) },
      onScanReply: () => { if (isCurrent()) void startPreview() },
    })
    if (hostFace) {
      closeScreen()
      robot.ui.hideBalloon?.()
      robot.ui.showFace()
      robot.ui.setFaceMotionEnabled?.(true)
      robot.ui.addEffect(screen.view, 'event-welcome-face')
      currentScreen = {
        close() {
          screen.close()
          robot.ui.setHandAnimation?.('none')
          robot.ui.removeEffect(screen.view)
        },
      }
      robot.face?.setEmotion?.(act.emotion)
      robot.ui.setHandAnimation?.(act.hands || 'none')
    } else present(screen)
    if (act.notes) chirp(act.notes)
    if (lookAround && desired.motion === true) {
      if (act.movement === 'doze') void lookAround.pause().then(() => { if (isCurrent()) return lookAround.doze() })
      else if (act.movement) void lookAround.routine(act.movement, isCurrent, act.movement === 'doubleTake')
      else void lookAround.resume()
    }
    idleTimer = Timer.set(() => { if (isCurrent()) void showWelcome() }, FACE_MS)
  }
  async function showWelcome(duration = WELCOME_MS) {
    const wasMoving = idleSlide === 'face' && lookAround && desired?.motion === true
    const run = clearIdle()
    idleSlide = 'welcome'
    if (wasMoving) {
      await lookAround.pause({ forceCenter: true })
      if (closed || run !== idleRun || mode !== 'home') return
      await lookAround.rest()
      if (closed || run !== idleRun || mode !== 'home') return
    }
    const createHome = Modules.importNow('text-me-screen')
    const available = homeAvailable()
    present(createHome({ number: `Or text ${readableNumber(config.smsNumber)}`, name: desired?.name || '',
      available, checking: homeChecking, enabled: desired?.enabled !== false, paused: desired?.paused === true,
      color: desired?.color || 'none', retained: desired?.retained === true,
      qr: desired?.options.phone ? desired.welcome_qr || null : null, phoneEnabled: desired?.options.phone === true,
      qrEnabled: desired?.options.qr === true,
      onTap: () => { if (run === idleRun) void startPreview() },
    }))
    if (canAttract()) idleTimer = Timer.set(() => { if (run === idleRun) showIdleFace() }, duration)
  }
  function home({ celebrate = false } = {}) {
    if (closed) return
    ++scene; mode = 'home'
    stopIdle()
    desired = booth?.desired || desired
    clearPreview(); clearTimer(removalTimer); removalTimer = undefined
    homeStamp = welcomeStamp()
    if (hasPending()) {
      const createScreen = Modules.importNow('visitor-screen')
      present(createScreen({ state: 'saving' })); return
    }
    if (celebrate && canAttract()) showIdleFace({ celebrate: true })
    else void showWelcome()
  }
  function confirmHome(celebrate = false) {
    homeChecking = true
    celebrateOnIdle = celebrate
    home()
    // The last request may still be reporting the old busy state. Queue our idle status behind it.
    void booth.refresh({ fresh: true })
  }
  async function returnHome({ celebrate = false } = {}) {
    const generation = ++scene
    mode = 'leaving'
    stopIdle()
    clearPreview(); closeScreen(); clearTimer(removalTimer); removalTimer = undefined
    clearTimer(identityTimer); identityTimer = undefined
    const stopped = await controller.stop()
    if (!closed && generation === scene && stopped !== false) confirmHome(celebrate)
  }
  function armScanTimeout(screen, generation) {
    clearTimer(warningTimer); clearTimer(timeoutTimer)
    screen.setWarning(false)
    warningTimer = Timer.set(() => {
      warningTimer = undefined
      if (!closed && preview === screen && generation === scene) screen.setWarning(true)
    }, WARNING_MS)
    timeoutTimer = Timer.set(() => {
      timeoutTimer = undefined
      if (!closed && preview === screen && generation === scene) void returnHome()
    }, SCAN_MS)
  }
  async function startPreview() {
    if (closed || !['home', 'error'].includes(mode)) return
    if (!['idle', 'error', 'ready'].includes(controller.state)) return
    if (desired?.options.qr !== true || desired?.retained || hasPending()) return
    const generation = ++scene
    mode = 'checking'
    stopIdle(); closeScreen()
    const online = await networkAvailable()
    if (closed || generation !== scene) return
    if (!online) { mode = 'error'; showScreen('wifi'); return }
    await booth.refresh({ fresh: true })
    if (closed || generation !== scene) return
    if (!booth.available() || booth.desired?.options.qr !== true) { void returnHome(); return }
    if (!robot.camera?.available) { mode = 'error'; showScreen('camera-unavailable'); return }
    if (config.enableNFCWrite !== false && !device.sensor?.RFID) { mode = 'error'; showScreen('staff'); return }
    if (!decoder) {
      try { const Decoder = Modules.importNow('qr-decoder'); decoder = new Decoder() }
      catch (error) { trace(`[event] decoder unavailable: ${String(error)}\n`); mode = 'error'; showScreen('staff'); return }
    }
    mode = 'scanning'; closeScreen(); clearPreview()
    missingFrames = invalidFrames = 0
    try {
      const createScanScreen = Modules.importNow('scan-screen')
      const screen = createScanScreen({ font: '24px Open Sans',
        onBack: () => { if (preview === screen && generation === scene) void returnHome() },
        onMoreTime: () => { if (preview === screen && generation === scene) armScanTimeout(screen, generation) },
      })
      preview = screen
      robot.ui.hideBalloon?.(); robot.ui.setMain(screen.view)
      armScanTimeout(screen, generation)
      if (booth.desired?.motion !== false) await lookAround?.pause({ forceCenter: true })
      if (closed || generation !== scene || preview !== screen) return
      await controller.look()
    } catch (error) {
      if (closed || generation !== scene) return
      trace(`[event] preview unavailable: ${String(error)}\n`)
      clearPreview(); mode = 'error'; showScreen('camera-unavailable')
    }
  }
  async function networkAvailable() {
    // This public host capability reports boot readiness. Later transport failures are distinguished
    // separately: a connected boot result cannot prove the connection is still up.
    try {
      const result = await robot.connectivity?.network?.ready
      return !['skipped', 'failed'].includes(result?.status)
    } catch (error) { trace(`[event] network check failed: ${String(error)}\n`); return false }
  }
  const status = () => {
    const report = {
      state: mode === 'identifying' ? 'identifying' : ['interrupted', 'interrupted_confirm'].includes(controller.state) ? 'error' : mode === 'home' && hasPending() ? 'acknowledging' : mode === 'home' && ['idle', 'error', 'ready'].includes(controller.state) && !controller.claim ? 'idle'
        : ['checking', 'scanning'].includes(mode) ? 'looking' : ['boot', 'error', 'leaving', 'stopped'].includes(mode) ? 'error' : controller.state,
      ...(controller.claim ? { token: controller.claim.token, lease_id: controller.claim.lease_id } : {}),
    }
    // Read only while idle so camera and NFC activity take priority on the shared bus.
    if (report.state === 'idle' && typeof readBatteryLevel === 'function') {
      try {
        const percent = readBatteryLevel()
        if (Number.isInteger(percent) && percent >= 0 && percent <= 100) report.battery_percent = percent
      } catch {} // Keep the heartbeat working even when the hardware reading fails.
    }
    return report
  }
  booth = new BoothSession({ station, version: VERSION, post, status,
    schedule: (fn, ms) => Timer.set(fn, ms), cancel: timer => Timer.clear(timer),
    canAccept: () => !closed && mode === 'home' && ['idle', 'ready', 'error'].includes(controller.state) && !controller.claim && !hasPending(),
    apply(value) {
      desired = value; homeChecking = false
      const celebrate = celebrateOnIdle
      celebrateOnIdle = false
      if (!controller.claim && reservation.load()) { controller.recoverReservation(); return }
      if (mode === 'home' && homeStamp !== welcomeStamp()) home({ celebrate })
    },
    unavailable() { homeChecking = celebrateOnIdle = false; if (!closed && mode === 'home') home() },
    onIdentify: command => {
      if (closed || mode !== 'home' || controller.claim || hasPending() || command.id === identityId) return
      identityId = command.id; try { Preference.set('event', 'identify', identityId) } catch {}
      ++scene; mode = 'identifying'; stopIdle(); clearPreview(); closeScreen()
      const createIdentity = Modules.importNow('identity-screen')
      present(createIdentity(command))
      clearTimer(identityTimer)
      identityTimer = Timer.set(() => { identityTimer = undefined; if (!closed && mode === 'identifying') void returnHome() }, 10000)
    },
    onAssignment: async assignment => {
      if (closed || mode !== 'home' || controller.claim) return
      // Common controller activation confirms the lease before the NFC field can turn on.
      await controller.startToken(assignment.token)
    },
    log: message => trace(`[event] ${message}\n`),
  })
  function scheduleRetry() {
    retryTimer = Timer.set(async () => {
      retryTimer = undefined
      if (closed) return
      if (mode === 'home') {
        try { const waiting = hasPending(); await controller.retryPending(); if (!closed && mode === 'home' && waiting && !hasPending()) confirmHome() } catch (error) { trace(`[event] pending retry: ${String(error)}\n`) }
      }
      if (!closed) scheduleRetry()
    }, RETRY_MS)
  }
  robot.ui.drawer.addDrawerButton({ key: 'event-restart', label: 'Restart', callback: () => { robot.ui.closeDrawer(); return returnHome() } })
  robot.ui.drawer.addDrawerButton({ key: 'event-stop', label: 'Stop event', callback: async () => {
    ++scene; mode = 'stopped'; stopIdle(); clearPreview(); closeScreen(); clearTimer(removalTimer); clearTimer(identityTimer)
    if (await controller.stop() !== false) showScreen('stopped')
  } })
  cleanup = () => {
    closed = true; ++scene; booth.close()
    stopIdle()
    for (const timer of [identityTimer, bootTimer, warningTimer, timeoutTimer, retryTimer, removalTimer]) clearTimer(timer)
    clearPreview(); closeScreen(); void controller.stop({ preserve: true }); void lookAround?.close(); decoder?.close(); visitorChrome.close()
    robot.ui.drawer.removeDrawerButton('event-restart'); robot.ui.drawer.removeDrawerButton('event-stop')
  }
  trace(`[event] ready; station ${station}; v${VERSION}\n`)
  try { if (!controller.recoverReservation()) home() }
  catch (error) { trace(`[event] recovery: ${String(error)}\n`); mode = 'error'; showScreen('staff') }
  bootTimer = Timer.set(() => {
    bootTimer = undefined
    void (async () => { try {
      if (!await networkAvailable()) {
        if (!closed && mode === 'home') { mode = 'error'; showScreen('wifi') }
        return
      }
      if (closed) return
      if (!controller.claim && config.enableNFCWrite !== false && !device.sensor?.RFID) throw new Error('NFC reader needs staff help')
      booth.start()
      void controller.retryPending().catch(error => {
        trace(`[event] pending receipt: ${String(error)}\n`)
        if (!closed && mode === 'home') { mode = 'error'; showScreen('staff') }
      })
      scheduleRetry()
    } catch (error) { if (!closed) { trace(`[event] startup: ${String(error)}\n`); mode = 'error'; showScreen(/camera/i.test(String(error)) ? 'camera-unavailable' : 'staff') } } })()
  }, 250)
}

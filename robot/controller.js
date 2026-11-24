// Platform-neutral event flow; the MOD injects the community camera/RFID APIs.
// QR first: while idle, look() keeps the camera reading frames until a guest holds up their claim QR. The link is
// then claimed and written to the card they tap (immediately, if a card is already on the reader). The camera is
// off before any network or NFC work, and the RF field is on only while a claimed link waits for its card.
// A URL short enough for the robot's speech balloon: no scheme or "www.".
export const displayURL = url => String(url).replace(/^https?:\/\//i, '').replace(/^www\./i, '')
const BUSY = ['claiming', 'awaiting_card', 'writing', 'acknowledging']
const FRAME = { width: 160, height: 120, imageType: 'rgb565le' }
const CLAIM_QR = /^SC1:[A-Za-z0-9_-]{10}$/
const MAX_PENDING = 12 // bound flash usage; pause new writes if the pending queue fills
const UNUSABLE = "Hmm, that card won't work.", LOCKED = 'That card is locked tight!'
// What a guest sees when something fails: short (the balloon holds 28 characters) and saying what to do next.
// The raw error goes to the log.
export function friendlyError(error) {
  const { status } = error, message = String(error.message || error)
  if (/already been written/i.test(message)) return 'That QR was already used!'
  if (/another station/i.test(message)) return 'QR in use at another Twill.'
  if (status === 410 || /expired/i.test(message)) return 'QR expired. Send link again!'
  if (status === 404) return "I don't know that QR code."
  if (status === 401) return 'My key is wrong. Get staff!'
  if (/too slow/i.test(message)) return 'Oops, too slow! Try again.'
  if (/pending card limit/i.test(message)) return 'Saving cards. Try again soon.'
  return 'Oops! A hiccup. Try again?'
}
export class EventController {
  // checkpoint(step) marks progress inside a state, so a reset can be traced to the step it interrupted.
  // report(state, text): text is undefined for 'looking', when the MOD chooses what to say.
  constructor({ camera, decode, post, makeReader, report, schedule, cancel, receipt, station, now = Date.now,
    enableNFCWrite = true, framePause = 250, checkpoint = () => {}, log = () => {}, onFrame = () => {} }) {
    Object.assign(this, { camera, decode, post, makeReader, report, schedule, cancel, receipt, station, now,
      enableNFCWrite, framePause, checkpoint, log, onFrame })
    this.state = 'idle'
    this.generation = 0
  }
  show(state, text) { this.state = state; this.report(state, text) }
  later(fn, ms) { this.timer = this.schedule(() => { this.timer = undefined; return fn() }, ms) }
  cancelTimer() {
    if (this.timer !== undefined) this.cancel(this.timer)
    this.timer = undefined
  }
  pending() {
    const saved = this.receipt.load()
    // Earlier builds persisted one object. Accept it until the next queue update migrates it.
    return saved ? (Array.isArray(saved) ? saved : [saved]) : []
  }
  remember(saved) {
    const queue = this.pending().filter(item => !this.sameReceipt(item, saved))
    if (queue.length >= MAX_PENDING) throw new Error('Pending card limit reached')
    this.receipt.save([...queue, saved])
  }
  sameReceipt(a, b) { return a.token === b.token && a.station === b.station && a.lease_id === b.lease_id }
  forget(saved) {
    const queue = this.pending().filter(item => !this.sameReceipt(item, saved))
    if (queue.length) this.receipt.save(queue)
    else this.receipt.clear()
  }
  closeReader() {
    const reader = this.reader
    this.reader = undefined
    if (reader) { try { reader.configure({ antenna: false }) } finally { reader.close() } }
  }
  async stop() {
    ++this.generation
    this.cancelTimer()
    this.closeReader()
    await this.camera.stop()
    this.show('idle', 'Stopped')
  }
  // The pause between frames while looking: shorter notices a QR sooner, longer runs cooler (naps use 1 s).
  pace(ms) { this.framePause = ms }
  // Look for a claim QR until one is read. A card written earlier whose completion never reached the backend is
  // acknowledged first, quietly: if the backend is still unreachable, looking goes ahead and it is retried next time.
  async look() {
    if (BUSY.includes(this.state) || this.state === 'looking') return
    const generation = ++this.generation
    this.cancelTimer()
    try {
      for (const saved of this.pending()) {
        if (!await this.acknowledge(saved, generation, { quiet: true })) break
        if (generation !== this.generation) return
      }
      if (generation !== this.generation) return
      if (this.pending().length >= MAX_PENDING) throw new Error('Pending card limit reached')
      this.show('looking')
      await this.camera.start(FRAME)
      if (generation === this.generation) this.later(() => this.scan(generation), 0)
    } catch (error) { await this.fail(error, generation) }
  }
  async fail(error, generation) {
    if (generation !== this.generation) return
    this.closeReader()
    try { await this.camera.stop() } catch {}
    this.log(`error: ${String(error.message || error)}${error.status ? ` (HTTP ${error.status})` : ''}`)
    this.show('error', friendlyError(error))
  }
  async scan(generation) {
    if (generation !== this.generation) return
    try {
      const frame = await this.camera.capture(FRAME)
      let payload
      try {
        if (generation !== this.generation) return
        if (frame) payload = this.decode(frame)
        // Frame consumers must copy the image here, before the disposable camera frame is released.
        this.onFrame(frame, payload)
      }
      finally { frame?.close?.() }
      if (generation !== this.generation) return
      if (!CLAIM_QR.test(payload || '')) {
        this.later(() => this.scan(generation), this.framePause)
        return
      }
      // Release the frame and stop capture BEFORE network/NFC work.
      await this.camera.stop()
      if (generation !== this.generation) return
      this.show('claiming', 'QR read! Getting your link')
      const token = payload.slice(4)
      const claim = await this.post('/api/claim', { token, station: this.station })
      this.checkpoint('claim reply received')
      if (generation !== this.generation) return
      if (!/^https?:\/\/\S+$/.test(claim.url || '') || !claim.lease_id || !Number.isFinite(claim.lease_until))
        throw new Error('Invalid claim response')
      this.claim = { ...claim, token }
      if (!this.enableNFCWrite) {
        this.show('claimed', displayURL(claim.url))
        return
      }
      this.checkpoint('loading NFC reader')
      // A fresh reader (full chip set-up) for each write, as in the build that wrote cards reliably.
      this.closeReader()
      this.reader = this.makeReader()
      this.checkpoint('turning on NFC field')
      this.reader.configure({ antenna: true })
      // A card already resting on the reader is written now; otherwise ask for a tap.
      const card = this.reader.inspect()
      if (card?.sak === 0 && card.formatted && card.writable) return await this.write(card, generation)
      this.steady = false
      this.show('awaiting_card', 'Hold your card on my reader!')
      this.later(() => this.pollCard(generation), 250)
    } catch (error) { await this.fail(error, generation) }
  }
  async pollCard(generation) {
    if (generation !== this.generation) return
    try {
      if (this.now() + 10000 >= this.claim.lease_until) throw new Error('Too slow! Start again.')
      let card
      try { card = this.reader.inspect() }
      catch (error) { this.log(`card check failed: ${String(error.message || error)}`) } // card moving: look again
      if (!card) { this.steady = false; this.later(() => this.pollCard(generation), 250); return }
      // Write only once the card is resting: seen on two checks 300 ms apart, not mid-tap.
      if (!this.steady) { this.steady = true; this.later(() => this.pollCard(generation), 300); return }
      if (card.sak !== 0 || !card.formatted || !card.writable) {
        this.show('awaiting_card', card.sak === 0 && card.formatted ? LOCKED : UNUSABLE)
        this.later(() => this.pollCard(generation), 1500)
        return
      }
      await this.write(card, generation)
    } catch (error) { await this.fail(error, generation) }
  }
  // Writing needs a closer, steadier card than reading. Retry twice, 200 ms apart, then ask for another tap;
  // the claim stays reserved for this station, so the guest never has to show the QR again.
  async write(card, generation, attempt = 1) {
    if (generation !== this.generation) return
    const claim = this.claim
    if (attempt === 1) this.show('writing', 'Hold still... writing!')
    try {
      this.reader.writeNDEF({ uri: claim.url })
      const uri = this.reader.readNDEF()?.records?.find(record => record.tnf === 1 && record.type === 'U')?.uri
      if (uri === claim.url) {
        const saved = { token: claim.token, station: this.station, lease_id: claim.lease_id, verified: true, uid: card.uidHex }
        // Persist before attempting the cloud acknowledgement; retries do not write again.
        this.remember(saved)
        this.closeReader()
        return await this.acknowledge(saved, generation)
      }
      this.log(`write attempt ${attempt}: the card read back a different link`)
    } catch (error) {
      this.log(`write attempt ${attempt} failed: ${String(error.message || error)}`)
      // The driver checks the size before writing anything: no retry helps, but a bigger card (NTAG215/216) will.
      if (/too large/i.test(String(error.message))) {
        this.show('awaiting_card', 'Link too long for that card!')
        this.steady = false
        this.later(() => this.pollCard(generation), 1500)
        return
      }
    }
    if (attempt < 3) { this.later(() => this.write(card, generation, attempt + 1), 200); return }
    this.show('awaiting_card', 'Hold it still and tap again!')
    this.steady = false
    this.later(() => this.pollCard(generation), 500)
  }
  // Tell the backend the card is written (it numbers the card and texts the guest). The card already works, so a
  // failure here never holds the guest up: the receipt is kept and retried quietly before the next look.
  async acknowledge(saved, generation, { quiet = false } = {}) {
    if (!quiet) this.show('acknowledging', 'Card written! Saving...')
    let reply
    try { reply = await this.post('/api/complete', saved) }
    catch (error) {
      // Network errors, 5xx, 408 and 429 keep the receipt. Any other 4xx is final (reservation or code expired,
      // backend redeployed): drop the receipt rather than retry it forever. The guest only misses the card number
      // and the thank-you text.
      const { status } = error
      if (!(status >= 400 && status < 500 && status !== 408 && status !== 429)) {
        this.log(`completion not saved yet: ${String(error.message || error)}`)
        if (!quiet && generation === this.generation) this.show('done', 'Yay! Your card is ready!')
        return false
      }
      this.log(`completion refused (${status}): ${String(error.message || error)}`)
    }
    this.forget(saved)
    if (!quiet && generation === this.generation)
      this.show('done', Number.isInteger(reply?.card) ? `Yay! Card #${reply.card} today!` : 'Yay! Your card is ready!')
    return true
  }
}

// Platform-neutral event flow; the MOD injects the community camera/RFID APIs.
// The MOD calls look() only after the visitor starts scanning. A recognized QR reserves its website, then a
// freshly placed NFC card is written and read back. Camera frames stop before network/NFC work; idle robots
// cannot consume passing QR codes. A card already on the reader must be removed first.
// Compact website display: no scheme or "www.".
export const displayURL = url => String(url).replace(/^https?:\/\//i, '').replace(/^www\./i, '')
const BUSY = ['claiming', 'awaiting_card', 'card_left', 'canceling', 'cancel_failed', 'writing', 'acknowledging']
const FRAME = { width: 160, height: 120, imageType: 'rgb565le' }
const CLAIM_QR = /^SC1:[A-Za-z0-9_-]{10}$/
const MAX_PENDING = 12 // bound flash usage; pause new writes if the pending queue fills
const UNUSABLE = 'That NFC card is unsupported.', LOCKED = 'That NFC card is locked.'
// Stable recovery categories for the native visitor screens. Raw errors remain in the log.
export function friendlyError(error) {
  const { status } = error, message = String(error.message || error)
  if (error.kind === 'network') return 'Cannot reach server. Check Wi-Fi.'
  if (/ST25R3916|oscillator|NFC reader/i.test(message)) return 'NFC reader needs staff help.'
  if (/camera|preview|frame/i.test(message)) return 'Camera unavailable. Try again.'
  const activeRobot = /^(.{1,24}) is already helping you\./.exec(message)
  if (activeRobot) return `Visit at robot: ${activeRobot[1]}`
  if (/staff|receipt/i.test(message)) return 'Please ask staff for help.'
  if (/already been written|already used/i.test(message)) return 'That code was already used!'
  if (/another station|another robot|in use|occupied|already helping/i.test(message)) return 'Visit at another robot.'
  if (status === 429) return 'Too many tries. Wait a minute.'
  if (status === 410 || /expired/i.test(message)) return 'Code expired. Text link again.'
  if (status === 404) return "Code not found. Check your text."
  if (status === 401) return 'My key is wrong. Get staff!'
  if (/too slow/i.test(message)) return 'Oops, too slow! Try again.'
  if (/pending card limit|saving previous NFC cards/i.test(message)) return 'Saving cards. Try again soon.'
  return 'Oops! A hiccup. Try again?'
}
export class EventController {
  // checkpoint(step) marks progress inside a state, so a reset can be traced to the step it interrupted.
  // report(state, text): text is undefined for 'looking', when the MOD chooses what to say.
  constructor({ camera, decode, post, makeReader, report, schedule, cancel, receipt, station, now = Date.now,
    enableNFCWrite = true, framePause = 150, checkpoint = () => {}, log = () => {}, onFrame = () => {},
    yieldToUI = () => Promise.resolve(), previewInterval = 200, confirmClaim = async () => {}, reservation }) {
    Object.assign(this, { camera, decode, post, makeReader, report, schedule, cancel, receipt, station, now,
      enableNFCWrite, framePause, checkpoint, log, onFrame, yieldToUI, previewInterval, confirmClaim, reservation })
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
    const queue = saved ? (Array.isArray(saved) ? saved : [saved]) : []
    if (queue.some(item => !item || typeof item.token !== 'string' || typeof item.station !== 'string' || typeof item.lease_id !== 'string' || item.verified !== true))
      throw new Error('Pending receipt needs staff help.')
    return queue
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
  saveReservation(claim, phase = 'reserved') {
    this.reservation?.save({ token: claim.token, station: this.station, url: claim.url,
      lease_id: claim.lease_id, lease_until: claim.lease_until, phase })
  }
  clearReservation(claim) {
    const saved = this.reservation?.load()
    if (saved && this.sameReceipt(saved, { ...claim, station: this.station })) this.reservation.clear()
  }
  recoverReservation() {
    const saved = this.reservation?.load()
    if (!saved) return false
    if (saved.station !== this.station || !/^[A-Za-z0-9_-]{10}$/.test(saved.token || '') ||
        typeof saved.lease_id !== 'string' || !saved.lease_id || !/^https?:\/\/\S+$/.test(saved.url || '') ||
        !['reserved', 'writing'].includes(saved.phase)) throw new Error('Interrupted visit needs staff help.')
    this.closeReader()
    this.claim = { ...saved, recovered: true }
    const verified = this.pending().find(item => this.sameReceipt(item, saved))
    if (verified) { this.claim.verified = true; this.show('done', 'Your NFC card is ready.'); return true }
    this.cancelPrompt = true
    this.writeAttempted = saved.phase === 'writing'
    this.show('interrupted')
    return true
  }
  confirmRecoveryRelease() {
    if (!this.claim?.recovered || this.claim.verified || !['interrupted', 'interrupted_confirm'].includes(this.state)) return false
    this.show(this.state === 'interrupted' ? 'interrupted_confirm' : 'interrupted')
    return true
  }
  async releaseInterrupted() {
    if (!this.claim?.recovered || this.claim.verified || this.state !== 'interrupted_confirm') return false
    if (this.pending().some(item => this.sameReceipt(item, { ...this.claim, station: this.station }))) return false
    this.closeReader(); this.show('canceling', 'Releasing interrupted visit...')
    const generation = this.generation
    if (await this.releaseReservation()) { if (generation === this.generation) this.show('ready'); return true }
    if (generation === this.generation) this.show('interrupted', 'Could not release. Try again.')
    return false
  }
  closeReader() {
    const reader = this.reader
    this.reader = undefined
    if (reader) {
      try { reader.configure({ antenna: false }) } catch (error) { this.log(`NFC field shutdown: ${String(error)}`) }
      try { reader.close() } catch (error) { this.log(`NFC reader close: ${String(error)}`) }
    }
  }
  async stop({ preserve = false } = {}) {
    let release = Boolean(this.claim) && !this.claim.verified
    try { release = release && !this.pending().some(saved => saved.token === this.claim.token) }
    catch (error) { release = false; this.log(`receipt needs attention: ${String(error)}`) }
    ++this.generation
    this.cancelTimer()
    this.closeReader()
    try { await this.camera?.stop?.() } catch (error) { this.log(`camera shutdown: ${String(error)}`) }
    if (preserve) return true
    if (this.claim?.recovered && !this.claim.verified) { this.show('interrupted'); return false }
    if (release && !await this.releaseReservation()) { this.cancelPrompt = true; this.show('cancel_failed'); return false }
    if (this.claim?.verified) this.claim = undefined
    this.show('idle', 'Stopped')
    return true
  }
  // The pause between frames while looking: shorter notices a QR sooner, longer runs cooler (naps use 1 s).
  pace(ms) { this.framePause = ms }
  // Look for a claim QR until one is read. A card written earlier whose completion never reached the backend is
  // acknowledged first, quietly: if the backend is still unreachable, looking goes ahead and it is retried next time.
  async look() {
    if (BUSY.includes(this.state) || this.state === 'looking') return
    const generation = ++this.generation
    this.cancelTimer()
    this.closeReader()
    try {
      for (const saved of this.pending()) {
        if (!await this.acknowledge(saved, generation, { quiet: true })) throw new Error('Saving previous NFC cards')
        if (generation !== this.generation) return
      }
      if (generation !== this.generation) return
      if (this.pending().length >= MAX_PENDING) throw new Error('Pending card limit reached')
      this.show('looking')
      // The host's persistent start() disables its touch panel until stop(). capture() supports
      // inactive one-shot use, lazily starts the native camera and restores touch after each frame.
      // Keep that wrapper inactive so Back and More time remain physically tappable between frames.
      if (generation === this.generation) this.later(() => this.scan(generation), 0)
    } catch (error) { await this.fail(error, generation) }
  }
  async fail(error, generation) {
    if (generation !== this.generation) return
    this.closeReader()
    try { await this.camera.stop() } catch {}
    if (generation !== this.generation) return
    this.log(`error: ${String(error.message || error)}${error.status ? ` (HTTP ${error.status})` : ''}`)
    this.show('error', friendlyError(error))
  }
  async scan(generation) {
    if (generation !== this.generation) return
    try {
      const frame = await this.camera.capture(FRAME)
      let payload, snapshot
      try {
        if (generation !== this.generation) return
        // Paint first, then release the hardware frame. Cooperative decoding owns a separate snapshot
        // so fresh preview captures cannot exhaust the native camera's small frame pool.
        this.onFrame(frame, payload)
        this.previewAt = this.now()
        if (frame) snapshot = { width: frame.width, height: frame.height, imageType: frame.imageType,
          buffer: frame.buffer ? new Uint8Array(new Uint8Array(frame.buffer)).buffer : undefined }
      }
      finally { frame?.close?.() }
      await this.yieldToUI()
      if (generation !== this.generation) return
      if (snapshot) {
        try { payload = await this.decode(snapshot, { yield: () => this.refreshPreview(generation) }) }
        finally { snapshot = undefined }
      }
      if (generation !== this.generation) return
      if (!CLAIM_QR.test(payload || '')) {
        this.later(() => this.scan(generation), this.framePause)
        return
      }
      // Commit the recognized UI state immediately, so Back/preview timeout cannot race asynchronous camera
      // shutdown. The frame is already released; capture still stops BEFORE any network/NFC work.
      this.show('claiming', 'QR read! Getting your link')
      await this.camera.stop()
      if (generation !== this.generation) return
      await this.requestClaim('/api/claim', { token: payload.slice(4), station: this.station }, generation)
    } catch (error) { await this.fail(error, generation) }
  }
  // All entry methods converge before activation and fresh NFC-card placement.
  async startToken(token) {
    if (!/^[A-Za-z0-9_-]{10}$/.test(token || '')) return false
    return this.startRequest('/api/claim', { token, station: this.station }, 'Getting your website...')
  }
  async startRequest(path, data, text) {
    if (!['idle', 'error', 'ready'].includes(this.state) || (this.claim && !this.claim.verified)) return false
    const generation = ++this.generation
    this.cancelTimer(); this.closeReader()
    this.show('claiming', text)
    try {
      for (const saved of this.pending()) {
        if (!await this.acknowledge(saved, generation, { quiet: true })) throw new Error('Saving previous NFC cards')
        if (generation !== this.generation) return false
      }
      if (this.pending().length >= MAX_PENDING) throw new Error('Pending card limit reached')
      await this.camera?.stop?.()
      if (generation !== this.generation) return false
      await this.requestClaim(path, data, generation)
      return generation === this.generation && this.state !== 'error'
    } catch (error) {
      await this.fail(error, generation)
      return false
    }
  }
  async requestClaim(path, data, generation) {
    const reply = await this.post(path, data)
    this.checkpoint('claim reply received')
    const token = reply.token || data.token
    if (!/^[A-Za-z0-9_-]{10}$/.test(token || '') || !/^https?:\/\/\S+$/.test(reply.url || '') ||
        !reply.lease_id || !Number.isFinite(reply.lease_until)) throw new Error('Invalid claim response')
    const claim = { ...reply, token }
    if (generation !== this.generation) {
      // A late response owns a server slot even though its old screen is gone.
      try { await this.post('/api/release', { token, station: this.station, lease_id: claim.lease_id }) }
      catch (error) {
        this.log(`late claim release needs staff: ${String(error)}`)
        if (!this.claim) {
          this.claim = { ...claim, recovered: true }; this.cancelPrompt = true
          try { this.saveReservation(claim) } catch (savedError) { this.log(`reservation needs staff: ${String(savedError)}`) }
          this.show('interrupted', 'Could not release. Ask staff.')
        }
      }
      return
    }
    this.claim = claim
    try { this.saveReservation(claim) }
    catch (error) {
      this.log(`reservation save failed: ${String(error)}`)
      await this.releaseReservation()
      throw new Error('Visit could not be saved. Ask staff.')
    }
    await this.confirmClaim(claim)
    if (generation !== this.generation || this.claim !== claim) return
    if (!this.enableNFCWrite) { this.show('claimed', displayURL(claim.url)); return }
    this.checkpoint('loading NFC reader')
    this.closeReader()
    this.reader = this.makeReader()
    this.checkpoint('turning on NFC field')
    this.reader.configure({ antenna: true })
    const card = this.reader.inspect()
    this.mustRemove = Boolean(card)
    this.clearChecks = 0; this.steady = undefined; this.cancelPrompt = false; this.writeAttempted = false
    this.show(this.mustRemove ? 'card_left' : 'awaiting_card', this.mustRemove ? 'Remove the NFC card first' : 'Place your NFC card flat on my head')
    this.later(() => this.pollCard(generation), 250)
  }
  async refreshPreview(generation) {
    await this.yieldToUI()
    if (generation !== this.generation || this.state !== 'looking') throw new Error('Scan canceled')
    if (this.now() - this.previewAt < this.previewInterval) return
    const frame = await this.camera.capture(FRAME)
    try {
      if (generation !== this.generation) throw new Error('Scan canceled')
      this.onFrame(frame)
      this.previewAt = this.now()
    } finally { frame?.close?.() }
    await this.yieldToUI()
    if (generation !== this.generation) throw new Error('Scan canceled')
  }
  async pollCard(generation) {
    if (generation !== this.generation) return
    try {
      if (this.now() + 10000 >= this.claim.lease_until) throw new Error('Too slow! Start again.')
      if (this.cancelPrompt) { this.later(() => this.pollCard(generation), 250); return }
      let card
      try { card = this.reader.inspect() }
      catch (error) { this.log(`card check failed: ${String(error.message || error)}`); this.later(() => this.pollCard(generation), 250); return } // unreadable is not proof of removal
      if (this.mustRemove) {
        this.clearChecks = card ? 0 : this.clearChecks + 1
        if (this.clearChecks >= 2) {
          this.mustRemove = false; this.clearChecks = 0; this.steady = undefined
          this.show('awaiting_card', 'Place your NFC card flat on my head')
        }
        this.later(() => this.pollCard(generation), 250); return
      }
      if (!card) { this.steady = undefined; this.later(() => this.pollCard(generation), 250); return }
      // Write only once the card is resting: seen on two checks 300 ms apart, not mid-tap.
      const identity = card.uidHex || 'present'
      if (this.steady !== identity) { this.steady = identity; this.later(() => this.pollCard(generation), 300); return }
      if (card.sak !== 0 || !card.formatted || !card.writable) {
        this.show('awaiting_card', card.sak === 0 && card.formatted ? LOCKED : UNUSABLE)
        this.later(() => this.pollCard(generation), 1500)
        return
      }
      await this.write(card, generation)
    } catch (error) { await this.fail(error, generation) }
  }
  // Pause polling while the visitor decides whether to cancel, so a newly placed NFC card cannot
  // start writing underneath the confirmation screen.
  confirmCancel() {
    if (!['awaiting_card', 'card_left'].includes(this.state)) return false
    this.cancelPrompt = true
    this.steady = undefined
    return true
  }
  async keepGoing() {
    if (!this.cancelPrompt) return
    const generation = this.generation
    const refresh = this.state === 'cancel_failed'
    // A release may have reached the server even when its reply was lost. Reclaim the token before
    // resuming, so an ambiguous cancellation can never write with an obsolete or reassigned lease.
    if (refresh) {
      const token = this.claim.token
      this.show('claiming', 'Getting your website...')
      try {
        const claim = await this.post('/api/claim', { token, station: this.station, lease_id: this.claim.lease_id })
        if (generation !== this.generation) return
        if (!/^https?:\/\/\S+$/.test(claim.url || '') || !claim.lease_id || !Number.isFinite(claim.lease_until))
          throw new Error('Invalid claim response')
        this.claim = { ...claim, token }
        this.saveReservation(this.claim)
        await this.confirmClaim(this.claim)
      } catch (error) { await this.fail(error, generation); return }
    }
    if (generation !== this.generation) return
    this.cancelPrompt = false
    try {
      const reopen = !this.reader
      if (reopen) { this.reader = this.makeReader(); this.reader.configure({ antenna: true }) }
      this.steady = undefined
      this.show(this.mustRemove ? 'card_left' : 'awaiting_card', this.mustRemove ? 'Remove the NFC card first' : 'Place your NFC card flat on my head')
      if (reopen) this.later(() => this.pollCard(generation), 250)
    } catch (error) { await this.fail(error, generation) }
  }
  async releaseReservation() {
    const claim = this.claim
    if (!claim) return true
    try {
      await this.post('/api/release', { token: claim.token, station: this.station, lease_id: claim.lease_id, ...(claim.recovered ? { recovery: true } : {}) })
      this.clearReservation(claim)
      if (this.claim === claim) this.claim = undefined
      return true
    } catch (error) { this.log(`release not saved: ${String(error.message || error)}`); return false }
  }
  async cancelClaim() {
    if (!['awaiting_card', 'card_left', 'cancel_failed'].includes(this.state)) return false
    this.cancelPrompt = true
    this.cancelTimer()
    this.closeReader()
    this.show('canceling', 'Canceling your visit...')
    const generation = this.generation
    if (await this.releaseReservation()) {
      if (generation === this.generation) this.show('ready')
      return true
    }
    if (generation !== this.generation) return false
    // A failed cancel must never silently resume writing. The NFC field stays off until the visitor
    // explicitly chooses Keep going; another cancel attempt is safe and idempotent on the same lease.
    this.cancelPrompt = true
    this.show('cancel_failed', this.writeAttempted ? 'A write was attempted.' : '')
    return false
  }
  // A finished NFC card remains protected until two empty reader checks confirm removal.
  // Reopening a reader here does not write or touch any existing NDEF contents.
  watchRemoval() {
    if (!['done', 'claimed'].includes(this.state)) return
    this.cancelTimer()
    const generation = this.generation
    try {
      this.closeReader(); this.reader = this.makeReader(); this.reader.configure({ antenna: true })
    } catch (error) { this.log(`removal check unavailable: ${String(error)}`); this.show('error', 'NFC reader needs staff help.'); return }
    let empty = 0
    const check = () => {
      if (generation !== this.generation) return
      try { empty = this.reader.inspect() ? 0 : empty + 1 }
      catch (error) { empty = 0; this.log(`removal check failed: ${String(error)}`) }
      if (empty >= 2) { this.closeReader(); this.claim = undefined; this.show('ready'); return }
      this.later(check, 350)
    }
    this.later(check, 1000)
  }
  async retryPending() {
    if (BUSY.includes(this.state) || ['looking', 'card_left', 'canceling', 'cancel_failed'].includes(this.state)) return
    const generation = this.generation
    for (const saved of this.pending()) {
      if (!await this.acknowledge(saved, generation, { quiet: true }) || generation !== this.generation) break
    }
  }
  // Writing needs a closer, steadier card than reading. Retry twice, 200 ms apart, then ask for another tap;
  // the claim stays reserved for this station, so the guest never has to show the QR again.
  async write(card, generation, attempt = 1) {
    if (generation !== this.generation) return
    const claim = this.claim
    let verified = false
    try { this.saveReservation(claim, 'writing') }
    catch (error) { this.closeReader(); this.log(`write intent not saved: ${String(error)}`); this.show('error', 'Visit could not be saved. Ask staff.'); return }
    if (attempt === 1) this.show('writing', 'Hold still... writing!')
    try {
      this.writeAttempted = true
      this.reader.writeNDEF({ uri: claim.url })
      const uri = this.reader.readNDEF()?.records?.find(record => record.tnf === 1 && record.type === 'U')?.uri
      if (uri === claim.url) {
        verified = true
        claim.verified = true // Protect a finished NFC card even if flash persistence fails next.
        const saved = { token: claim.token, station: this.station, lease_id: claim.lease_id, verified: true, uid: card.uidHex }
        // Persist before attempting the cloud acknowledgement; retries do not write again.
        this.remember(saved)
        this.closeReader()
        return await this.acknowledge(saved, generation)
      }
      this.log(`write attempt ${attempt}: the card read back a different link`)
    } catch (error) {
      if (verified) {
        this.closeReader()
        this.log(`verified NFC card could not be recorded: ${String(error)}`)
        this.show('error', 'NFC card written. Ask staff.')
        return
      }
      this.log(`write attempt ${attempt} failed: ${String(error.message || error)}`)
      // The driver checks the size before writing anything: no retry helps, but a bigger card (NTAG215/216) will.
      if (/too large|unsupported.*layout|locked/i.test(String(error.message))) {
        this.mustRemove = true; this.clearChecks = 0; this.steady = undefined
        this.show('card_left', /too large/i.test(error.message) ? 'NFC card is too small.' : /locked/i.test(error.message) ? LOCKED : UNUSABLE)
        this.later(() => this.pollCard(generation), 250)
        return
      }
    }
    if (attempt < 3) { this.later(() => this.write(card, generation, attempt + 1), 200); return }
    this.show('card_left', 'Lift your NFC card and retry.')
    this.mustRemove = true; this.clearChecks = 0
    this.steady = undefined
    this.later(() => this.pollCard(generation), 500)
  }
  // Tell the backend the card is written (it numbers the card and texts the guest). The card already works, so a
  // failure here never holds the guest up: the receipt is kept and retried quietly before the next look.
  async acknowledge(saved, generation, { quiet = false } = {}) {
    if (!quiet) this.show('acknowledging', 'Card written! Saving...')
    let reply
    try { reply = await this.post('/api/complete', saved) }
    catch (error) {
      // Preserve network/auth/rate-limit errors and 409: a concurrent Sync revision/card counter update
      // can return 409 before completion was saved. A wrong-owner conflict safely retries until expiry.
      // Only definitive malformed/missing/expired requests are retired without acknowledgement.
      const { status } = error
      if (![400, 404, 410, 422].includes(status)) {
        this.log(`completion not saved yet: ${String(error.message || error)}`)
        if (!quiet && generation === this.generation) this.show('done', 'Yay! Your card is ready!')
        return false
      }
      this.log(`completion refused (${status}): ${String(error.message || error)}`)
    }
    let forgotten = true
    try { this.clearReservation(saved); this.forget(saved) } catch (error) { forgotten = false; this.log(`receipt cleanup deferred: ${String(error)}`) }
    if (!quiet && generation === this.generation)
      this.show('done', Number.isInteger(reply?.card) ? `Yay! Card #${reply.card} today!` : 'Yay! Your card is ready!')
    return forgotten
  }
}

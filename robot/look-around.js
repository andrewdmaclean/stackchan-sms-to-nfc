// Head motion for the event: an idle "look around", a still forward hold while a guest is being served, a
// celebration dance, a droop into a nap, and a torque-off rest. The camera reads QR codes while Twill looks around,
// so each glance is quick (0.35 s) and comes back to face forward after a moment: the camera points at the guest
// most of the time. One glance every 2.5-4.5 s; holding forward issues one move, the dance lasts about 2 s, and
// rest() switches the servos off to limit servo wear.
// Glances are direct poses: the host's lookAt() only turns the head for targets over 30 degrees away,
// so most random gaze points never moved it.
export class LookAround {
  // onGlance(ahead) lets the caller change the face with each glance (screen only, no servo cost).
  constructor({ motion, schedule, cancel, random = Math.random, interval = [2500, 4500], hold = 900, onGlance = () => {}, log = () => {} }) {
    Object.assign(this, { motion, schedule, cancel, random, interval, hold, onGlance, log })
    this.active = false
    this.holding = false
    this.closed = false
    this.run = 0
    this.glances = 0
    this.side = 1
  }
  between(low, high) { return low + this.random() * (high - low) }
  // Alternate quick left/right glances of 9-29 degrees, slightly up toward standing guests, each coming back to
  // face forward after `hold` ms; every fourth just looks up at the aisle ahead.
  look() {
    const ahead = ++this.glances % 4 === 0, run = this.run
    this.side = -this.side
    if (ahead) this.pose(-0.1, 0.35).catch(error => this.log(error))
    else {
      this.pose(this.between(-0.15, 0.03), 0.35, this.side * this.between(0.15, 0.5)).catch(error => this.log(error))
      this.back = this.schedule(() => {
        this.back = undefined
        if (run === this.run) this.pose(0, 0.35).catch(error => this.log(error))
      }, this.hold)
    }
    this.onGlance(ahead)
  }
  pose(p, time, y = 0) {
    return this.motion.setPose({ position: { ...this.motion.pose?.body?.position }, rotation: { y, p, r: 0 } }, time)
  }
  torqueOn() {
    return this.torque ??= this.motion.setTorque(true).catch(error => { this.torque = undefined; throw error })
  }
  stopGazing() {
    const run = ++this.run
    this.active = false
    for (const timer of [this.timer, this.back]) if (timer !== undefined) this.cancel(timer)
    this.timer = this.back = undefined
    this.motion.lookAway()
    return run
  }
  async resume() {
    if (this.active || this.closed) return
    const run = this.stopGazing()
    this.active = true
    this.holding = false
    try { await this.torqueOn() }
    catch (error) { this.active = false; this.log(error); return }
    const next = () => {
      this.timer = this.schedule(() => {
        this.timer = undefined
        if (run !== this.run) return
        this.look()
        next()
      }, this.between(...this.interval))
    }
    if (run !== this.run) return
    this.look()
    next()
  }
  // Face forward and hold still (camera aimed at the guest, card tap not a moving target).
  // Preview entry must center even when an interrupted routine was already using the forward hold.
  async pause({ forceCenter = false } = {}) {
    const run = this.stopGazing()
    if ((this.holding && !forceCenter) || this.closed) return
    this.holding = true
    try {
      await this.torqueOn()
      if (run === this.run) await this.pose(0, 0.5)
    } catch (error) { if (run === this.run) this.holding = false; this.log(error) }
  }
  // A short routine of [pitch, yaw, seconds] poses from the forward hold; false if something else took over the
  // head meanwhile (it stops at once). Each routine ends facing forward and lasts about 2 s at most.
  async perform(steps) {
    if (!this.holding || this.closed) return false
    const run = this.run
    try {
      for (const [p, y, time] of steps) {
        if (run !== this.run) break
        await this.pose(p, time, y)
      }
    } catch (error) { this.log(error) }
    return run === this.run
  }
  // The scene can change during either await (a QR read, stop, nap or attention hint). A cancelled act must
  // never turn the servos back on in the network/NFC scene that took over.
  async routine(name, isCurrent, resume = false) {
    if (!isCurrent()) return false
    await this.pause()
    if (!isCurrent()) return false
    const still = await this[name]()
    if (!still || !isCurrent()) return false
    if (resume) await this.resume()
    return true
  }
  // Celebration: look up at the guest, wiggle side to side three times, face forward.
  dance() {
    return this.perform([[-0.15, 0, 0.3], ...[1, -1, 1, -1, 1, -1].map(side => [-0.1, side * 0.25, 0.2]), [0, 0, 0.3]])
  }
  // Whip the head one way, then the other, then back up: "wait, what was that?"
  doubleTake() {
    return this.perform([[0, 0.45, 0.2], [0, -0.45, 0.25], [-0.05, 0, 0.25]])
  }
  // Nodding off: droop slowly, then switch the servos off. A pat during the droop takes over the head instead.
  async doze() {
    const run = this.stopGazing()
    this.holding = false
    if (this.torque !== undefined) {
      try { await this.pose(0.2, 2) } catch (error) { this.log(error) }
    }
    if (run === this.run) await this.rest()
  }
  // Nap: no gaze changes and servos unpowered until the next resume() or pause().
  async rest() {
    this.stopGazing()
    this.holding = false
    if (this.torque === undefined) return
    this.torque = undefined
    try { await this.motion.setTorque(false) } catch (error) { this.log(error) }
  }
  async close() {
    this.closed = true
    await this.rest()
  }
}

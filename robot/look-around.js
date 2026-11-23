// Head motion for the event: an idle "look around", a still forward hold while a guest is being served,
// short routines (a celebration dance, a head-pat wiggle, a wake-up stretch), a droop into a nap, and a torque-off
// rest. Kept sparse to limit servo wear over a long event day: one slow (1 s) glance every 4-7 s, holding forward
// issues one move, routines last about 2 s, and rest() switches the servos off.
// Glances are direct poses: the host's lookAt() only turns the head for targets over 30 degrees away,
// so most random gaze points never moved it.
export class LookAround {
  // onGlance(ahead) lets the caller change the face with each glance (screen only, no servo cost).
  constructor({ motion, schedule, cancel, random = Math.random, interval = [4000, 7000], onGlance = () => {}, log = () => {} }) {
    Object.assign(this, { motion, schedule, cancel, random, interval, onGlance, log })
    this.active = false
    this.holding = false
    this.closed = false
    this.run = 0
    this.glances = 0
    this.side = 1
  }
  between(low, high) { return low + this.random() * (high - low) }
  // Alternate left/right glances of 9-29 degrees, slightly up toward standing guests; every fourth faces the aisle.
  look() {
    const ahead = ++this.glances % 4 === 0
    this.side = -this.side
    const y = ahead ? 0 : this.side * this.between(0.15, 0.5)
    this.pose(this.between(-0.15, 0.03), 1, y).catch(error => this.log(error))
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
    if (this.timer !== undefined) this.cancel(this.timer)
    this.timer = undefined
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
  async pause() {
    const run = this.stopGazing()
    if (this.holding || this.closed) return
    this.holding = true
    try {
      await this.torqueOn()
      if (run === this.run) await this.pose(0, 0.5)
    } catch (error) { this.holding = false; this.log(error) }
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
  // Celebration: look up at the guest, wiggle side to side three times, face forward.
  dance() {
    return this.perform([[-0.15, 0, 0.3], ...[1, -1, 1, -1, 1, -1].map(side => [-0.1, side * 0.25, 0.2]), [0, 0, 0.3]])
  }
  // A head pat: a quick, shy wiggle.
  wiggle() { return this.perform([[0, 0.15, 0.15], [0, -0.15, 0.15], [0, 0.15, 0.15], [0, 0, 0.15]]) }
  // Waking from a nap: a slow look up, a little shake, then forward.
  stretch() { return this.perform([[-0.2, 0, 0.6], [-0.2, 0.2, 0.25], [-0.2, -0.2, 0.25], [0, 0, 0.4]]) }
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

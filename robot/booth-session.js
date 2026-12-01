// Polling is serialized; a silent server never grants new work. Desired settings wait for idle.
export class BoothSession {
  constructor({ station, version, post, status, canAccept, apply, onAssignment, onIdentify = () => {}, schedule, cancel,
    now = Date.now, log = () => {}, unavailable = () => {}, interval = 5000 }) {
    Object.assign(this, { station, version, post, status, canAccept, apply, onAssignment, onIdentify, schedule, cancel, now, log, unavailable, interval })
    this.closed = false
    this.reachable = false
  }
  available() {
    return !this.closed && this.reachable && this.lastSeen !== undefined && this.now() - this.lastSeen <= 20000 &&
      this.desired?.retained !== true && this.desired?.enabled !== false && this.desired?.paused !== true
  }
  async refresh({ override, fresh = false } = {}) {
    if (this.closed) return false
    if (this.inflight) {
      if (!override && !fresh) return this.inflight
      await this.inflight
      if (this.closed) return false
      return this.refresh({ override, fresh })
    }
    const run = async () => {
      try {
        const report = { station: this.station, version: this.version, ...this.status(), ...override }
        const reply = await this.post('/api/heartbeat', report)
        if (this.closed) return false
        if (!reply || typeof reply.name !== 'string' || typeof reply.paused !== 'boolean' ||
            typeof reply.options?.qr !== 'boolean') throw new Error('Invalid booth response')
        this.reachable = true; this.lastSeen = this.now()
        this.desired = { name: reply.name, enabled: reply.enabled !== false, paused: reply.paused,
          preferred: ['phone', 'qr', 'staff'].includes(reply.preferred) ? reply.preferred : 'phone',
          color: ['none', 'blue', 'red', 'green', 'yellow'].includes(reply.color) ? reply.color : 'none', retained: reply.retained === true,
          motion: typeof reply.motion === 'boolean' ? reply.motion : undefined,
          beepVolume: Number.isInteger(reply.beepVolume) && reply.beepVolume >= 0 && reply.beepVolume <= 100 ? reply.beepVolume : 0,
          options: { qr: reply.options.qr, phone: reply.options.phone === true }, routing_token: reply.routing_token, welcome_qr: reply.welcome_qr }
        if (!override && report.state === 'idle' && this.canAccept()) {
          this.current = this.desired
          this.apply(this.current)
          const identify = reply.identify
          if (identify && typeof identify.id === 'string' && typeof identify.name === 'string' && !reply.assignment) this.onIdentify(identify)
          const assignment = reply.assignment
          if (this.reachable && assignment && typeof assignment.id === 'string' && /^[A-Za-z0-9_-]{10}$/.test(assignment.token || ''))
            Promise.resolve(this.onAssignment(assignment)).catch(error => this.log(`assignment failed: ${String(error)}`))
        }
        return true
      } catch (error) {
        if (!this.closed) { this.reachable = false; this.log(`booth unavailable: ${String(error.message || error)}`); this.unavailable() }
        return false
      }
    }
    this.inflight = run()
    try { return await this.inflight } finally { this.inflight = undefined }
  }
  async activate(claim) {
    const ok = await this.refresh({ override: { state: 'awaiting_card', token: claim.token, lease_id: claim.lease_id } })
    if (!ok) { const error = new Error('Cannot confirm visit with server'); error.kind = 'network'; throw error }
  }
  start() {
    if (this.started || this.closed) return
    this.started = true
    const tick = async () => {
      this.timer = undefined
      await this.refresh()
      if (!this.closed) this.timer = this.schedule(tick, this.interval)
    }
    this.timer = this.schedule(tick, 0)
  }
  close() { this.closed = true; this.reachable = false; if (this.timer !== undefined) this.cancel(this.timer) }
}

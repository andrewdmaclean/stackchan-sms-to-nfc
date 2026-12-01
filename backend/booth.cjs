// One small CAS document owns all robot slots. This makes request + station exclusion atomic,
// without pretending two independent Sync MapItem updates are a transaction.
const crypto = require('node:crypto');
const copy = value => JSON.parse(JSON.stringify(value));
const personalityDefaults = Object.freeze({ motion: true, beepVolume: 20 });
const defaults = () => ({ preferred: 'phone', options: { qr: true, phone: true }, sound: false, messageIntro: '', ...personalityDefaults });
const validVolume = value => Number.isInteger(value) && value >= 0 && value <= 100;
const stationOK = station => typeof station === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(station) && !['constructor', 'prototype', '__proto__'].includes(station);
const colors = ['none','blue','red','green','yellow'];
const states = new Set(['identifying','idle','looking','claiming','awaiting_card','card_left','writing','acknowledging','done','error','canceling','cancel_failed','wifi']);
class Booth {
  constructor(store, EventError) {
    this.store = store; this.Error = EventError;
    this.items = store.sync.syncMaps('event_booth').syncMapItems;
  }
  fail(message, status = 409) { throw new this.Error(message, status); }
  station(station) { if (!stationOK(station)) this.fail('Invalid station.', 400); }
  async read() {
    try { return await this.items('booth').fetch(); }
    catch (e) {
      if (e.status !== 404) throw e;
      try { return await this.items.create({ key: 'booth', data: { schema: 1, settings: defaults(), robots: {} } }); }
      catch (e) { if (e.status !== 409) throw e; return this.items('booth').fetch(); }
    }
  }
  async mutate(change) {
    for (let i = 0; i < 12; i++) {
      const record = await this.read(), data = copy(record.data), result = change(data);
      if (result === false) return record.data;
      // Fixed robot cap bounds this atomic item, including names, routing tickets and ownership hashes. History lives elsewhere.
      if (Buffer.byteLength(JSON.stringify(data)) > 15000) this.fail('Robot registry is full. Ask staff for help.', 503);
      try { return (await this.items('booth').update({ data, ifMatch: record.revision })).data; }
      catch (e) { if (e.status !== 412) throw e; }
    }
    this.fail('The booth is busy. Please try again.', 409);
  }
  robot(data, station) {
    this.station(station);
    let robot = data.robots[station];
    if (!robot) {
      if (Object.keys(data.robots).length >= 16) this.fail('Robot registry is full. Ask staff for help.', 503);
      robot = data.robots[station] = { station, name: `Robot ${Object.keys(data.robots).length + 1}`,
        color: 'none', state: 'idle', enabled: true, paused: false, options: copy(data.settings.options), slot: null };
    }
    return robot;
  }
  identifying(robot) { return robot.state === 'identifying' || robot.identify?.until > this.store.now(); }
  canRoutePhone(robot, now = this.store.now()) {
    return Boolean(robot?.enabled && !robot.paused && robot.options.phone && !robot.slot &&
      robot.state === 'idle' && robot.lastSeen && now - robot.lastSeen <= 20000 && !this.identifying(robot));
  }
  phonePairingEnabled(settings, robots) {
    if (settings?.preferred !== 'phone') return false;
    // Booth options are defaults. A robot may opt into the phone flow independently.
    return settings.options?.phone === true || (robots
      ? Object.values(robots).some(robot => robot.enabled && robot.options.phone)
      : settings.phonePairingEnabled === true);
  }
  async settings() {
    const { settings, robots } = (await this.read()).data;
    return { ...personalityDefaults, ...settings, phonePairingEnabled: this.phonePairingEnabled(settings, robots) };
  }
  personality(settings, robot) {
    return {
      motion: robot.motion ?? settings.motion ?? personalityDefaults.motion,
      beepVolume: robot.beepVolume ?? settings.beepVolume ?? personalityDefaults.beepVolume,
    };
  }
  senderHash(from) { return crypto.createHash('sha256').update(from).digest('hex').slice(0,32); }
  alreadyHelping(robot) {
    throw Object.assign(new this.Error(`${robot.name} is already helping you. Before moving, tap Back on that robot and confirm cancellation. If it is writing, wait for it to finish. Ask staff if unavailable.`, 409), { activeRobot: robot.name });
  }
  async reserve(token, station, method = 'qr', currentLease, from) {
    this.station(station);
    const pairing = method === 'pair';
    const offersAssignment = pairing || method === 'staff';
    const id = crypto.randomBytes(12).toString('hex'), leaseId = crypto.randomBytes(16).toString('hex');
    const data = await this.mutate(data => {
      const robot = pairing ? data.robots[station] : this.robot(data, station);
      if (!robot) this.fail('This robot is not available. Choose a responding, free robot.');
      const slot = robot.slot;
      if (slot) {
        if (slot.token !== token) this.fail('This robot is already helping another visitor.');
        if (slot.stage === 'releasing') this.fail('This visit is being canceled. Try again when cancellation finishes.');
        if (slot.stage === 'active' && currentLease !== slot.leaseId)
          this.fail('This visit is already active. Ask staff for help.');
        // Retry and staff acknowledgement keep exactly the original lease, even after a lost response.
        if (!offersAssignment && slot.stage !== 'active') slot.stage = 'claimed';
        return;
      }
      if (pairing) {
        if (!this.phonePairingEnabled(data.settings, data.robots)) this.fail('Choosing a robot by phone is currently disabled.');
        if (!this.canRoutePhone(robot)) this.fail('This robot is not available. Choose a responding, free robot.');
      } else {
        if (this.identifying(robot)) this.fail('This robot is identifying itself. Wait a moment, then try again.');
        if (!robot.enabled || robot.paused) this.fail('This robot is paused. Please use another robot.');
        if (method === 'staff' && (!robot.lastSeen || this.store.now() - robot.lastSeen > 20000 || robot.state !== 'idle'))
          this.fail('This robot is not available. Choose a responding, free robot.');
        if (method !== 'staff' && !robot.options[method]) this.fail('That entry method is not enabled on this robot.');
      }
      for (const other of Object.values(data.robots)) {
        if (other.slot?.token === token) this.fail(`This request is in use at another station (${other.name}).`);
        if (from && other.slot?.senderHash === this.senderHash(from)) this.alreadyHelping(other);
      }
      robot.slot = { id, token, leaseId, senderHash: from && this.senderHash(from), stage: offersAssignment ? 'offered' : 'claimed', since: this.store.now() };
      robot.route = null;
    });
    return data.robots[station].slot;
  }
  async beginRelease(station, token, leaseId, { unactivated = false } = {}) {
    this.station(station);
    let result;
    await this.mutate(data => {
      const robot = data.robots[station], slot = robot?.slot;
      if ((!slot || slot.token !== token || slot.leaseId !== leaseId) &&
          robot?.lastRelease?.token === token && robot.lastRelease.leaseId === leaseId) {
        result = { status: 'released' }; return false;
      }
      if (!slot) {
        if (unactivated) this.fail('This assignment is no longer waiting to start.');
        result = { status: 'missing' }; return false;
      }
      if (slot.token !== token || slot.leaseId !== leaseId) this.fail('Claim ownership changed.', 409);
      if (unactivated && !['offered','claimed'].includes(slot.stage) &&
          !(slot.stage === 'releasing' && slot.releaseKind === 'withdraw' && ['offered','claimed'].includes(slot.releaseFrom)))
        this.fail('This visit has already started. It cannot be withdrawn.');
      const priorStage = slot.stage === 'releasing' ? slot.releaseFrom : slot.stage;
      slot.releaseFrom = priorStage; slot.releaseKind = unactivated ? 'withdraw' : (slot.releaseKind || 'device'); slot.stage = 'releasing';
      result = { status: 'fenced', priorStage };
    });
    return result;
  }
  async abortRelease(station, token, leaseId) {
    await this.mutate(data => {
      const slot = data.robots[station]?.slot;
      if (!slot || slot.token !== token || slot.leaseId !== leaseId || slot.stage !== 'releasing') return false;
      slot.stage = slot.releaseFrom || 'active'; delete slot.releaseFrom; delete slot.releaseKind;
    });
  }
  async clear(station, token, leaseId, { released = false } = {}) {
    await this.mutate(data => {
      const robot = data.robots[station];
      if (!robot?.slot || robot.slot.token !== token || robot.slot.leaseId !== leaseId) return false;
      if (released) robot.lastRelease = { token, leaseId, at: this.store.now() };
      robot.slot = null;
    });
  }
  async heartbeat(event) {
    const { station } = event; this.station(station);
    if (!states.has(event.state) || typeof event.version !== 'string' || event.version.length > 32)
      this.fail('Invalid robot status.', 400);
    // Resolve outside the CAS callback, then recheck slot identity in the update. No idle heartbeat can
    // clear an unresolved reservation: an old poll may arrive after a new assignment was offered.
    const before = (await this.read()).data.robots[station]?.slot;
    let resolved;
    if (before && event.state === 'idle') {
      try {
        const item = await this.store.get(before.token);
        resolved = (item.status === 'complete' && ['accepted','skipped','failed'].includes(item.notification?.status)) || item.status === 'canceled' ||
          (item.status === 'pending' && item.releasedStation === station && item.releasedLeaseId === before.leaseId);
      } catch (e) { if (![404, 410].includes(e.status)) throw e; /* expiry is not proof no write happened */ }
    }
    const data = await this.mutate(data => {
      const robot = this.robot(data, station);
      if (event.state === 'awaiting_card' && event.token && robot.slot?.stage === 'releasing') this.fail('This visit is being canceled. Wait for cancellation to finish.');
      if (event.state === 'awaiting_card' && (!event.token || !event.lease_id ||
          robot.slot?.token !== event.token || robot.slot.leaseId !== event.lease_id))
        this.fail('Claim ownership changed. Ask staff for help.');
      if (event.token && (!robot.slot || robot.slot.token !== event.token || robot.slot.leaseId !== event.lease_id))
        this.fail('Claim ownership changed. Ask staff for help.');
      const now = this.store.now(), continuingIdle = this.canRoutePhone(robot, now);
      robot.lastSeen = now; robot.version = event.version; robot.state = event.state;
      const batteryPercent = event.battery_percent;
      if (Number.isInteger(batteryPercent) && batteryPercent >= 0 && batteryPercent <= 100) {
        robot.batteryPercent = batteryPercent;
        robot.batteryUpdatedAt = now;
      }
      if (resolved && robot.slot?.id === before.id) {
        if (robot.slot.stage === 'releasing') robot.lastRelease = { token: before.token, leaseId: before.leaseId, at: this.store.now() };
        robot.slot = null;
      }
      // Keep the displayed QR valid for one continuous, available idle session.
      if (this.canRoutePhone(robot, now)) {
        if (!continuingIdle || !robot.route)
          robot.route = { token: crypto.randomBytes(8).toString('base64url').slice(0,10), issued: now };
      } else robot.route = null;
      // Progress is accepted only for our current lease. Never let an arbitrary token retarget a slot.
      if (event.token && robot.slot?.stage !== 'releasing' && robot.slot?.token === event.token && robot.slot.leaseId === event.lease_id && ['awaiting_card','card_left','writing','acknowledging','done'].includes(event.state))
        robot.slot.stage = 'active';
    });
    const robot = data.robots[station];
    return { retained: Boolean(robot.slot && ['active','releasing'].includes(robot.slot.stage) && event.state === 'idle' && !event.token),
      name: robot.name, color: robot.color || 'none', identify: robot.identify?.until > this.store.now() && !robot.slot
        ? { id: robot.identify.id, color: robot.color || 'none', name: robot.name } : null,
      preferred: data.settings.preferred, routing_token: robot.route?.token || null, enabled: robot.enabled, paused: robot.paused, options: robot.options,
      ...this.personality(data.settings, robot),
      assignment: ['offered','claimed'].includes(robot.slot?.stage) && event.state === 'idle'
        ? { id: robot.slot.id, token: robot.slot.token } : null };
  }
  publicFlow(settings, options = settings.options) {
    if (settings.preferred === 'staff') return 'staff';
    if (settings.preferred === 'qr' && options.qr) return 'qr';
    if (settings.preferred === 'phone' && options.phone) return 'phone';
    return options.qr ? 'qr' : 'staff';
  }
  async startInfo(routingToken) {
    const data = (await this.read()).data, flow = this.publicFlow(data.settings);
    if (routingToken === undefined) return { flow, selected: false, name: 'this robot', available: true };
    const valid = typeof routingToken === 'string' && /^[A-Za-z0-9_-]{10}$/.test(routingToken);
    const robot = valid && Object.values(data.robots).find(robot => robot.route?.token === routingToken);
    const available = this.canRoutePhone(robot);
    const selectedFlow = robot ? this.publicFlow(data.settings, robot.options) : flow;
    return { flow: selectedFlow, selected: true, name: robot?.name || 'this robot', available,
      ...(available && selectedFlow === 'phone' && { routing_token: routingToken }) };
  }
  async routeInfo(routingToken) {
    if (typeof routingToken !== 'string' || !/^[A-Za-z0-9_-]{10}$/.test(routingToken)) return { name: 'this robot', available: false };
    const data = (await this.read()).data;
    const robot = Object.values(data.robots).find(robot => robot.route?.token === routingToken);
    return { name: robot?.name || 'this robot', available: this.canRoutePhone(robot) };
  }
  async route(routingToken, requestToken, from) {
    if (typeof routingToken !== 'string' || !/^[A-Za-z0-9_-]{10}$/.test(routingToken)) this.fail('This robot link has expired.', 404);
    const id = crypto.randomBytes(12).toString('hex'), leaseId = crypto.randomBytes(16).toString('hex');
    let selected;
    await this.mutate(data => {
      selected = undefined;
      // A retried SMS handler must recover the same offer even though its idle routing token is consumed.
      for (const robot of Object.values(data.robots)) if (robot.slot?.token === requestToken && robot.slot.routeToken === routingToken) {
        selected = robot.station; return false;
      }
      const robot = Object.values(data.robots).find(robot => robot.route?.token === routingToken);
      if (!robot) this.fail('This robot link has expired.', 404);
      if (!this.canRoutePhone(robot)) this.fail('This robot is unavailable. Please ask staff for help.');
      for (const other of Object.values(data.robots)) {
        if (other.slot?.token === requestToken) this.fail('This visitor is already assigned.');
        if (from && other.slot?.senderHash === this.senderHash(from)) this.alreadyHelping(other);
      }
      robot.slot = { id, token: requestToken, leaseId, senderHash: from && this.senderHash(from), stage: 'offered', since: this.store.now(), routeToken: routingToken };
      robot.route = null; selected = robot.station;
    });
    return selected;
  }
  async update(event) {
    if (event.action === 'identify') {
      this.station(event.station);
      await this.mutate(data => {
        const robot = data.robots[event.station];
        if (!robot || !robot.enabled || robot.paused || robot.slot || robot.state !== 'idle' || this.identifying(robot) ||
            !robot.lastSeen || this.store.now() - robot.lastSeen > 20000)
          this.fail('Only a responding, free robot can identify itself.');
        robot.identify = { id: crypto.randomBytes(12).toString('hex'), until: this.store.now() + 10000 };
        robot.route = null;
      });
    } else if (event.action === 'settings') {
      const input = event.settings;
      if (!input || !['phone','qr','staff'].includes(input.preferred) ||
          typeof input.options?.qr !== 'boolean' || typeof input.options?.phone !== 'boolean' ||
          typeof input.messageIntro !== 'string' || input.messageIntro.length > 160 || /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(input.messageIntro))
        this.fail('Check the visitor options and message introduction.', 400);
      if ((input.motion !== undefined && typeof input.motion !== 'boolean') ||
          (input.beepVolume !== undefined && !validVolume(input.beepVolume)))
        this.fail('Check the head movement setting and beep volume from 0 to 100.', 400);
      await this.mutate(data => {
        data.settings = {
          preferred: input.preferred, options: copy(input.options), messageIntro: input.messageIntro.trim(), sound: false,
          motion: input.motion ?? data.settings.motion ?? personalityDefaults.motion,
          beepVolume: input.beepVolume ?? data.settings.beepVolume ?? personalityDefaults.beepVolume,
        };
        if (event.applyAll === true) for (const robot of Object.values(data.robots)) {
          robot.options = copy(input.options);
          if (!robot.options.phone) robot.route = null;
        }
      });
    } else if (event.action === 'robot') {
      this.station(event.station);
      if ((event.name !== undefined && (typeof event.name !== 'string' || !event.name.trim() || event.name.trim().length > 24 || /[\u0000-\u001F]/.test(event.name))) ||
          (event.paused !== undefined && typeof event.paused !== 'boolean') ||
          (event.enabled !== undefined && typeof event.enabled !== 'boolean') ||
          (event.color !== undefined && !colors.includes(event.color)) ||
          (event.options !== undefined && (typeof event.options?.qr !== 'boolean' || typeof event.options?.phone !== 'boolean')))
        this.fail('Check the robot name and options.', 400);
      if ((event.motion != null && typeof event.motion !== 'boolean') ||
          (event.beepVolume != null && !validVolume(event.beepVolume)))
        this.fail('Check the head movement setting and beep volume from 0 to 100.', 400);
      await this.mutate(data => {
        const robot = data.robots[event.station];
        if (!robot) this.fail('Robot not found.', 404);
        if (event.name !== undefined) robot.name = event.name.trim();
        if (event.paused !== undefined) robot.paused = event.paused;
        if (event.enabled !== undefined) robot.enabled = event.enabled;
        if (event.color !== undefined) robot.color = event.color;
        if (event.options !== undefined) robot.options = copy(event.options);
        if (!robot.enabled || robot.paused || !robot.options.phone) robot.route = null;
        if (event.motion === null) delete robot.motion;
        else if (event.motion !== undefined) robot.motion = event.motion;
        if (event.beepVolume === null) delete robot.beepVolume;
        else if (event.beepVolume !== undefined) robot.beepVolume = event.beepVolume;
      });
    } else this.fail('Unknown admin action.', 400);
  }
}
module.exports = { Booth };

const crypto = require('node:crypto');
const { Booth } = require(typeof Runtime === 'undefined' || !Runtime.getFunctions()['booth'] ? './booth.cjs' : Runtime.getFunctions()['booth'].path);

class EventError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
// The link in a guest's text, however they typed it: "https://twilio.com/blog", "twilio.com", or "my site is
// www.twilio.com!" all work. The first link wins; a bare domain gets https://. These texts are the guest's reply.
const NO_LINK = "That doesn't look like a website address.\n\nReply with the website you want your NFC card to open, for example:\nhttps://example.com";
// The longest link that fits an NTAG213 card (144 bytes): the NDEF message adds 8 bytes around the URL, even
// before any "https://" abbreviation. NTAG215/216 hold more, but every card the booth hands out must work.
const CARD_URL_LIMIT = 136;
const pairingRobot = ({ station, name, color }) => ({ station, name, color: color || 'none' });
function validURL(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > 500) throw new EventError('That message is too long. Please send just the website address.');
  // A phone can join the pasted link directly to either version of the SMS prompt.
  const words = text.replace(/^[ \t]*(?:Enter your website URL|Paste your website link here):[ \t]*/gim, '').split(/\s+/).map(word => {
    let link = word.replace(/^[<("']+|[>"'.,!?;:]+$/g, '');
    // A closing parenthesis can be part of the address (Wikipedia commonly uses them). Strip only
    // unmatched prose wrappers, such as the final ')' in '(https://example.com/foo(bar)).'.
    let extra = (link.match(/\)/g) || []).length - (link.match(/\(/g) || []).length;
    while (extra > 0 && link.endsWith(')')) { link = link.slice(0, -1); extra--; }
    return link;
  });
  const word = words.find(word => /^https?:\/\/\S/i.test(word) || /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i.test(word));
  if (!word) throw new EventError(NO_LINK);
  let url;
  try { url = new URL(/^https?:\/\//i.test(word) ? word : `https://${word}`); } catch { throw new EventError(NO_LINK); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new EventError(NO_LINK);
  if (!url.hostname.includes('.') || url.hostname.endsWith('.')) throw new EventError(NO_LINK);
  if (url.username || url.password) throw new EventError('Please send a link without a username or password in it.');
  if (url.href.length > CARD_URL_LIMIT)
    throw new EventError(`That website address is too long to fit on an NFC card (${CARD_URL_LIMIT} characters max). Try a shorter one.`);
  return url.href;
}
// Twilio Functions inject client.sync.v1.services(SYNC_SERVICE_SID); the tests use the in-memory mock.
class Store {
  constructor({ sync, now = Date.now, lifetime = 86400000, lease = 120000, timeZone = 'America/Vancouver' } = {}) {
    this.now = now; this.lifetime = lifetime; this.lease = lease;
    this.sync = sync || new (require('./mock-sync.cjs').MockSyncService)({ now });
    this.requests = this.sync.syncMaps('event_requests').syncMapItems;
    this.claims = this.sync.syncMaps('event_claim_tokens').syncMapItems;
    this.stats = this.sync.syncMaps('event_stats').syncMapItems;
    this.feed = this.sync.syncMaps('event_feed').syncMapItems;
    this.booth = new Booth(this, EventError);
    this.day = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  }
  ttl(item) { return Math.max(1, Math.ceil((item.expires - this.now()) / 1000)); }
  async create({ sid, from, body }) {
    if (typeof sid !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(sid) ||
        typeof from !== 'string' || !/^(?:whatsapp:)?\+[1-9]\d{6,14}$/.test(from)) throw new EventError('Invalid message identity.');
    const url = validURL(body);
    let resource;
    try { resource = await this.requests(sid).fetch(); }
    catch (error) { if (error.status !== 404) throw error; }
    if (!resource) {
      // 10 base64url characters (60 random bits) keep "SC1:<token>" in a 21x21 QR, which a 160x120 camera reads
      // from further away. Single-use, 24-hour codes do not need more.
      const data = { schema: 1, token: crypto.randomBytes(8).toString('base64url').slice(0, 10), sid, from, url,
        created: this.now(), expires: this.now() + this.lifetime, status: 'pending' };
      try { resource = await this.requests.create({ key: sid, data, ttl: this.ttl(data) }); }
      catch (error) {
        if (error.status !== 409) throw error;
        resource = await this.requests(sid).fetch();
      }
    }
    const item = resource.data;
    if (item.from !== from || item.url !== url) throw new EventError('Message identity conflict.', 409);
    if (item.expires <= this.now()) throw new EventError('Claim expired.', 410);
    // Repair a missing token index on retries after an interrupted two-map create.
    try { await this.claims.create({ key: item.token, data: { schema: 1, message_sid: sid }, ttl: this.ttl(item) }); }
    catch (error) {
      if (error.status !== 409) throw error;
      const indexed = await this.claims(item.token).fetch();
      if (indexed.data.message_sid !== sid) throw new EventError('Token collision.', 409);
    }
    await this.publish(item);
    return item;
  }
  async resource(token) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{10}$/.test(token)) throw new EventError('Invalid claim.', 404);
    let resource;
    try {
      const index = await this.claims(token).fetch();
      resource = await this.requests(index.data.message_sid).fetch();
    } catch (error) {
      if (error.status === 404) throw new EventError('Claim not found or expired.', 404);
      throw error;
    }
    if (resource.data.token !== token) throw new EventError('Invalid claim.', 404);
    if (resource.data.expires <= this.now()) throw new EventError('Claim expired. Send your URL again.', 410);
    return resource;
  }
  async get(token) { return (await this.resource(token)).data; }
  async mutate(token, change) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const resource = await this.resource(token);
      const next = change(resource.data);
      if (!next) { await this.publish(resource.data); return resource.data; }
      try {
        const saved = (await this.requests(resource.key).update({ data: next, ifMatch: resource.revision })).data;
        await this.publish(saved);
        return saved;
      } catch (error) { if (error.status !== 412) throw error; }
    }
    throw new EventError('Request changed concurrently. Please retry.', 409);
  }
  async claim(token, station, { method = 'qr', leaseId } = {}) {
    const prior = await this.get(token);
    if (prior.status === 'complete') throw new EventError('This request has already been written.', 409);
    if (prior.status === 'canceled') throw new EventError('This request was canceled. Send your website again.', 410);
    const slot = await this.booth.reserve(token, station, method, leaseId, prior.from);
    try {
      return await this.mutate(token, item => {
        if (item.status === 'complete') throw new EventError('This request has already been written.', 409);
        if (item.status === 'canceled') throw new EventError('This request was canceled. Send your website again.', 410);
        // A timer expiring cannot prove a physical write did not happen. Only matching release or verified
        // completion ends ownership. The booth CAS slot also excludes a second request on this station.
        if (item.status === 'reserved') {
          if (item.station !== station || item.leaseId !== slot.leaseId)
            throw new EventError('This request is in use at another station.', 409);
          return null;
        }
        // A pairing URL can be replayed after a visitor releases their lease. Only the established
        // staff/QR recovery paths can reuse that saved request once the public visit has ended.
        if (method === 'pair' && item.releasedLeaseId)
          throw new EventError('This pairing has ended. Send your website again.', 410);
        if (item.releasedStation === station && item.releasedLeaseId === slot.leaseId)
          throw new EventError('This reservation was canceled. Start again to get a new reservation.', 409);
        return { ...item, status: 'reserved', station, leaseId: slot.leaseId, leaseUntil: this.now() + this.lease };
      });
    } catch (error) {
      // Definite business rejection did not authorize NFC work. An unknown API/network result stays held
      // so retrying this same claim can recover the original lease without admitting another visitor.
      if (error instanceof EventError && [400,404,410].includes(error.status)) await this.booth.clear(station, token, slot.leaseId);
      throw error;
    }
  }
  async finish(token, { station, leaseId, verified, uid }) {
    return this.mutate(token, item => {
      if (item.station !== station || item.leaseId !== leaseId) throw new EventError('Claim ownership changed.', 409);
      if (item.status === 'complete') return null;
      // A verified write may have waited offline. Accept its receipt while this lease still owns the request;
      // another station reclaiming it changes leaseId above and continues to reject the stale receipt.
      if (item.status !== 'reserved') throw new EventError('Reservation expired.', 409);
      if (verified !== true || typeof uid !== 'string' || !/^[0-9a-fA-F]{8,20}$/.test(uid))
        throw new EventError('A verified write and hexadecimal tag UID are required.');
      return { ...item, status: 'complete', completed: this.now(), uid,
        notification: { status: 'retry', attempts: 0, history: [] } };
    });
  }
  async release(token, { station, leaseId, recovery = false, unactivated = false }) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{10}$/.test(token) ||
        typeof station !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(station) || !/^[0-9a-f]{32}$/i.test(leaseId || ''))
      throw new EventError('Invalid reservation.');
    // Fence the coordinator first. A late Keep going cannot re-use this lease while cancellation is
    // between its canonical transition and coordinator clear. Retries retain the same release fence.
    const fence = await this.booth.beginRelease(station, token, leaseId, { unactivated });
    if (fence.status === 'released') return { status: 'pending' };
    let released;
    try {
      released = await this.mutate(token, item => {
        if (item.status === 'pending' && item.releasedStation === station && item.releasedLeaseId === leaseId) return null;
        if (item.status !== 'reserved' || item.station !== station || item.leaseId !== leaseId)
          throw new EventError('Claim ownership changed or NFC card already written.', 409);
        const { station: _station, leaseId: _lease, leaseUntil: _until, ...rest } = item;
        return { ...rest, status: 'pending', releasedStation: station, releasedLeaseId: leaseId };
      });
    } catch (error) {
      // Only a deliberate action on the same physical robot, after staff inspection with RF stopped,
      // may clear an expired request's retained ownership. Exact persisted token+lease is still required.
      if ((recovery === true || unactivated === true) && fence.status === 'fenced' && [404,410].includes(error.status)) {
        await this.booth.clear(station, token, leaseId, { released: true });
        return { status: 'canceled' };
      }
      if (error instanceof EventError && error.message === 'Claim ownership changed or NFC card already written.' && fence.status === 'fenced')
        await this.booth.abortRelease(station, token, leaseId);
      // Ambiguous persistence/clear failures retain the release fence until the same release retries.
      throw error;
    }
    await this.booth.clear(station, token, leaseId, { released: true });
    return released;
  }
  async withdraw(token, station) {
    const robot = (await this.booth.read()).data.robots[station];
    // beginRelease rechecks stage and ownership in the SAME CAS update as fencing activation.
    const leaseId = robot?.slot?.token === token ? robot.slot.leaseId : robot?.lastRelease?.token === token ? robot.lastRelease.leaseId : undefined;
    if (!leaseId) throw new EventError('This assignment is no longer waiting to start.', 409);
    return this.release(token, { station, leaseId, unactivated: true });
  }
  publicRequest(item) {
    return { token: item.token, url: item.url,
      phone: `${item.from.startsWith('whatsapp:') ? 'WhatsApp ' : ''}••• ••• ${item.from.slice(-4)}`,
      created: item.created, expires: item.expires, status: item.status, station: item.station,
      completed: item.completed, notification: item.notification && { status: item.notification.status,
        delivery: item.notification.delivery, errorCode: item.notification.errorCode } };
  }
  feedKey(item) { return String(item.created).padStart(16, '0') + '_' + item.token; }
  async publish(item) {
    // Feed updates are revision guarded as well. Re-read the canonical request after acquiring its feed
    // revision so delayed publishing cannot overwrite a newer complete/canceled state with pending.
    const key = this.feedKey(item);
    for (let i = 0; i < 8; i++) {
      let record;
      try { record = await this.feed(key).fetch(); } catch (e) { if (e.status !== 404) throw e; }
      const current = (await this.requests(item.sid).fetch()).data;
      const data = this.publicRequest(current);
      try {
        if (record) await this.feed(key).update({ data, ifMatch: record.revision, ttl: this.ttl(current) });
        else await this.feed.create({ key, data, ttl: this.ttl(current) });
        return;
      } catch (e) { if (![409,412].includes(e.status)) throw e; }
    }
    throw new EventError('The waiting list is busy. Please retry.', 503);
  }
  async route(item, routingToken) {
    if (!routingToken) return { status: 'waiting' };
    if (item.routeStatus) {
      const current = await this.get(item.token);
      if (current.status !== 'pending' && current.status !== 'reserved') return { status: 'obsolete' };
      if (item.routeStatus === 'sent') {
        const robot = (await this.booth.read()).data.robots[current.station];
        if (current.status !== 'reserved' || current.station !== item.routedStation ||
            robot?.slot?.token !== item.token || !['offered','claimed'].includes(robot.slot.stage)) return { status: 'obsolete' };
        return { status: 'sent', station: current.station, name: robot.name };
      }
      if (current.status === 'reserved') return { status: 'obsolete' };
      if (item.routeStatus === 'blocked') {
        const booth = (await this.booth.read()).data;
        const active = Object.values(booth.robots).find(robot => robot.slot?.senderHash === this.booth.senderHash(current.from));
        return active ? { status: 'blocked', name: active.name } : { status: 'waiting' };
      }
      return { status: item.routeStatus, station: item.routedStation, name: item.routeRobotName };
    }
    try {
      const station = await this.booth.route(routingToken, item.token, item.from);
      const current = await this.get(item.token);
      if (current.status === 'pending') await this.claim(item.token, station, { method: 'staff' });
      else if (current.station !== station || !['reserved','complete'].includes(current.status))
        throw new EventError('This visitor is already assigned.', 409);
      const name = (await this.booth.read()).data.robots[station].name;
      await this.mutate(item.token, current => current.routeStatus ? null : { ...current, routeStatus: 'sent', routedStation: station, routeRobotName: name });
      return { status: 'sent', station, name };
    } catch (e) {
      if (!(e instanceof EventError) || ![404,409,410].includes(e.status)) throw e;
      await this.mutate(item.token, current => current.routeStatus ? null : { ...current, routeStatus: e.activeRobot ? 'blocked' : 'waiting', routeRobotName: e.activeRobot });
      return { status: e.activeRobot ? 'blocked' : 'waiting', name: e.activeRobot };
    }
  }
  async startInfo(token) { return this.booth.startInfo(token); }
  async routeInfo(token) { return this.booth.routeInfo(token); }
  phonePairingEnabled(settings) { return this.booth.phonePairingEnabled(settings); }
  async pairingInfo(token, rememberedRoutingToken) {
    const item = await this.get(token);
    const { data } = await this.booth.read();
    const { settings, robots } = data;
    const result = { status: item.status, robots: [], preferredStation: null,
      qrFallback: settings.preferred !== 'staff' && settings.options.qr === true };
    if (item.status === 'complete' || item.status === 'canceled') return result;
    if (item.status === 'reserved') {
      const robot = robots[item.station];
      const slot = robot?.slot;
      if (slot?.token !== item.token || slot.leaseId !== item.leaseId || slot.stage === 'releasing')
        throw new EventError('This visit is changing. Try again in a moment.', 409);
      return { ...result, robot: pairingRobot(robot) };
    }
    if (item.releasedLeaseId) return { ...result, status: 'canceled' };
    if (!this.booth.phonePairingEnabled(settings, robots)) return { ...result, status: 'disabled' };
    const registered = Object.values(robots);
    const holding = registered.find(robot => robot.slot?.token === token);
    // A lost reservation reply may have left a booth slot before the request write. Offer only
    // that same robot for retry. Never suggest a competing station for a partly reserved request.
    const available = holding ? (holding.slot.stage !== 'releasing' && this.booth.canRoutePhone({ ...holding, slot: null }) ? [holding] : [])
      : registered.filter(robot => this.booth.canRoutePhone(robot));
    const remembered = typeof rememberedRoutingToken === 'string' &&
      available.find(robot => robot.route?.token === rememberedRoutingToken);
    return { ...result, robots: available.map(pairingRobot), preferredStation: remembered?.station || null };
  }
  async pair(token, station) {
    this.booth.station(station);
    const item = await this.get(token);
    if (item.status !== 'pending' || item.releasedLeaseId) return this.pairingInfo(token);
    try {
      await this.claim(token, station, { method: 'pair' });
    } catch (error) {
      if (!(error instanceof EventError) || ![409, 410].includes(error.status)) throw error;
      const result = await this.pairingInfo(token);
      if (result.status !== 'pending') return result;
      throw error;
    }
    return this.pairingInfo(token);
  }
  async heartbeat(event) { return this.booth.heartbeat(event); }
  async snapshot() {
    const [booth, feed] = await Promise.all([this.booth.read(), this.feed.list({ limit: 501, order: 'desc' })]);
    const settings = { ...booth.data.settings, ...this.booth.personality(booth.data.settings, {}) };
    return { now: this.now(), settings, truncated: feed.length > 500,
      robots: Object.values(booth.data.robots).map(robot => ({ station: robot.station, name: robot.name, color: robot.color || 'none',
        lastSeen: robot.lastSeen || 0, version: robot.version || '', state: robot.state,
        ...(robot.batteryUpdatedAt !== undefined && { batteryPercent: robot.batteryPercent, batteryUpdatedAt: robot.batteryUpdatedAt }),
        enabled: robot.enabled, paused: robot.paused, options: robot.options, identifyingUntil: robot.identify?.until || 0,
        ...this.booth.personality(settings, robot),
        personalityOverrides: { motion: robot.motion ?? null, beepVolume: robot.beepVolume ?? null },
        assignment: robot.slot?.stage === 'offered' || robot.slot?.stage === 'claimed'
          ? { id: robot.slot.id, token: robot.slot.token } : null,
        activeToken: robot.slot && ['active','releasing'].includes(robot.slot.stage) ? robot.slot.token : undefined })),
      requests: feed.slice(0,500).map(record => record.data).filter(item => item.expires > this.now()) };
  }
  async admin(event) {
    if (event.action === 'assign') await this.claim(event.token, event.station, { method: 'staff' });
    else if (event.action === 'withdraw') await this.withdraw(event.token, event.station);
    else if (event.action === 'cancel') {
      // The request CAS is the final arbiter: cancellation can beat an in-progress booth reservation,
      // but then claim sees canceled and never returns permission to open NFC.
      await this.mutate(event.token, item => {
        if (item.status !== 'pending') throw new EventError('Only a waiting, unassigned visitor can be canceled.', 409);
        return { ...item, status: 'canceled', canceled: this.now() };
      });
    } else if (event.action !== 'snapshot') await this.booth.update(event);
    return this.snapshot();
  }
  // A durable, revision-guarded outbox. Only one Function can send/reconcile a request at a time.
  // The phone number always stays on the original request; no caller-provided recipient is accepted.
  async notificationAttempt(token) {
    const lock = crypto.randomBytes(16).toString('hex');
    let action;
    const item = await this.mutate(token, item => {
      action = undefined;
      if (item.status !== 'complete' || item.card === undefined) throw new EventError('NFC card is not complete.', 409);
      const n = item.notification;
      // Before the outbox existed, a completed card may or may not have sent its text. Reconcile its
      // original completion message before retrying, rather than duplicating a text during an upgrade.
      if (!n) {
        action = 'reconcile';
        return { ...item, notification: { status: 'reconciling', lock, attempt: lock, attempts: 0,
          started: item.completed, legacy: true, leaseUntil: this.now() + 30000,
          history: [{ attempt: lock, started: item.completed }] } };
      }
      if (n && ['accepted', 'skipped', 'failed'].includes(n.status)) return null;
      if (n?.leaseUntil > this.now() || n?.retryAfter > this.now())
        throw new EventError('Completion text is pending. Please retry.', 503);
      if (n && ['sending', 'reconciling', 'uncertain'].includes(n.status)) {
        action = 'reconcile';
        return { ...item, notification: { ...n, status: 'reconciling', lock, leaseUntil: this.now() + 30000 } };
      }
      if ((n?.attempts || 0) >= 5) return { ...item, notification: { ...n, status: 'failed', reason: 'attempt_limit' } };
      action = 'send';
      return { ...item, notification: { status: 'sending', lock, attempt: lock, attempts: (n?.attempts || 0) + 1,
        started: this.now(), leaseUntil: this.now() + 30000,
        history: [...(n?.history || []), { attempt: lock, started: this.now() }] } };
    });
    return { item, action, lock };
  }
  async notificationUpdate(token, lock, change) {
    return this.mutate(token, item => {
      if (item.notification?.lock !== lock || ['accepted', 'skipped', 'failed'].includes(item.notification.status)) return null;
      return { ...item, notification: { ...item.notification, ...change, leaseUntil: 0 } };
    });
  }
  // Called only by the Twilio-signature-protected callback adapter. Callbacks can precede the API response,
  // repeat, or arrive out of order. They never select/change a phone number or downgrade delivered status.
  async notificationStatus(token, attempt, { sid, status, to, from, sender, errorCode }) {
    if (!/^(SM|MM)[0-9a-f]{32}$/i.test(sid || '') || !['queued', 'accepted', 'sending', 'sent', 'delivered', 'read', 'failed', 'undelivered'].includes(status))
      throw new EventError('Invalid delivery status.');
    return this.mutate(token, item => {
      const n = item.notification;
      if (item.from !== to || sender !== from || !n?.history?.some(h => h.attempt === attempt))
        throw new EventError('Delivery status does not match its request.', 409);
      const rank = { queued: 0, accepted: 0, sending: 1, sent: 2, failed: 3, undelivered: 3, delivered: 4, read: 5 };
      const previous = n.history.find(h => h.attempt === attempt);
      if (rank[previous.delivery] > rank[status]) return null;
      const history = n.history.map(h => h.attempt === attempt ? { ...h, sid, delivery: status, errorCode: Number(errorCode) || undefined } : h);
      const recorded = { ...item, notification: { ...n, history } };
      const delivered = status === 'delivered' || status === 'read';
      // A late failure belongs to its own attempt. It must not stop the current retry or overwrite another
      // accepted message. Delivery from any known attempt still confirms that the visitor received a text.
      if (attempt !== n.attempt && (['failed', 'undelivered'].includes(status) ||
          (n.status === 'accepted' && n.sid && n.sid !== sid && !delivered))) return recorded;
      if ((['delivered', 'read'].includes(n.delivery) || n.sid === sid) && rank[n.delivery] > rank[status]) return recorded;
      return { ...item, notification: { ...n, history, status: ['failed', 'undelivered'].includes(status) ? 'failed' : 'accepted',
        sid, delivery: status, leaseUntil: 0, errorCode: Number(errorCode) || undefined } };
    });
  }
  // Give a completed request today's next card number, once. A retry after a lost reply returns the same number;
  // a counter bump whose request update then fails is skipped (the count is for fun, not accounting).
  async number(token) {
    const item = await this.get(token);
    if (item.status !== 'complete' || item.card !== undefined) return { item, assigned: false };
    const day = this.day.format(this.now());
    const card = await this.nextCard(day);
    const updated = await this.mutate(token, current => current.card !== undefined ? null : { ...current, card, cardDay: day });
    return { item: updated, assigned: updated.card === card };
  }
  async nextCard(day) {
    for (let attempt = 0; attempt < 5; attempt++) {
      let resource;
      try { resource = await this.stats(day).fetch(); }
      catch (error) {
        if (error.status !== 404) throw error;
        try { await this.stats.create({ key: day, data: { schema: 1, cards: 1 } }); return 1; }
        catch (error) { if (error.status !== 409) throw error; continue; }
      }
      const cards = resource.data.cards + 1;
      try { await this.stats(day).update({ data: { ...resource.data, cards }, ifMatch: resource.revision }); return cards; }
      catch (error) { if (error.status !== 412) throw error; }
    }
    throw new EventError('Card counter is busy. Please retry.', 409);
  }
}
module.exports = { Store, EventError, validURL, CARD_URL_LIMIT };

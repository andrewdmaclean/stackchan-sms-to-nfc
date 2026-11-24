const crypto = require('node:crypto');

class EventError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
// The link in a guest's text, however they typed it: "https://twilio.com/blog", "twilio.com", or "my site is
// www.twilio.com!" all work. The first link wins; a bare domain gets https://. These texts are the guest's reply.
const NO_LINK = "I couldn't find a link. Send a website or profile, like twilio.com.";
// The longest link that fits an NTAG213 card (144 bytes): the NDEF message adds 8 bytes around the URL, even
// before any "https://" abbreviation. NTAG215/216 hold more, but every card the booth hands out must work.
const CARD_URL_LIMIT = 136;
function validURL(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > 500) throw new EventError('That message is too long. Please send just the link.');
  const words = text.split(/\s+/).map(word => word.replace(/^[<("']+|[>)"'.,!?;:]+$/g, ''));
  const word = words.find(word => /^https?:\/\/\S/i.test(word) || /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i.test(word));
  if (!word) throw new EventError(NO_LINK);
  let url;
  try { url = new URL(/^https?:\/\//i.test(word) ? word : `https://${word}`); } catch { throw new EventError(NO_LINK); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new EventError(NO_LINK);
  if (url.username || url.password) throw new EventError('Please send a link without a username or password in it.');
  if (url.href.length > CARD_URL_LIMIT)
    throw new EventError(`That link is too long to fit on a card (${CARD_URL_LIMIT} characters max). Try a shorter one.`);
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
      if (!next) return resource.data;
      try {
        return (await this.requests(resource.key).update({ data: next, ifMatch: resource.revision })).data;
      } catch (error) { if (error.status !== 412) throw error; }
    }
    throw new EventError('Request changed concurrently. Please retry.', 409);
  }
  async claim(token, station) {
    if (typeof station !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(station)) throw new EventError('Invalid station.');
    return this.mutate(token, item => {
      if (item.status === 'complete') throw new EventError('This request has already been written.', 409);
      if (item.status === 'reserved' && item.leaseUntil > this.now()) {
        if (item.station !== station) throw new EventError('This request is in use at another station.', 409);
        return null;
      }
      return { ...item, status: 'reserved', station, leaseId: crypto.randomBytes(16).toString('hex'), leaseUntil: this.now() + this.lease };
    });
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
      return { ...item, status: 'complete', completed: this.now(), uid };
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

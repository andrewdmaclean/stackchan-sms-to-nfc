// In-memory Sync MapItem helper-library subset for the tests; no Twilio account or network access.
const clone = value => JSON.parse(JSON.stringify(value));
const failure = (status, message) => Object.assign(new Error(message), { status });
class MockSyncService {
  constructor({ now = Date.now } = {}) {
    this.now = now;
    this.state = { maps: {} };
  }
  // Local maps are provisioned lazily. Live Sync maps must be created in advance.
  syncMaps(name) {
    if (!/^[a-z][a-z0-9_]*$/.test(name)) throw failure(400, 'Invalid mock map name.');
    if (!Object.hasOwn(this.state.maps, name)) {
      this.state.maps[name] = { revision: 0, items: {} };
    }
    const map = this.state.maps[name];
    const read = key => {
      let item = Object.hasOwn(map.items, key) ? map.items[key] : undefined;
      if (item?.dateExpires && Date.parse(item.dateExpires) <= this.now()) {
        delete map.items[key]; item = undefined;
      }
      if (!item) throw failure(404, 'Sync MapItem not found.');
      return item;
    };
    const validate = data => {
      if (!data || typeof data !== 'object' || Array.isArray(data) || Buffer.byteLength(JSON.stringify(data)) > 16384)
        throw failure(400, 'Sync data must be a JSON object of at most 16 KiB.');
    };
    const syncMapItems = key => ({
      fetch: async () => clone(read(key)),
      update: async ({ data, ifMatch, ttl }) => {
        const current = read(key);
        if (ifMatch !== undefined && current.revision !== ifMatch) throw failure(412, 'Sync revision mismatch.');
        validate(data);
        const item = { ...current, data: clone(data), revision: String(++map.revision), dateUpdated: new Date(this.now()).toISOString() };
        if (ttl !== undefined) item.dateExpires = ttl === 0 ? null : new Date(this.now() + ttl * 1000).toISOString();
        map.items[key] = item; return clone(item);
      },
      remove: async ({ ifMatch } = {}) => {
        const current = read(key);
        if (ifMatch !== undefined && current.revision !== ifMatch) throw failure(412, 'Sync revision mismatch.');
        delete map.items[key]; return true;
      },
    });
    syncMapItems.create = async ({ key, data, ttl }) => {
      if (typeof key !== 'string' || !key.length || key.length > 320 || ['__proto__', 'constructor', 'prototype'].includes(key))
        throw failure(400, 'Invalid Sync item key.');
      try { read(key); throw failure(409, 'Sync MapItem already exists.'); }
      catch (error) { if (error.status !== 404) throw error; }
      validate(data);
      const timestamp = new Date(this.now()).toISOString();
      const item = { key, data: clone(data), revision: String(++map.revision), dateCreated: timestamp,
        dateUpdated: timestamp, dateExpires: ttl ? new Date(this.now() + ttl * 1000).toISOString() : null };
      map.items[key] = item; return clone(item);
    };
    syncMapItems.list = async ({ limit = 50, order = 'asc' } = {}) => {
      const keys = Object.keys(map.items).sort();
      if (order === 'desc') keys.reverse();
      const result = [];
      for (const key of keys) {
        try { result.push(clone(read(key))); } catch (e) { if (e.status !== 404) throw e; }
        if (result.length >= limit) break;
      }
      return result;
    };
    return { syncMapItems };
  }
  snapshot() { return clone(this.state); }
}
module.exports = { MockSyncService };

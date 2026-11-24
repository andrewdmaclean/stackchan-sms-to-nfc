const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Store, validURL, CARD_URL_LIMIT } = require('../backend/store.cjs');
const { MockSyncService } = require('../backend/mock-sync.cjs');
const { createFunctions } = require('../backend/handlers.cjs');

const message = { sid: 'SM123', from: '+16045550123', body: 'https://example.com/profile' };
test('Sync mock enforces revisions, JSON isolation, TTL and unique keys', async () => {
  let now = 1000;
  const sync = new MockSyncService({ now: () => now });
  const items = sync.syncMaps('test_items').syncMapItems;
  const first = await items.create({ key: 'one', data: { count: 1 }, ttl: 10 });
  first.data.count = 99;
  assert.equal((await items('one').fetch()).data.count, 1);
  await assert.rejects(items.create({ key: 'one', data: {} }), { status: 409 });
  const next = await items('one').update({ data: { count: 2 }, ifMatch: first.revision });
  assert.notEqual(next.revision, first.revision);
  await assert.rejects(items('one').update({ data: {}, ifMatch: first.revision }), { status: 412 });
  assert.equal(next.dateExpires, first.dateExpires);
  now += 10001;
  await assert.rejects(items('one').fetch(), { status: 404 });
});
test('independent handlers sharing Sync resolve simultaneous deliveries and competing claims', async () => {
  const sync = new MockSyncService();
  const a = new Store({ sync }), b = new Store({ sync });
  const submissions = await Promise.all([a.create(message), b.create(message)]);
  assert.equal(submissions[0].token, submissions[1].token);
  const { token } = submissions[0];
  const claims = await Promise.allSettled([a.claim(token, 'station-a'), b.claim(token, 'station-b')]);
  assert.equal(claims.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(claims.find(x => x.status === 'rejected').reason.status, 409);
  const snapshot = sync.snapshot();
  assert.equal(Object.keys(snapshot.maps.event_requests.items).length, 1);
  assert.equal(snapshot.maps.event_claim_tokens.items[token].data.message_sid, message.sid);
});
test('SMS retry repairs an interrupted token-index create through the same Function handler', async () => {
  const sync = new MockSyncService();
  const store = new Store({ sync });
  const functions = createFunctions({ store, baseURL: 'https://event.example' });
  const item = await store.create(message);
  await sync.syncMaps('event_claim_tokens').syncMapItems(item.token).remove();
  const reply = await functions.sms({ MessageSid: message.sid, From: message.from, Body: message.body });
  assert.equal(reply.ticket.token, item.token);
  assert.equal((await store.get(item.token)).sid, message.sid);
  const claim = await functions.claim({ token: item.token, station: 'station-a' });
  const done = await functions.complete({ token: item.token, station: 'station-a',
    lease_id: claim.body.lease_id, verified: true, uid: '04AABBCC' });
  assert.equal(done.body.status, 'complete');
});
test('SMS duplicates share a claim; different URLs from the same phone have separate claims', async () => {
  const store = new Store();
  const first = await store.create(message);
  assert.equal((await store.create(message)).token, first.token);
  assert.notEqual((await store.create({ ...message, sid: 'SM124', body: 'https://example.com/other' })).token, first.token);
  await assert.rejects(() => store.create({ ...message, body: 'https://example.com/changed' }), /conflict/);
  assert.throws(() => validURL('javascript:alert(1)'));
  assert.throws(() => validURL('https://user:pass@example.com'));
});
test("a guest's link is found however they typed it, and must fit an NTAG213 card", () => {
  for (const [text, url] of [['twilio.com', 'https://twilio.com/'], [' https://example.com/x ', 'https://example.com/x'],
    ['my site is www.twilio.com/blog!', 'https://www.twilio.com/blog'], ['Look (https://a.io/p?q=1).', 'https://a.io/p?q=1'],
    ['example.com and https://other.com', 'https://example.com/'], ['Twilio.COM/Docs', 'https://twilio.com/Docs']])
    assert.equal(validURL(text), url, text);
  for (const [text, reply] of [['hello', /couldn't find a link/], ['call me at 555.1234', /couldn't find a link/],
    ['javascript:alert(1)', /couldn't find a link/], ['https://user:pass@example.com', /username or password/],
    ['x'.repeat(501), /too long\. Please send just the link/]])
    assert.throws(() => validURL(text), reply, text);
  const longest = 'https://example.com/' + 'a'.repeat(CARD_URL_LIMIT - 20);
  assert.equal(validURL(longest), longest);
  assert.throws(() => validURL(longest + 'a'), /too long to fit on a card \(136 characters max\)/);
  // An NTAG213 holds 144 bytes: NDEF TLV (2) + URI record header (4) + prefix code (1) + URL + terminator (1).
  assert.equal(2 + 4 + 1 + CARD_URL_LIMIT + 1, 144);
});
test('station leases prevent simultaneous use and reject stale completion', async () => {
  let now = 1000;
  const store = new Store({ now: () => now, lease: 100, lifetime: 10000 });
  const { token } = await store.create(message);
  const first = { ...await store.claim(token, 'station-a') };
  assert.equal((await store.claim(token, 'station-a')).leaseId, first.leaseId);
  await assert.rejects(() => store.claim(token, 'station-b'), /another station/);
  now += 101;
  const second = { ...await store.claim(token, 'station-b') };
  await assert.rejects(() => store.finish(token, { station: 'station-a', leaseId: first.leaseId, verified: true, uid: '04AABBCC' }), /ownership/);
  await assert.rejects(() => store.finish(token, { station: 'station-b', leaseId: second.leaseId, verified: false, uid: '04AABBCC' }), /verified/);
  assert.equal((await store.finish(token, { station: 'station-b', leaseId: second.leaseId, verified: true, uid: '04AABBCC' })).status, 'complete');
  await assert.rejects(() => store.claim(token, 'station-a'), /already/);
  assert.equal((await store.finish(token, { station: 'station-b', leaseId: second.leaseId })).status, 'complete');
});

test('a delayed verified receipt can finish an expired lease only while its owner is unchanged', async () => {
  let now = 1000;
  const store = new Store({ now: () => now, lease: 100, lifetime: 10000 });
  const item = await store.create(message);
  const lease = await store.claim(item.token, 'station-a');
  now += 101;
  assert.equal((await store.finish(item.token, { station: 'station-a', leaseId: lease.leaseId,
    verified: true, uid: '04AABBCC' })).status, 'complete');
  const other = await store.create({ ...message, sid: 'SM_OTHER' });
  const oldLease = await store.claim(other.token, 'station-a');
  now += 101;
  await store.claim(other.token, 'station-b');
  await assert.rejects(() => store.finish(other.token, { station: 'station-a', leaseId: oldLease.leaseId,
    verified: true, uid: '04AABBCC' }), /ownership changed/);
});

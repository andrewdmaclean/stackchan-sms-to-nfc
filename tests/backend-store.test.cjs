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
  for (const [text, reply] of [['hello', /doesn't look like a website address/], ['call me at 555.1234', /doesn't look like a website address/],
    ['javascript:alert(1)', /doesn't look like a website address/], ['https://user:pass@example.com', /username or password/],
    ['x'.repeat(501), /too long\. Please send just the website address/]])
    assert.throws(() => validURL(text), reply, text);
  const longest = 'https://example.com/' + 'a'.repeat(CARD_URL_LIMIT - 20);
  assert.equal(validURL(longest), longest);
  assert.throws(() => validURL(longest + 'a'), /too long to fit on an NFC card \(136 characters max\)/);
  // An NTAG213 holds 144 bytes: NDEF TLV (2) + URI record header (4) + prefix code (1) + URL + terminator (1).
  assert.equal(2 + 4 + 1 + CARD_URL_LIMIT + 1, 144);
});
test('the website prompt is optional and never becomes part of the saved link', () => {
  const url = 'https://example.com/booth?q=card';
  for (const draft of ['', 'Paste your website link here:\n', 'Paste your website link here:\r\n',
    'Paste your website link here:', 'Paste your website link here: ', 'Enter your website URL:'])
    assert.equal(validURL(draft + url), url);
  assert.equal(validURL('Paste your website link here:\nexample.com/booth'), 'https://example.com/booth');
  assert.throws(() => validURL('Paste your website link here:\n'), /doesn't look like a website address/);
});
test('valid parentheses in a website path survive prose wrappers without changing the destination', () => {
  for (const text of ['https://en.wikipedia.org/wiki/NFC_(disambiguation)',
    '(https://en.wikipedia.org/wiki/NFC_(disambiguation)).',
    'Read this: (https://en.wikipedia.org/wiki/NFC_(disambiguation)).'])
    assert.equal(validURL(text), 'https://en.wikipedia.org/wiki/NFC_(disambiguation)');
  assert.equal(validURL('Read (https://example.com/path).'), 'https://example.com/path');
});
test('station leases prevent simultaneous use and reject stale completion', async () => {
  let now = 1000;
  const store = new Store({ now: () => now, lease: 100, lifetime: 10000 });
  const { token } = await store.create(message);
  const first = { ...await store.claim(token, 'station-a') };
  assert.equal((await store.claim(token, 'station-a')).leaseId, first.leaseId);
  await assert.rejects(() => store.claim(token, 'station-b'), /another station/);
  now += 101;
  await assert.rejects(() => store.claim(token, 'station-b'), /another station/);
  await store.release(token, { station: 'station-a', leaseId: first.leaseId });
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
  await store.mutate(item.token, current => ({ ...current, notification: {status:'skipped'} }));
  await store.heartbeat({ station: 'station-a', state: 'idle', version: 'test' });
  const other = await store.create({ ...message, sid: 'SM_OTHER' });
  const oldLease = await store.claim(other.token, 'station-a');
  now += 101;
  await assert.rejects(() => store.claim(other.token, 'station-b'), /another station/);
  await store.release(other.token, { station: 'station-a', leaseId: oldLease.leaseId });
  await store.claim(other.token, 'station-b');
  await assert.rejects(() => store.finish(other.token, { station: 'station-a', leaseId: oldLease.leaseId,
    verified: true, uid: '04AABBCC' }), /ownership changed/);
});

test("reply distinguishes a visitor's long website paths without truncating them", async () => {
  const store = new Store();
  const functions = createFunctions({ store, baseURL: 'https://event.example', qrImageURL: token => 'https://event.example/qr?t=' + token });
  const prefix = 'https://example.com/' + 'a'.repeat(70) + '/profile-';
  const replies = await Promise.all(['one', 'two'].map((suffix, i) => functions.sms({ MessageSid: 'SM_long_' + i,
    From: message.from, Body: prefix + suffix })));
  assert.notEqual(replies[0].ticket.token, replies[1].ticket.token);
  for (let i = 0; i < replies.length; i++) assert.ok(replies[i].body.includes((prefix + ['one', 'two'][i]).replace('https://', '')));
});

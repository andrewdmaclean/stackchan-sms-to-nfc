const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MockSyncService } = require('../backend/mock-sync.cjs');
const { makeShortPairToken, resolvePairToken, makePairToken } = require('../backend/functions/pair-auth.private.js');

const context = { DOMAIN_NAME: 'twill-test.twil.io', EVENT_PAIR_SECRET: 'a'.repeat(40) };
const created = 1780000000000;
const request = { token: 'AbCdEf1234', created, expires: created + 86400000, from: '+18445550100', url: 'https://example.com/private' };
const end = created + (30 * 60 * 1000);

function fixture() {
  let clock = created;
  const sync = new MockSyncService({ now: () => clock });
  const claims = sync.syncMaps('event_claim_tokens').syncMapItems;
  return { claims, sync, at: ms => { clock = ms; } };
}

test('one short opaque code is issued on retries and resolves from the existing claim map', async () => {
  const { claims, sync, at } = fixture();
  await claims.create({ key: request.token, data: { schema: 1, message_sid: 'SMexample' }, ttl: 86400 });
  const [code, retry] = await Promise.all([makeShortPairToken(context, claims, request, created), makeShortPairToken(context, claims, request, created)]);
  assert.match(code, /^[A-Za-z0-9_-]{16}$/);
  assert.equal(retry, code);
  assert.ok(!code.includes(request.token));
  const init = sync.snapshot();
  at(created + 1000);
  assert.equal(await makeShortPairToken(context, claims, request, created + 1000), code);
  assert.equal(await resolvePairToken(context, claims, code, created + 1000), request.token);
  assert.deepEqual(sync.snapshot(), init, 'reads and retries must not extend the deadline');
  const indexed = (await claims.list({ limit: 5 })).filter(item => item.key !== request.token);
  assert.equal(indexed.length, 1);
  assert.deepEqual(indexed[0].data, { schema: 1, token: request.token, expires: end / 1000 });
  assert.equal(Date.parse(indexed[0].dateExpires), end);
});

test('short expiry is capped by creation time and the original request expiry, including when Sync cleanup is delayed', async () => {
  const { claims, at } = fixture();
  const early = { ...request, expires: created + 12000 };
  const code = await makeShortPairToken(context, claims, early, created);
  assert.equal(await resolvePairToken(context, claims, code, early.expires - 1), request.token);
  assert.equal(await resolvePairToken(context, claims, code, early.expires), undefined);
  at(early.expires);
  assert.equal(await resolvePairToken(context, claims, code, early.expires), undefined);
  assert.equal(await makeShortPairToken(context, claims, early, early.expires), undefined);
  assert.equal(await makeShortPairToken(context, claims, request, end), undefined);
});

test('a tampered or mismatched Sync record cannot assign someone else’s request', async () => {
  const { claims } = fixture();
  const code = await makeShortPairToken(context, claims, request, created);
  const tampered = (code.startsWith('A') ? 'B' : 'A') + code.slice(1);
  assert.equal(await resolvePairToken(context, claims, tampered, created), undefined);
  assert.equal(await resolvePairToken({ ...context, DOMAIN_NAME: 'other.twil.io' }, claims, code, created), undefined);
  assert.equal(await resolvePairToken({ ...context, EVENT_PAIR_SECRET: 'b'.repeat(40) }, claims, code, created), undefined);
  const [short] = await claims.list({ limit: 5 });
  await claims(short.key).update({ data: { ...short.data, token: '9876543210' } });
  assert.equal(await resolvePairToken(context, claims, code, created), undefined);
  await assert.rejects(makeShortPairToken(context, claims, request, created), /Pairing code conflict/);
  assert.equal((await claims(short.key).fetch()).data.token, '9876543210');
});

test('legacy links still verify without a map lookup and malformed inputs never require one', async () => {
  const unavailable = () => { throw new Error('Map should not be read'); };
  const legacy = makePairToken(context, request, created);
  assert.equal(await resolvePairToken(context, unavailable, legacy, created), request.token);
  for (const bad of [undefined, [], 'toolong-or-unsafe/path', 'short', '../pair?p=...']) {
    assert.equal(await resolvePairToken(context, unavailable, bad, created), undefined);
  }
  assert.equal(await resolvePairToken({}, unavailable, 'abcdefghijklmnop', created), undefined);
  assert.equal(await makeShortPairToken({}, undefined, request, created), undefined);
});

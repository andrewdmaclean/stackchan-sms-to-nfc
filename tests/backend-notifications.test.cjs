const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../backend/store.cjs');
const { MockSyncService } = require('../backend/mock-sync.cjs');
const { createFunctions } = require('../backend/handlers.cjs');
const baseURL = 'https://event.example';
const setup = async (notify, options = {}) => {
  const sync = new MockSyncService({ now: options.now });
  const store = new Store({ sync, ...options });
  const functions = createFunctions({ store, baseURL, notify, reconcile: options.reconcile });
  const request = await store.create({ sid: 'SM_notify', from: '+15555550111', body: 'https://example.com/first' });
  const lease = await store.claim(request.token, 'robot-1');
  const receipt = { token: request.token, station: 'robot-1', lease_id: lease.leaseId, verified: true, uid: '04AABBCC' };
  return { store, functions, request, receipt };
};
test('a rejected completion text is retried without writing or numbering again', async () => {
  const calls = [];
  let now = 1000;
  const { functions, receipt, store } = await setup(async item => {
    calls.push(item);
    if (calls.length === 1) throw Object.assign(new Error('throttled'), { status: 429 });
    return { sid: 'SM' + 'a'.repeat(32), status: 'queued' };
  }, { now: () => now });
  await assert.rejects(functions.complete(receipt), { status: 503 });
  now += 5000;
  const result = await functions.complete(receipt);
  assert.equal(result.body.status, 'complete');
  assert.equal(result.body.card, 1);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].from, '+15555550111');
  assert.equal((await store.get(receipt.token)).notification.status, 'accepted');
  await functions.complete(receipt);
  assert.equal(calls.length, 2);
});
test('concurrent duplicate completions allow only one notification sender', async () => {
  let started, resume, sends = 0;
  const entered = new Promise(resolve => { started = resolve; });
  const blocked = new Promise(resolve => { resume = resolve; });
  const { functions, receipt } = await setup(async () => {
    sends++; started(); await blocked;
    return { sid: 'SM' + 'b'.repeat(32), status: 'queued' };
  });
  const first = functions.complete(receipt);
  await entered;
  await assert.rejects(functions.complete(receipt), { status: 503 });
  resume();
  await first;
  await Promise.all(Array.from({ length: 6 }, () => functions.complete(receipt)));
  assert.equal(sends, 1);
});
test('four simultaneous visitors and two texts from one sender stay independent', async () => {
  const store = new Store();
  const sent = [];
  const functions = createFunctions({ store, baseURL, notify: async item => {
    sent.push({ to: item.from, url: item.url, token: item.token });
    return { sid: 'SM' + String(sent.length).padStart(32, '0') };
  } });
  const requests = await Promise.all(Array.from({ length: 5 }, (_, i) => store.create({
    sid: 'SM_visitor_' + i, from: '+1555555011' + (i % 4), body: 'https://example.com/visitor-' + i,
  })));
  const leases = await Promise.all(requests.slice(0,4).map((r, i) => store.claim(r.token, 'robot-' + i)));
  await assert.rejects(store.claim(requests[4].token, 'robot-4'), /already helping you/);
  for (let i = 3; i >= 0; i--) {
    await functions.complete({ token: requests[i].token, station: 'robot-' + i, lease_id: leases[i].leaseId,
      verified: true, uid: '04AABBCC', to: '+19999999999', From: '+19999999999' });
    await store.heartbeat({station:'robot-'+i,state:'idle',version:'test'});
  }
  const next = await store.claim(requests[4].token, 'robot-4');
  await functions.complete({token:requests[4].token, station:'robot-4',lease_id:next.leaseId,verified:true,uid:'04AABBCC'});
  assert.equal(new Set(requests.map(r => r.token)).size, 5);
  assert.deepEqual(sent.map(m => [m.to, m.url]), [...requests.slice(0,4).toReversed(),requests[4]].map(r => [r.from, r.url]));
});
test('four robots finishing concurrently each acknowledge a distinct card and original recipient', async () => {
  const sync = new MockSyncService(), sent = [];
  const stores = Array.from({ length: 4 }, () => new Store({ sync }));
  const requests = await Promise.all(stores.map((store, i) => store.create({ sid: 'SM_parallel_' + i,
    from: '+1555555020' + i, body: 'https://example.com/parallel-' + i })));
  const leases = await Promise.all(stores.map((store, i) => store.claim(requests[i].token, 'robot-' + i)));
  const results = await Promise.all(stores.map((store, i) => createFunctions({ store, baseURL, notify: async item => {
    sent.push({ token: item.token, to: item.from, url: item.url });
    return { sid: 'SM' + String(i + 1).repeat(32), status: 'queued' };
  } }).complete({ token: requests[i].token, station: 'robot-' + i, lease_id: leases[i].leaseId, verified: true, uid: '04AABBCC' })));
  assert.equal(new Set(results.map(result => result.body.card)).size, 4);
  assert.equal(sent.length, 4);
  for (const request of requests)
    assert.deepEqual(sent.find(message => message.token === request.token), { token: request.token, to: request.from, url: request.url });
});
test('cancel releases only its own unwritten reservation and is safe to repeat', async () => {
  const { functions, store, receipt } = await setup(async () => {});
  const release = { token: receipt.token, station: receipt.station, lease_id: receipt.lease_id };
  assert.equal((await functions.release(release)).body.status, 'pending');
  assert.equal((await functions.release(release)).body.status, 'pending');
  const next = await store.claim(receipt.token, 'robot-2');
  assert.equal((await functions.release(release)).body.status, 'pending');
  assert.equal((await store.get(receipt.token)).station, 'robot-2');
  await assert.rejects(functions.complete(receipt), { status: 409 });
  await store.finish(receipt.token, { station: 'robot-2', leaseId: next.leaseId, verified: true, uid: '04AABBCC' });
  await assert.rejects(functions.release({ token: receipt.token, station: 'robot-2', lease_id: next.leaseId }), { status: 409 });
});
test('late webhook retries never send a QR after its NFC card has completed', async () => {
  const { functions, receipt } = await setup(async () => ({ sid: 'SM' + 'c'.repeat(32) }));
  await functions.complete(receipt);
  const response = await functions.sms({ MessageSid: 'SM_notify', From: '+15555550111', Body: 'https://example.com/first' });
  assert.equal(response.body, '<Response/>');
});
test('a timed-out accepted send is reconciled without sending a second text', async () => {
  let now = 1000, sends = 0, lookups = 0;
  const { functions, receipt, store } = await setup(async () => {
    sends++;
    throw new Error('connection ended before response');
  }, { now: () => now, reconcile: async () => { lookups++; return { sid: 'SM' + 'd'.repeat(32), status: 'sent' }; } });
  await assert.rejects(functions.complete(receipt), { status: 503 });
  now += 5000;
  assert.equal((await functions.complete(receipt)).body.card, 1);
  assert.equal((await store.get(receipt.token)).notification.delivery, 'sent');
  await functions.complete(receipt);
  assert.deepEqual([sends, lookups], [1, 1]);
});
test('unaccepted ambiguous sends wait for history visibility before a bounded resend', async () => {
  let now = 1000, sends = 0, lookups = 0;
  const { functions, receipt, store } = await setup(async () => {
    if (++sends === 1) throw new Error('connection ended');
    return { sid: 'SM' + 'e'.repeat(32), status: 'queued' };
  }, { now: () => now, reconcile: async () => { lookups++; return { inconclusive: false }; } });
  await assert.rejects(functions.complete(receipt), { status: 503 });
  now += 5000;
  await assert.rejects(functions.complete(receipt), { status: 503 });
  assert.equal(sends, 1);
  now += 120000;
  await assert.rejects(functions.complete(receipt), { status: 503 });
  assert.equal((await store.get(receipt.token)).notification.status, 'retry');
  assert.equal((await functions.complete(receipt)).body.status, 'complete');
  assert.deepEqual([sends, lookups], [2, 2]);
});
test('unavailable or incomplete provider history cannot trigger a duplicate send', async () => {
  let now = 1000, sends = 0, lookups = 0;
  const { functions, receipt } = await setup(async () => { sends++; throw new Error('connection ended'); }, {
    now: () => now, reconcile: async () => {
      if (++lookups === 1) throw new Error('provider unavailable');
      return { inconclusive: true };
    },
  });
  await assert.rejects(functions.complete(receipt), { status: 503 });
  for (let i = 0; i < 3; i++) {
    now += 121000;
    await assert.rejects(functions.complete(receipt), { status: 503 });
  }
  assert.deepEqual([sends, lookups], [1, 3]);
});
test('definitive API rejections have a five-attempt cap and permanent failures stop immediately', async () => {
  let now = 1000, attempts = 0;
  const throttled = await setup(async () => { attempts++; throw Object.assign(new Error('throttled'), { status: 429, code: 20429 }); }, { now: () => now });
  for (let i = 0; i < 5; i++) {
    await assert.rejects(throttled.functions.complete(throttled.receipt), { status: 503 });
    now += 61000;
  }
  assert.equal((await throttled.functions.complete(throttled.receipt)).body.notification, 'failed');
  assert.equal(attempts, 5);
  const rejected = await setup(async () => { throw Object.assign(new Error('blocked'), { status: 400, code: 21610 }); });
  assert.equal((await rejected.functions.complete(rejected.receipt)).body.notification, 'failed');
  assert.equal((await rejected.store.get(rejected.receipt.token)).notification.errorCode, 21610);
});
test('HTTP timeout responses require reconciliation rather than an immediate resend', async () => {
  let now = 1000, attempts = 0, lookups = 0;
  const { functions, receipt } = await setup(async () => {
    attempts++; throw Object.assign(new Error('request timeout'), { status: 408 });
  }, { now: () => now, reconcile: async () => { lookups++; return { sid: 'SM' + 'f'.repeat(32), status: 'queued' }; } });
  await assert.rejects(functions.complete(receipt), { status: 503 });
  now += 5000;
  assert.equal((await functions.complete(receipt)).body.notification, 'accepted');
  assert.deepEqual([attempts, lookups], [1, 1]);
});
test('a provider response without a valid message SID never acknowledges notification acceptance', async () => {
  const { functions, receipt, store } = await setup(async () => ({}));
  await assert.rejects(functions.complete(receipt), { status: 503 });
  assert.equal((await store.get(receipt.token)).notification.status, 'uncertain');
});
test('delivery callbacks bind the original recipient and attempt, and cannot regress delivered', async () => {
  const { functions, receipt, store } = await setup(async () => ({ sid: 'SM' + '1'.repeat(32), status: 'queued' }));
  await functions.complete(receipt);
  const item = await store.get(receipt.token), attempt = item.notification.attempt;
  const delivered = { sid: item.notification.sid, status: 'delivered', to: item.from, from: '+15555550100', sender: '+15555550100' };
  await assert.rejects(store.notificationStatus(item.token, attempt, { ...delivered, to: '+15555550999' }), { status: 409 });
  await assert.rejects(store.notificationStatus(item.token, 'wrong-attempt', delivered), { status: 409 });
  await assert.rejects(store.notificationStatus(item.token, attempt, { ...delivered, from: '+15555550999' }), { status: 409 });
  await assert.rejects(store.notificationStatus(item.token, attempt, { ...delivered, sid: 'bad-sid' }), { status: 400 });
  await store.notificationStatus(item.token, attempt, delivered);
  for (const status of ['queued', 'sent', 'failed', 'delivered'])
    await store.notificationStatus(item.token, attempt, { ...delivered, status });
  assert.equal((await store.get(item.token)).notification.delivery, 'delivered');
});
test('a failed carrier callback stops completion retries without another message', async () => {
  let sends = 0;
  const { functions, receipt, store } = await setup(async () => { sends++; return { sid: 'SM' + '2'.repeat(32), status: 'queued' }; });
  await functions.complete(receipt);
  const item = await store.get(receipt.token);
  await store.notificationStatus(item.token, item.notification.attempt, { sid: item.notification.sid,
    status: 'undelivered', to: item.from, from: '+15555550100', sender: '+15555550100', errorCode: '30007' });
  for (let i = 0; i < 3; i++) assert.equal((await functions.complete(receipt)).body.notification, 'failed');
  assert.equal(sends, 1);
  assert.equal((await store.get(item.token)).notification.errorCode, 30007);
});
test('a callback arriving before the send API response safely acknowledges the same outbox attempt', async () => {
  let storeRef;
  const { store, functions, receipt } = await setup(async (item, attempt) => {
    await storeRef.notificationStatus(item.token, attempt, { sid: 'SM' + '3'.repeat(32), status: 'delivered',
      to: item.from, from: '+15555550100', sender: '+15555550100' });
    throw new Error('API connection lost after callback');
  });
  storeRef = store;
  assert.equal((await functions.complete(receipt)).body.notification, 'accepted');
  assert.equal((await store.get(receipt.token)).notification.delivery, 'delivered');
});
test('legacy completed cards reconcile before sending after an upgrade', async () => {
  let sends = 0, lookups = 0;
  const { functions, receipt, store } = await setup(async () => { sends++; }, { reconcile: async item => {
    lookups++; assert.equal(item.notification.legacy, true);
    return { sid: 'SM' + '4'.repeat(32), status: 'delivered' };
  } });
  await store.finish(receipt.token, { station: receipt.station, leaseId: receipt.lease_id, verified: true, uid: receipt.uid });
  await store.number(receipt.token);
  await store.mutate(receipt.token, item => { const { notification, ...legacy } = item; return legacy; });
  assert.equal((await functions.complete(receipt)).body.notification, 'accepted');
  assert.deepEqual([sends, lookups], [0, 1]);
});
test('a stale send lock never acknowledges an unresolved reconciliation owned by another completion', async () => {
  let now = 1000, sendStarted, reconcileStarted, finishSend, finishReconcile;
  const sending = new Promise(resolve => { sendStarted = resolve; });
  const reconciling = new Promise(resolve => { reconcileStarted = resolve; });
  const sendGate = new Promise(resolve => { finishSend = resolve; });
  const reconcileGate = new Promise(resolve => { finishReconcile = resolve; });
  const { functions, receipt, store } = await setup(async () => {
    sendStarted(); await sendGate;
    return { sid: 'SM' + '5'.repeat(32), status: 'queued' };
  }, { now: () => now, reconcile: async () => {
    reconcileStarted(); await reconcileGate;
    return { inconclusive: true };
  } });
  const first = functions.complete(receipt).then(result => result, error => error);
  await sending;
  now += 31000;
  const second = functions.complete(receipt).then(result => result, error => error);
  await reconciling;
  finishSend();
  const firstResult = await first;
  assert.equal((await store.get(receipt.token)).notification.status, 'reconciling');
  finishReconcile();
  const secondResult = await second;
  assert.equal(firstResult.status, 503, 'an unresolved newer owner must keep the robot receipt');
  assert.equal(secondResult.status, 503);
});
test('malformed, missing and expired claims never send a completion text', async () => {
  let now = 1000, sends = 0;
  const { functions, receipt } = await setup(async () => { sends++; return { sid: 'SM' + '6'.repeat(32) }; }, { now: () => now, lifetime: 10000 });
  for (const token of ['bad', 'a'.repeat(10)])
    await assert.rejects(functions.complete({ ...receipt, token }), { status: 404 });
  await assert.rejects(functions.complete({ ...receipt, verified: false }), { status: 400 });
  await assert.rejects(functions.complete({ ...receipt, uid: 'invalid-uid' }), { status: 400 });
  now += 10001;
  await assert.rejects(functions.complete(receipt), { status: 404 });
  assert.equal(sends, 0);
});
for (const retryRejected of [false, true]) test(`a prior-attempt carrier failure cannot replace a newer ${retryRejected ? 'retry' : 'acceptance'}`, async () => {
  let now = 1000, sends = 0;
  const { functions, receipt, store } = await setup(async () => {
    sends++;
    if (sends === 1) throw new Error('response lost');
    if (sends === 2 && retryRejected) throw Object.assign(new Error('throttled'), { status: 429 });
    return { sid: 'SM' + '7'.repeat(32), status: 'queued' };
  }, { now: () => now, reconcile: async () => ({ inconclusive: false }) });
  await assert.rejects(functions.complete(receipt), { status: 503 });
  const originalAttempt = (await store.get(receipt.token)).notification.attempt;
  now += 121000;
  await assert.rejects(functions.complete(receipt), { status: 503 });
  if (retryRejected) await assert.rejects(functions.complete(receipt), { status: 503 });
  else await functions.complete(receipt);
  await store.notificationStatus(receipt.token, originalAttempt, { sid: 'SM' + '8'.repeat(32), status: 'undelivered',
    to: '+15555550111', from: '+15555550100', sender: '+15555550100', errorCode: '30007' });
  const item = await store.get(receipt.token);
  assert.equal(item.notification.status, retryRejected ? 'retry' : 'accepted');
  if (!retryRejected) assert.equal(item.notification.sid, 'SM' + '7'.repeat(32));
  assert.equal(item.notification.history.find(h => h.attempt === originalAttempt).delivery, 'undelivered');
  now += 61000;
  assert.equal((await functions.complete(receipt)).body.notification, 'accepted');
  assert.equal(sends, retryRejected ? 3 : 2);
});

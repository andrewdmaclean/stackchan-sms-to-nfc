const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../backend/store.cjs');
const { MockSyncService } = require('../backend/mock-sync.cjs');

const message = (id, from = `+1604555${String(id).padStart(4, '0')}`) => ({
  sid: `SM_pair_${id}`, from, body: `https://example.com/${id}`,
});
const beat = (store, station, state = 'idle', owner = {}) =>
  store.heartbeat({ station, state, version: 'test', ...owner });
const changeMode = (store, preferred, options = { phone: true, qr: true }) =>
  store.admin({ action: 'settings', settings: { preferred, options, messageIntro: '' } });

function fixture() {
  let clock = 1000000;
  const now = () => clock;
  const sync = new MockSyncService({ now });
  return {
    store: new Store({ sync, now }), peer: new Store({ sync, now }),
    advance(ms) { clock += ms; },
  };
}

test('a pairing page contains only current eligible robots and the remembered choice', async () => {
  const { store, advance } = fixture();
  const request = await store.create(message(1));
  await beat(store, 'offline');
  advance(20001);
  const left = await beat(store, 'left');
  await beat(store, 'right');
  await beat(store, 'paused');
  await beat(store, 'disabled');
  await beat(store, 'busy', 'looking');
  await beat(store, 'held');
  await beat(store, 'identify');
  await beat(store, 'phone-off');
  await store.admin({ action: 'robot', station: 'left', name: 'Left table', color: 'green' });
  await store.admin({ action: 'robot', station: 'paused', paused: true });
  await store.admin({ action: 'robot', station: 'disabled', enabled: false });
  await store.admin({ action: 'robot', station: 'phone-off', options: { phone: false, qr: true } });
  await store.admin({ action: 'identify', station: 'identify' });
  await store.admin({ action: 'assign', station: 'held', token: (await store.create(message(2))).token });

  assert.deepEqual(await store.pairingInfo(request.token, left.routing_token), {
    status: 'pending', preferredStation: 'left', qrFallback: true,
    robots: [{ station: 'left', name: 'Left table', color: 'green' }, { station: 'right', name: 'Robot 3', color: 'none' }],
  });
  assert.equal((await store.pairingInfo(request.token, 'FAKE000000')).preferredStation, null);
  for (const station of ['offline', 'paused', 'disabled', 'busy', 'held', 'identify', 'phone-off', 'unknown']) {
    await assert.rejects(store.pair(request.token, station), { status: 409 }, station);
  }
  assert.equal((await store.get(request.token)).status, 'pending');
  assert.equal((await store.booth.read()).data.robots.unknown, undefined);
});

test('the pairing action offers a single lease and remains idempotent after activation and completion', async () => {
  const { store, peer } = fixture();
  await beat(store, 'left');
  await beat(store, 'right');
  const item = await store.create(message(3));
  const paired = await store.pair(item.token, 'left');
  assert.deepEqual(paired, {
    status: 'reserved', robots: [], preferredStation: null, qrFallback: true,
    robot: { station: 'left', name: 'Robot 1', color: 'none' },
  });
  const offer = (await beat(peer, 'left')).assignment;
  assert.equal(offer.token, item.token);
  const claim = await peer.claim(item.token, 'left');
  assert.deepEqual((await beat(peer, 'left')).assignment, offer);
  await beat(peer, 'left', 'awaiting_card', { token: item.token, lease_id: claim.leaseId });
  assert.deepEqual(await store.pair(item.token, 'left'), paired);
  assert.deepEqual(await store.pair(item.token, 'right'), paired);
  assert.equal((await store.get(item.token)).leaseId, claim.leaseId);
  await peer.finish(item.token, { station: 'left', leaseId: claim.leaseId, verified: true, uid: '04010203' });
  assert.equal((await store.pair(item.token, 'left')).status, 'complete');
  assert.equal((await beat(peer, 'right')).assignment, null);
});

test('simultaneous choices and texts from the same sender cannot reserve a second robot', async () => {
  const { store, peer } = fixture();
  await beat(store, 'a');
  await beat(store, 'b');
  await beat(store, 'c');
  const item = await store.create(message(4));
  const another = await store.create(message(5, item.from));
  const results = await Promise.allSettled([store.pair(item.token, 'a'), peer.pair(item.token, 'b')]);
  const saved = await store.get(item.token);
  assert.equal(saved.status, 'reserved');
  assert.ok(results.some(result => result.value?.robot.station === saved.station));
  assert.ok(results.filter(result => result.status === 'fulfilled').every(result => result.value.robot.station === saved.station));
  await assert.rejects(store.pair(another.token, 'c'), /already helping/);
  const slots = Object.values((await store.booth.read()).data.robots).flatMap(robot => robot.slot ? [robot.slot] : []);
  assert.equal(slots.length, 1);
  assert.equal(slots[0].token, item.token);
  assert.equal((await store.get(another.token)).status, 'pending');
});

test('pairing rejects two visitors selecting the same available robot concurrently', async () => {
  const { store, peer } = fixture();
  await beat(store, 'a');
  const first = await store.create(message(6));
  const second = await store.create(message(7));
  const results = await Promise.allSettled([store.pair(first.token, 'a'), peer.pair(second.token, 'a')]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  const [one, two] = await Promise.all([store.get(first.token), store.get(second.token)]);
  assert.deepEqual([one.status, two.status].sort(), ['pending', 'reserved']);
  assert.ok([first.token, second.token].includes((await beat(store, 'a')).assignment.token));
});

test('a stale pairing selection cannot bypass flow changes, cancellation, or a released visit', async () => {
  const { store } = fixture();
  await beat(store, 'a');
  await beat(store, 'b');
  const item = await store.create(message(8));
  assert.equal(store.phonePairingEnabled(await store.booth.settings()), true);
  assert.equal((await store.pairingInfo(item.token)).status, 'pending');
  await changeMode(store, 'qr');
  assert.equal(store.phonePairingEnabled(await store.booth.settings()), false);
  assert.deepEqual(await store.pair(item.token, 'a'), { status: 'disabled', robots: [], preferredStation: null, qrFallback: true });
  await changeMode(store, 'staff');
  assert.deepEqual(await store.pair(item.token, 'a'), { status: 'disabled', robots: [], preferredStation: null, qrFallback: false });
  await changeMode(store, 'phone');
  await store.admin({ action: 'cancel', token: item.token });
  assert.equal((await store.pair(item.token, 'a')).status, 'canceled');

  const released = await store.create(message(9));
  await store.pair(released.token, 'a');
  await store.withdraw(released.token, 'a');
  assert.equal((await store.pair(released.token, 'a')).status, 'canceled');
  assert.equal((await store.pair(released.token, 'b')).status, 'canceled');
  assert.equal((await store.get(released.token)).status, 'pending', 'separate staff recovery remains available');
  assert.equal((await beat(store, 'a')).assignment, null);
  assert.equal((await beat(store, 'b')).assignment, null);
});

test('an explicit phone-enabled robot stays selectable when new robots are configured without phone mode', async () => {
  const { store } = fixture();
  await changeMode(store, 'phone', { phone: false, qr: true });
  await beat(store, 'left');
  await beat(store, 'right');
  await store.admin({ action: 'robot', station: 'left', options: { phone: true, qr: true } });
  const route = await beat(store, 'left');
  const item = await store.create(message(10));
  assert.equal((await store.startInfo(route.routing_token)).flow, 'phone');
  assert.equal(store.phonePairingEnabled(await store.booth.settings()), true);
  const view = await store.pairingInfo(item.token, route.routing_token);
  assert.deepEqual(view.robots.map(robot => robot.station), ['left']);
  assert.equal(view.preferredStation, 'left');
  assert.equal((await store.pair(item.token, 'left')).status, 'reserved');
});

test('a lost canonical response can recover only the original offered slot', async () => {
  const { store, peer } = fixture();
  await beat(store, 'a');
  await beat(store, 'b');
  const item = await store.create(message(11));
  const mutate = store.mutate.bind(store);
  let fail = true;
  store.mutate = (...args) => {
    if (fail) { fail = false; throw new Error('request write lost'); }
    return mutate(...args);
  };
  await assert.rejects(store.pair(item.token, 'a'), /request write lost/);
  const offer = (await beat(peer, 'a')).assignment;
  assert.equal(offer.token, item.token);
  const view = await peer.pairingInfo(item.token);
  assert.deepEqual(view.robots.map(robot => robot.station), ['a']);
  await assert.rejects(peer.pair(item.token, 'b'), { status: 409 });
  assert.equal((await peer.pair(item.token, 'a')).robot.station, 'a');
  assert.deepEqual((await beat(peer, 'a')).assignment, offer);
});

test('a pairing POST in flight during another selection and release cannot create a replacement lease', async () => {
  const { store, peer } = fixture();
  await beat(store, 'a');
  await beat(store, 'b');
  const item = await store.create(message(12));
  let started, resume;
  const paused = new Promise(resolve => { started = resolve; });
  const allowed = new Promise(resolve => { resume = resolve; });
  const reserve = store.booth.reserve.bind(store.booth);
  store.booth.reserve = async (...args) => { started(); await allowed; return reserve(...args); };
  const pending = store.pair(item.token, 'a');
  await paused;
  try {
    await peer.pair(item.token, 'b');
    await peer.withdraw(item.token, 'b');
  } finally { resume(); }
  assert.equal((await pending).status, 'canceled');
  assert.equal((await beat(peer, 'a')).assignment, null);
  assert.equal((await beat(peer, 'b')).assignment, null);
  assert.equal((await store.get(item.token)).status, 'pending');
});

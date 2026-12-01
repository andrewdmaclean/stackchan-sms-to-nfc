const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { fixture, fixtures } = require('./qr-fixtures.cjs');
const { Store } = require('../backend/store.cjs');
const { createFunctions } = require('../backend/handlers.cjs');

test('the robot decoder reads claim QRs from camera frames (no TextEncoder, like XS) and ignores anything else', async () => {
  require('../scripts/build-cam2qr.cjs')(path.join(__dirname, '../robot/vendor'));
  const { default: Decoder } = await import('../robot/qr-decoder.js');
  const { makeFrame } = await import('./qr-runtime-check.mjs');
  const items = [...fixtures(), fixture('far-short-token', 'SC1:Ab3_-zQ9xK', { width: 160, height: 120, scale: 1.5 })];
  const saved = { TextEncoder: globalThis.TextEncoder, TextDecoder: globalThis.TextDecoder };
  delete globalThis.TextEncoder; delete globalThis.TextDecoder;
  try {
    const decoder = new Decoder();
    for (const item of items) assert.equal(decoder.decode(makeFrame(item)), item.payload, item.name);
  } finally { Object.assign(globalThis, saved); }
});

test('the decoder distinguishes a read QR, an unrelated QR, and no QR, without failing on non-ASCII content', async () => {
  require('../scripts/build-cam2qr.cjs')(path.join(__dirname, '../robot/vendor'));
  const { default: Decoder } = await import('../robot/qr-decoder.js');
  const { makeFrame } = await import('./qr-runtime-check.mjs');
  const decoder = new Decoder();
  for (const [item, status] of [[fixture('claim'), 'read'], [fixture('other', 'https://example.com'), 'wrong'],
    [fixture('blank', undefined, { blank: true }), 'searching'], [fixture('unicode', 'Hello é'), 'detected']]) {
    decoder.decode(makeFrame(item));
    assert.equal(decoder.observation, status, item.name);
  }
});

// The controller against the real backend handlers and store, with a fake camera and NFC reader.
async function harness({ writing, unrelatedFrames = 0, failingWrites = 0, mismatchedReadback = false, tooLarge = false, failAck = false, ackStatus, failReceipt = false, failRelease = false, releaseCommittedThenFailed = false, blockRenewal = false } = {}) {
  const { EventController } = await import('../robot/controller.js');
  let offset = 0, field, saved, writes = 0, ackFails = failAck, inspectFails = false;
  const store = new Store({ now: () => Date.now() + offset });
  let item = await store.create({ sid: 'SM1', from: '+15555550123', body: 'https://example.com/profile' });
  const functions = createFunctions({ store, baseURL: 'https://x.twil.io' });
  const events = [], messages = [], frames = [], timers = new Map();
  let id = 0, claimCalls = 0, releaseRenewal;
  const controller = new EventController({
    station: 'twill-test', enableNFCWrite: writing, now: () => Date.now() + offset,
    camera: { start: async () => events.push('camera.start'), stop: async () => events.push('camera.stop'),
      capture: async () => { const frame = { closed: false, close() { this.closed = true; } }; frames.push(frame); return frame; } },
    decode: () => unrelatedFrames-- > 0 ? undefined : 'SC1:' + item.token,
    post: async (route, body) => {
      events.push(route);
      if (route === '/api/claim' && ++claimCalls > 1 && blockRenewal) await new Promise(resolve => { releaseRenewal = resolve; });
      if (route === '/api/release' && releaseCommittedThenFailed) { await functions.release(body); throw new Error('Reply was lost'); }
      if (route === '/api/complete' && ackFails) throw Object.assign(new Error(ackStatus ? 'Request changed concurrently. Please retry.' : 'offline'), { status: ackStatus });
      if (route === '/api/release' && failRelease) throw new Error('offline');
      if (route === '/api/release') return functions.release ? (await functions.release(body)).body : { released: true };
      return (await (route === '/api/claim' ? functions.claim(body) : functions.complete(body))).body;
    },
    makeReader: () => {
      events.push('reader.create');
      return {
        configure({ antenna }) { events.push('field:' + (antenna ? 'on' : 'off')); },
        inspect: () => { if (inspectFails) throw new Error('RF read failed'); return field && { sak: field.sak, uidHex: field.uidHex || '04aabbccdd', formatted: field.formatted, writable: field.writable }; },
        writeNDEF({ uri }) {
          writes++;
          if (tooLarge) throw new Error('NDEF too large');
          if (failingWrites-- > 0) throw new Error('writePage failed');
          field.uri = mismatchedReadback ? 'https://wrong.example' : uri;
        },
        readNDEF: () => ({ records: field?.uri ? [{ tnf: 1, type: 'U', uri: field.uri }] : [] }),
        close: () => events.push('reader.close'),
      };
    },
    schedule: fn => { timers.set(++id, fn); return id; }, cancel: timer => timers.delete(timer),
    receipt: { load: () => saved, save: value => { if (failReceipt) throw new Error('Flash full'); saved = value; }, clear: () => { saved = undefined; } },
    report: (state, text) => messages.push({ state, text }),
    onFrame(frame) { assert.equal(frame.closed, false, 'frame consumers run before the disposable camera buffer closes'); },
  });
  return { controller, store, item, events, messages, frames, get writes() { return writes; }, get receipt() { return saved; },
    place: (card = {}) => { field = { sak: 0, formatted: true, writable: true, ...card }; },
    online: () => { ackFails = false; },
    remove: () => { field = undefined; },
    failInspections: value => { inspectFails = value; },
    releaseRenewal: () => releaseRenewal?.(),
    advance: ms => { offset += ms; },
    restoreReceipt: value => { saved = value; },
    async nextGuest(sid) {
      field = undefined;
      item = await store.create({ sid, from: '+15555550123', body: 'https://example.com/' + sid });
      return item;
    },
    async tick() { const [key, fn] = timers.entries().next().value; timers.delete(key); await fn(); },
    async until(done, limit = 20) { while (!done()) { if (!limit--) throw new Error('condition not reached'); await this.tick(); } } };
}

test('Twill looks until it sees a claim QR, stops the camera before NFC, and completes only after a verified write', async () => {
  const h = await harness({ unrelatedFrames: 2 });
  await h.controller.look();
  await h.tick(); await h.tick();
  assert.equal(h.controller.state, 'looking', 'frames without a claim QR: keep looking, no network or NFC');
  assert.ok(!h.events.some(e => e === '/api/claim' || e.startsWith('field:')));
  await h.tick();
  assert.ok(h.frames.every(frame => frame.closed), 'all captured frames are released after observers and decode');
  assert.deepEqual(h.messages.at(-1), { state: 'awaiting_card', text: 'Place your NFC card flat on my head' });
  assert.ok(h.events.lastIndexOf('camera.stop') < h.events.indexOf('/api/claim'), 'camera off before the network');
  h.place();
  await h.until(() => h.controller.state === 'done');
  assert.equal(h.messages.at(-1).text, 'Yay! Card #1 today!');
  assert.equal((await h.store.get(h.item.token)).status, 'complete');
  assert.deepEqual([h.writes, h.receipt, h.events.at(-1)], [1, undefined, '/api/complete']);
  assert.ok(h.events.includes('reader.close'), 'RF field off and reader released after the write');
});

test('bad, locked or too-small cards are turned away without writing; a good card then works', async () => {
  const h = await harness();
  await h.controller.look(); await h.tick();
  for (const [card, text] of [[{ sak: 0x08 }, 'That NFC card is unsupported.'], [{ writable: false }, 'That NFC card is locked.']]) {
    h.place(card);
    await h.until(() => h.messages.at(-1).text === text);
  }
  assert.equal(h.writes, 0);
  h.place();
  await h.until(() => h.controller.state === 'done');
  const small = await harness({ tooLarge: true });
  await small.controller.look(); await small.tick(); small.place();
  await small.until(() => small.messages.at(-1).text === 'NFC card is too small.');
  assert.equal(small.writes, 1, 'no pointless retries');
});

test('a write is retried, then by another tap, and never completes unless the card reads back the link', async () => {
  const flaky = await harness({ failingWrites: 3 });
  await flaky.controller.look(); await flaky.tick(); flaky.place();
  await flaky.until(() => flaky.messages.at(-1).text === 'Lift your NFC card and retry.');
  assert.equal(flaky.writes, 3, 'a failed NFC card must be lifted before another write');
  flaky.remove(); await flaky.tick(); await flaky.tick(); flaky.place();
  await flaky.until(() => flaky.controller.state === 'done');
  assert.equal(flaky.events.filter(e => e === '/api/claim').length, 1, 'the guest never shows the QR again');
  const wrong = await harness({ mismatchedReadback: true });
  await wrong.controller.look(); await wrong.tick(); wrong.place();
  await wrong.until(() => wrong.messages.at(-1).text === 'Lift your NFC card and retry.');
  assert.ok(!wrong.events.includes('/api/complete'));
});

test('a lost completion never holds anyone up: the guest is done, and it is retried quietly before the next look', async () => {
  const h = await harness({ failAck: true });
  await h.controller.look(); await h.tick(); h.place();
  await h.until(() => h.controller.state === 'done');
  assert.ok(h.receipt);
  await h.controller.look();
  assert.deepEqual([h.controller.state, Boolean(h.receipt)], ['error', true], 'offline receipt keeps this station occupied until saved');
  await h.controller.stop(); h.online();
  await h.controller.look();
  assert.deepEqual([h.receipt, h.writes, h.messages.at(-1).state], [undefined, 1, 'looking']);
});

test('scanner-only mode never touches NFC; failures select clear visitor recoveries', async () => {
  const scan = await harness({ writing: false });
  await scan.controller.look(); await scan.tick();
  assert.equal(scan.controller.state, 'claimed');
  assert.ok(!scan.events.includes('reader.create'));
  const { friendlyError } = await import('../robot/controller.js');
  const error = (message, status) => Object.assign(new Error(message), { status });
  assert.equal(friendlyError(error('This request has already been written.', 409)), 'That code was already used!');
  assert.equal(friendlyError(error('Claim expired. Send your URL again.', 410)), 'Code expired. Text link again.');
  assert.equal(friendlyError(error('Backend request timed out')), 'Oops! A hiccup. Try again?');
});

test('an offline completion preserves a legacy receipt and blocks a second write until saved', async () => {
  const h = await harness({ failAck: true });
  await h.controller.look(); await h.tick(); h.place(); await h.until(() => h.controller.state === 'done');
  const first = h.receipt[0]; h.restoreReceipt(first);
  await h.nextGuest('SM2'); await h.controller.look();
  assert.equal(h.controller.state, 'error'); assert.equal(h.writes, 1);
  assert.equal(h.receipt.token, first.token, 'legacy single-object receipt is preserved');
  h.advance(120001); h.online(); await h.controller.look();
  assert.equal(h.receipt, undefined); assert.equal(h.writes, 1);
  assert.equal((await h.store.get(first.token)).status, 'complete');
  await h.store.booth.heartbeat({ station: 'twill-test', version: 'test', state: 'idle' });
  await h.tick(); h.place(); await h.until(() => h.controller.state === 'done');
  assert.equal(h.writes, 2);
});

test('a retained pending queue pauses new writes and drains after the completion endpoint recovers', async () => {
  const h = await harness({ failAck: true });
  await h.controller.look(); await h.tick(); h.place(); await h.until(() => h.controller.state === 'done');
  const saved = h.receipt[0];
  h.restoreReceipt(Array.from({ length: 12 }, () => ({ ...saved })));
  await h.controller.look();
  assert.equal(h.controller.state, 'error'); assert.equal(h.messages.at(-1).text, 'Saving cards. Try again soon.');
  assert.equal(h.writes, 1);
  h.online(); await h.controller.look();
  assert.equal(h.controller.state, 'looking'); assert.equal(h.receipt, undefined); assert.equal(h.writes, 1);
});


test('a card present at claim cannot be overwritten until it is removed and freshly placed', async () => {
  const h = await harness(); h.place();
  await h.controller.look(); await h.tick();
  assert.equal(h.controller.state, 'card_left');
  for (let i = 0; i < 4; i++) await h.tick();
  assert.equal(h.writes, 0);
  h.failInspections(true); await h.tick(); await h.tick();
  assert.equal(h.controller.state, 'card_left', 'read errors are not proof that the NFC card was removed');
  h.failInspections(false); h.remove(); await h.tick(); await h.tick();
  assert.equal(h.controller.state, 'awaiting_card');
  h.place(); await h.until(() => h.controller.state === 'done'); assert.equal(h.writes, 1);
});

test('cancel confirmation pauses writing; cancel releases only this reserved request', async () => {
  const h = await harness(); await h.controller.look(); await h.tick();
  assert.equal(h.controller.confirmCancel(), true); h.place();
  await h.tick(); await h.tick(); assert.equal(h.writes, 0);
  assert.equal(await h.controller.cancelClaim(), true);
  assert.equal(h.controller.state, 'ready');
  assert.ok(h.events.includes('/api/release')); assert.equal(h.writes, 0);
});

test('success waits for removal, leaves the NFC card untouched, and then signals the next visit', async () => {
  const h = await harness(); await h.controller.look(); await h.tick(); h.place();
  await h.until(() => h.controller.state === 'done'); h.controller.watchRemoval();
  await h.tick(); await h.tick(); assert.equal(h.controller.state, 'done'); assert.equal(h.writes, 1);
  h.remove(); await h.tick(); assert.equal(h.controller.state, 'done');
  await h.tick(); assert.equal(h.controller.state, 'ready'); assert.equal(h.writes, 1);
});

test('a flash persistence failure after verification never rewrites the already-finished NFC card', async () => {
  const h = await harness({ failReceipt: true }); await h.controller.look(); await h.tick(); h.place();
  await h.until(() => h.controller.state === 'error');
  assert.equal(h.writes, 1); assert.match(h.messages.at(-1).text, /written.*staff/i);
  await h.controller.stop();
  assert.equal(h.events.includes('/api/release'), false, 'never release a verified write when its receipt could not persist');
});


test('an expired reservation cannot write even if the visitor finally places an NFC card', async () => {
  const h = await harness(); await h.controller.look(); await h.tick();
  h.advance(120001); h.place(); await h.tick();
  assert.equal(h.controller.state, 'error'); assert.equal(h.writes, 0);
  assert.match(h.messages.at(-1).text, /too slow/i);
});

test('malformed pending receipts stop new writes without preventing safe camera and NFC cleanup', async () => {
  const h = await harness(); h.restoreReceipt([null]);
  await h.controller.look();
  assert.equal(h.controller.state, 'error'); assert.match(h.messages.at(-1).text, /staff/i);
  await h.controller.stop();
  assert.equal(h.controller.state, 'idle');
  assert.equal(h.writes, 0);
  assert.deepEqual(h.receipt, [null], 'never silently discard unacknowledged receipts');
});


test('a failed cancel keeps NFC off and never resumes writing until Keep going is explicitly chosen', async () => {
  const h = await harness({ failRelease: true }); await h.controller.look(); await h.tick();
  h.controller.confirmCancel(); h.place();
  assert.equal(await h.controller.cancelClaim(), false);
  assert.equal(h.controller.state, 'cancel_failed');
  assert.equal(h.controller.reader, undefined);
  assert.equal(h.writes, 0);
  assert.equal(h.controller.timer, undefined, 'no background NFC poll can write after Cancel visit');
  await h.controller.keepGoing();
  assert.equal(h.controller.state, 'awaiting_card');
  await h.until(() => h.controller.state === 'done');
  assert.equal(h.writes, 1);
});


test('Keep going refreshes the reservation after a release committed but its response was lost', async () => {
  const h = await harness({ releaseCommittedThenFailed: true, blockRenewal: true });
  await h.controller.look(); await h.tick();
  const originalLease = h.controller.claim.lease_id;
  h.controller.confirmCancel(); h.place(); await h.controller.cancelClaim();
  assert.equal((await h.store.get(h.item.token)).status, 'pending');
  const resuming = h.controller.keepGoing();
  await Promise.resolve();
  assert.equal(h.controller.state, 'claiming');
  assert.equal(h.controller.reader, undefined);
  assert.equal(h.writes, 0, 'no NFC writes while the renewed lease is unresolved');
  h.releaseRenewal(); await resuming;
  assert.notEqual(h.controller.claim.lease_id, originalLease);
  await h.until(() => h.controller.state === 'done');
  assert.equal(h.writes, 1);
  assert.equal((await h.store.get(h.item.token)).status, 'complete');
});

test('Keep going after ambiguous cancel cannot write if another robot already claimed the released QR', async () => {
  const h = await harness({ releaseCommittedThenFailed: true });
  await h.controller.look(); await h.tick();
  h.controller.confirmCancel(); h.place(); await h.controller.cancelClaim();
  await h.store.claim(h.item.token, 'another-robot');
  await h.controller.keepGoing();
  assert.equal(h.controller.state, 'error');
  assert.match(h.messages.at(-1).text, /another/i);
  assert.equal(h.writes, 0);
  assert.equal(h.controller.reader, undefined);
});


test('a transient completion conflict preserves its durable receipt and retries without rewriting NFC', async () => {
  const h = await harness({ failAck: true, ackStatus: 409 });
  await h.controller.look(); await h.tick(); h.place();
  await h.until(() => h.controller.state === 'done');
  assert.ok(h.receipt); assert.equal(h.writes, 1);
  h.online(); await h.controller.retryPending();
  assert.equal(h.receipt, undefined); assert.equal(h.writes, 1);
  assert.equal((await h.store.get(h.item.token)).status, 'complete');
});


test('cross-robot handoff errors preserve the robot name for visitor recovery', async () => {
  const { friendlyError } = await import('../robot/controller.js');
  const error = Object.assign(new Error('Robot B is already helping you. Before moving, tap Back on that robot and confirm cancellation. Ask staff if unavailable.'), { status: 409 });
  assert.equal(friendlyError(error), 'Visit at robot: Robot B');
});

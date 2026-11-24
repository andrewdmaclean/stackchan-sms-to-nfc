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
async function harness({ writing, unrelatedFrames = 0, failingWrites = 0, mismatchedReadback = false, tooLarge = false, failAck = false } = {}) {
  const { EventController } = await import('../robot/controller.js');
  let offset = 0, field, saved, writes = 0, ackFails = failAck;
  const store = new Store({ now: () => Date.now() + offset });
  let item = await store.create({ sid: 'SM1', from: '+15555550123', body: 'https://example.com/profile' });
  const functions = createFunctions({ store, baseURL: 'https://x.twil.io' });
  const events = [], messages = [], frames = [], timers = new Map();
  let id = 0;
  const controller = new EventController({
    station: 'twill-test', enableNFCWrite: writing,
    camera: { start: async () => events.push('camera.start'), stop: async () => events.push('camera.stop'),
      capture: async () => { const frame = { closed: false, close() { this.closed = true; } }; frames.push(frame); return frame; } },
    decode: () => unrelatedFrames-- > 0 ? undefined : 'SC1:' + item.token,
    post: async (route, body) => {
      events.push(route);
      if (route === '/api/complete' && ackFails) throw new Error('offline');
      return (await (route === '/api/claim' ? functions.claim(body) : functions.complete(body))).body;
    },
    makeReader: () => {
      events.push('reader.create');
      return {
        configure({ antenna }) { events.push('field:' + (antenna ? 'on' : 'off')); },
        inspect: () => field && { sak: field.sak, uidHex: '04aabbccdd', formatted: field.formatted, writable: field.writable },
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
    receipt: { load: () => saved, save: value => { saved = value; }, clear: () => { saved = undefined; } },
    report: (state, text) => messages.push({ state, text }),
    onFrame(frame) { assert.equal(frame.closed, false, 'frame consumers run before the disposable camera buffer closes'); },
  });
  return { controller, store, item, events, messages, frames, get writes() { return writes; }, get receipt() { return saved; },
    place: (card = {}) => { field = { sak: 0, formatted: true, writable: true, ...card }; },
    online: () => { ackFails = false; },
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
  assert.deepEqual(h.messages.at(-1), { state: 'awaiting_card', text: 'Hold your card on my reader!' });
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
  for (const [card, text] of [[{ sak: 0x08 }, "Hmm, that card won't work."], [{ writable: false }, 'That card is locked tight!']]) {
    h.place(card);
    await h.until(() => h.messages.at(-1).text === text);
  }
  assert.equal(h.writes, 0);
  h.place();
  await h.until(() => h.controller.state === 'done');
  const small = await harness({ tooLarge: true });
  await small.controller.look(); await small.tick(); small.place();
  await small.until(() => small.messages.at(-1).text === 'Link too long for that card!');
  assert.equal(small.writes, 1, 'no pointless retries');
});

test('a write is retried, then by another tap, and never completes unless the card reads back the link', async () => {
  const flaky = await harness({ failingWrites: 3 });
  await flaky.controller.look(); await flaky.tick(); flaky.place();
  await flaky.until(() => flaky.messages.at(-1).text === 'Hold it still and tap again!');
  await flaky.until(() => flaky.controller.state === 'done');
  assert.equal(flaky.events.filter(e => e === '/api/claim').length, 1, 'the guest never shows the QR again');
  const wrong = await harness({ mismatchedReadback: true });
  await wrong.controller.look(); await wrong.tick(); wrong.place();
  await wrong.until(() => wrong.messages.at(-1).text === 'Hold it still and tap again!');
  assert.ok(!wrong.events.includes('/api/complete'));
});

test('a lost completion never holds anyone up: the guest is done, and it is retried quietly before the next look', async () => {
  const h = await harness({ failAck: true });
  await h.controller.look(); await h.tick(); h.place();
  await h.until(() => h.controller.state === 'done');
  assert.ok(h.receipt);
  await h.controller.look();
  assert.deepEqual([h.controller.state, Boolean(h.receipt)], ['looking', true], 'still offline: look for the next guest anyway');
  await h.controller.stop(); h.online();
  await h.controller.look();
  assert.deepEqual([h.receipt, h.writes, h.messages.at(-1).state], [undefined, 1, 'looking']);
});

test('scanner-only mode never touches NFC; failures say what to do next within the balloon', async () => {
  const scan = await harness({ writing: false });
  await scan.controller.look(); await scan.tick();
  assert.equal(scan.controller.state, 'claimed');
  assert.ok(!scan.events.includes('reader.create'));
  const { friendlyError } = await import('../robot/controller.js');
  const error = (message, status) => Object.assign(new Error(message), { status });
  assert.equal(friendlyError(error('This request has already been written.', 409)), 'That QR was already used!');
  assert.equal(friendlyError(error('Claim expired. Send your URL again.', 410)), 'QR expired. Send link again!');
  assert.equal(friendlyError(error('Backend request timed out')), 'Oops! A hiccup. Try again?');
});

test('multiple offline completions survive a legacy receipt, later writes, and the lease timeout', async () => {
  const h = await harness({ failAck: true });
  await h.controller.look(); await h.tick(); h.place();
  await h.until(() => h.controller.state === 'done');
  const first = h.receipt[0];
  h.restoreReceipt(first); // a receipt left in flash by the previous single-receipt build
  const second = await h.nextGuest('SM2');
  await h.controller.look(); await h.tick(); h.place();
  await h.until(() => h.controller.state === 'done');
  assert.deepEqual(h.receipt.map(saved => saved.token), [first.token, second.token]);
  h.advance(120001); h.online();
  await h.controller.look();
  assert.equal(h.receipt, undefined);
  assert.equal(h.writes, 2, 'recovery never writes either physical card again');
  assert.equal((await h.store.get(first.token)).status, 'complete');
  assert.equal((await h.store.get(second.token)).status, 'complete');
});

test('a full pending queue pauses new writes and drains after the completion endpoint recovers', async () => {
  const h = await harness({ failAck: true });
  for (let i = 0; i < 12; i++) {
    if (i) await h.nextGuest('SM' + (i + 1));
    await h.controller.look(); await h.tick(); h.place();
    await h.until(() => h.controller.state === 'done');
  }
  assert.equal(h.receipt.length, 12);
  await h.controller.look();
  assert.equal(h.controller.state, 'error');
  assert.equal(h.messages.at(-1).text, 'Saving cards. Try again soon.');
  assert.equal(h.writes, 12);
  h.online(); await h.controller.look();
  assert.equal(h.controller.state, 'looking');
  assert.equal(h.receipt, undefined);
  assert.equal(h.writes, 12);
});

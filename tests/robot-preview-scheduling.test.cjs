const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./qr-fixtures.cjs');

const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const settle = () => new Promise(resolve => setImmediate(resolve));

async function harness() {
  const { EventController } = await import('../robot/controller.js');
  const h = { clock: 0, frames: [], events: [], images: [], messages: [], posts: [], decodeCalls: 0, uiCalls: 0 };
  const timers = new Map();
  let timerID = 0;
  h.decode = async () => undefined;
  h.ui = settle;
  h.capture = async () => {};
  h.pixels = () => new Uint8Array(160 * 120 * 2).fill(0x4d);
  h.controller = new EventController({
    station: 'twill-preview-test', enableNFCWrite: false, previewInterval: 200,
    now: () => h.clock,
    camera: {
      async capture() {
        const id = h.frames.length + 1;
        const bytes = h.pixels(id);
        const frame = { id, width: 160, height: 120, imageType: 'rgb565le', buffer: bytes.buffer,
          closed: false, closeCalls: 0,
          close() {
            this.closeCalls++;
            assert.equal(this.closed, false, 'each native camera frame is closed exactly once');
            this.closed = true;
            bytes.fill(0);
            h.events.push('close:' + id);
          },
        };
        h.frames.push(frame);
        h.events.push('capture:' + id);
        await h.capture(frame);
        return frame;
      },
      async stop() { h.events.push('camera.stop'); },
    },
    onFrame(frame) {
      if (!frame) return;
      assert.equal(frame.closed, false, 'preview copies native bytes while they are still owned');
      h.images.push({ id: frame.id, first: new Uint8Array(frame.buffer)[0] });
      h.events.push('preview:' + frame.id);
    },
    async decode(snapshot, options) {
      h.decodeCalls++;
      h.events.push('decode');
      return h.decode(snapshot, options);
    },
    async yieldToUI() {
      h.uiCalls++;
      h.clock += 100;
      h.events.push('ui');
      await h.ui(h.uiCalls);
    },
    async post(path, body) {
      h.posts.push({ path, body });
      h.events.push('post:' + path);
      return { url: 'https://example.com', lease_id: 'fresh-lease', lease_until: h.clock + 120000 };
    },
    makeReader() { throw new Error('Scanning-only scheduling checks must not open NFC'); },
    report: (state, text) => h.messages.push({ state, text }),
    schedule(fn) { timers.set(++timerID, fn); return timerID; },
    cancel(id) { timers.delete(id); },
    receipt: { load() {}, save() {}, clear() {} },
  });
  h.tick = async () => {
    const next = timers.entries().next().value;
    assert.ok(next, 'the scan loop has a scheduled task');
    timers.delete(next[0]);
    await next[1]();
  };
  return h;
}

test('native frames close before asynchronous decoding and live preview frames do not replace the QR snapshot', async () => {
  const h = await harness();
  h.pixels = id => new Uint8Array(160 * 120 * 2).fill(id);
  h.decode = async (snapshot, options) => {
    assert.equal(h.frames[0].closed, true, 'the scarce hardware frame is released before QR work begins');
    assert.notEqual(snapshot.buffer, h.frames[0].buffer);
    assert.equal(new Uint8Array(snapshot.buffer)[0], 1, 'snapshot survives native frame disposal');
    await options.yield();
    await options.yield();
    assert.equal(h.frames.length, 3, 'new frames arrive while the original image is decoded');
    assert.equal(new Uint8Array(snapshot.buffer)[0], 1, 'live preview updates do not alter the original QR image');
    return 'SC1:abcdefghij';
  };
  await h.controller.look();
  await h.tick();
  assert.equal(h.decodeCalls, 1, 'fresh preview frames are never recursively decoded');
  assert.deepEqual(h.images.map(image => image.first), [1, 2, 3]);
  assert.ok(h.frames.every(frame => frame.closed && frame.closeCalls === 1));
  assert.ok(h.events.indexOf('preview:1') < h.events.indexOf('decode'));
  assert.ok(h.events.indexOf('close:1') < h.events.indexOf('decode'));
  assert.ok(h.events.indexOf('ui') < h.events.indexOf('decode'), 'Piu can paint before expensive QR work');
  assert.deepEqual(h.posts, [{ path: '/api/claim', body: { token: 'abcdefghij', station: 'twill-preview-test' } }]);
  assert.equal(h.controller.state, 'claimed');
});

test('the actual cooperative decoder keeps preview captures moving without decoding those fresh frames again', async () => {
  const h = await harness();
  const { default: Decoder } = await import('../robot/qr-decoder.js');
  const { makeFrame } = await import('./qr-runtime-check.mjs');
  const source = new Uint8Array(makeFrame(fixture('claim', undefined, { width: 160, height: 120, scale: 3 })).buffer);
  h.pixels = id => id === 1 ? source.slice() : new Uint8Array(source.length).fill(id);
  const decoder = new Decoder();
  h.decode = (snapshot, options) => decoder.decodeAsync(snapshot, options);
  await h.controller.look();
  await h.tick();
  assert.equal(h.decodeCalls, 1);
  assert.ok(h.images.length >= 10, 'preview refreshes throughout the image-row batches');
  assert.ok(h.frames.every(frame => frame.closed && frame.closeCalls === 1));
  assert.equal(h.posts.length, 1);
  assert.equal(h.posts[0].body.token, 'abcdefghij');
  assert.equal(decoder.observation, 'read');
});

test('Back while decoding is suspended prevents a late QR result from claiming or replacing the home state', async () => {
  const h = await harness(), entered = deferred(), resume = deferred();
  h.decode = async () => { entered.resolve(); await resume.promise; return 'SC1:abcdefghij'; };
  await h.controller.look();
  const scan = h.tick();
  await entered.promise;
  await h.controller.stop();
  resume.resolve();
  await scan;
  assert.equal(h.controller.state, 'idle');
  assert.deepEqual(h.messages.map(message => message.state), ['looking', 'idle']);
  assert.equal(h.posts.length, 0);
  assert.ok(h.frames.every(frame => frame.closed && frame.closeCalls === 1));
});

test('Back during a decoder yield cancels before another camera capture and suppresses stale errors', async () => {
  const h = await harness(), entered = deferred(), resume = deferred();
  h.ui = async count => {
    if (count === 2) { entered.resolve(); await resume.promise; }
    else await settle();
  };
  h.decode = async (_snapshot, options) => { await options.yield(); return 'SC1:abcdefghij'; };
  await h.controller.look();
  const scan = h.tick();
  await entered.promise;
  await h.controller.stop();
  resume.resolve();
  await scan;
  assert.equal(h.frames.length, 1, 'the canceled yield cannot start a new native camera request');
  assert.equal(h.posts.length, 0);
  assert.equal(h.controller.state, 'idle');
  assert.deepEqual(h.messages.map(message => message.state), ['looking', 'idle']);
  assert.ok(h.frames.every(frame => frame.closed && frame.closeCalls === 1));
});

test('Back during an in-flight preview capture closes its late frame without drawing or claiming it', async () => {
  const h = await harness(), entered = deferred(), resume = deferred();
  h.capture = async frame => { if (frame.id === 2) { entered.resolve(); await resume.promise; } };
  h.decode = async (_snapshot, options) => { await options.yield(); return 'SC1:abcdefghij'; };
  await h.controller.look();
  const scan = h.tick();
  await entered.promise;
  await h.controller.stop();
  resume.resolve();
  await scan;
  assert.deepEqual(h.images.map(image => image.id), [1], 'late preview cannot draw into the home screen');
  assert.equal(h.frames.length, 2);
  assert.ok(h.frames.every(frame => frame.closed && frame.closeCalls === 1));
  assert.equal(h.posts.length, 0);
  assert.equal(h.controller.state, 'idle');
  assert.deepEqual(h.messages.map(message => message.state), ['looking', 'idle']);
});

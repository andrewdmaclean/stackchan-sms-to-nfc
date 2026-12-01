const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture, fixtures } = require('./qr-fixtures.cjs');

test('cooperative QR decoding preserves every synchronous fixture and full-resolution distant codes', async () => {
  const { default: Decoder } = await import('../robot/qr-decoder.js');
  const { makeFrame } = await import('./qr-runtime-check.mjs');
  const decoder = new Decoder();
  const items = [...fixtures(), fixture('far-full-resolution', 'SC1:Ab3_-zQ9xK', { width: 160, height: 120, scale: 1.5 }),
    fixture('non-ASCII-content', 'Hello é')];
  for (const item of items) {
    const frame = makeFrame(item);
    const before = new Uint8Array(frame.buffer).slice();
    const expected = decoder.decode(frame), observation = decoder.observation;
    assert.equal(await decoder.decodeAsync(frame), expected, item.name);
    assert.equal(decoder.observation, observation, item.name + ' observation');
    assert.deepEqual(new Uint8Array(frame.buffer), before, 'decoding does not change the camera snapshot');
  }
});

test('image-row checkpoints let real event-loop work run before QR decoding finishes', async () => {
  const { default: Decoder } = await import('../robot/qr-decoder.js');
  const { makeFrame } = await import('./qr-runtime-check.mjs');
  const decoder = new Decoder(), stages = [];
  let finished = false, serviced = 0;
  const promise = decoder.decodeAsync(makeFrame(fixture('small', undefined, { width: 160, height: 120, scale: 3 })), {
    yield(stage) {
      stages.push(stage);
      return new Promise(resolve => setImmediate(() => {
        assert.equal(finished, false, 'touch/display work is serviced before the result');
        serviced++;
        resolve();
      }));
    },
  });
  assert.equal(await promise, 'SC1:abcdefghij');
  finished = true;
  for (const stage of ['grayscale', 'histogram', 'integral', 'threshold', 'finders', 'detection'])
    assert.ok(stages.includes(stage), stage + ' has a cooperative boundary');
  assert.ok(stages.filter(stage => stage === 'threshold').length >= 10, 'thresholding yields during rows, not just after the slow stage');
  assert.ok(stages.filter(stage => stage === 'finders').length >= 10, 'finder scanning yields during rows');
  assert.equal(serviced, stages.length);
});

test('canceling between row batches stops stale decoding without publishing an observation', async () => {
  const { default: Decoder } = await import('../robot/qr-decoder.js');
  const { makeFrame } = await import('./qr-runtime-check.mjs');
  const decoder = new Decoder();
  decoder.observation = 'searching';
  let yields = 0;
  const canceled = new Error('Scan generation changed');
  await assert.rejects(decoder.decodeAsync(makeFrame(fixture('small', undefined, { width: 160, height: 120, scale: 3 })), {
    async yield() { if (++yields === 5) throw canceled; },
  }), error => error === canceled);
  assert.equal(yields, 5, 'no more batches run after cancellation');
  assert.equal(decoder.observation, 'searching', 'canceled work cannot overwrite the current visit');
});

test('cooperative decoding rejects malformed frames before scheduling any image work', async () => {
  const { default: Decoder } = await import('../robot/qr-decoder.js');
  const decoder = new Decoder();
  let yields = 0;
  await assert.rejects(decoder.decodeAsync({ width: 160, height: 120, imageType: 'jpeg', buffer: new ArrayBuffer(10) }, {
    async yield() { yields++; },
  }), /RGB565/);
  assert.equal(yields, 0);
});

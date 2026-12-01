const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
function load() {
  const source = fs.readFileSync(path.join(__dirname, '../robot/visitor-placement.js'), 'utf8')
    .replace(/^import .*\n/gm, '').replace('export const PLACEMENT_SIZE', 'const PLACEMENT_SIZE')
    .replace('export default function createVisitorPlacement', 'function createVisitorPlacement');
  class Bitmap { constructor(width, height, format, buffer) { Object.assign(this, { width, height, format, buffer }); } }
  Bitmap.RGB565LE = 7;
  Bitmap.RGB565BE = 8;
  class Port {
    constructor(_, options) { Object.assign(this, options); this.behavior = new options.Behavior(); }
    invalidate() { this.invalidated = true; }
    drawBitmap(bitmap, x, y) { this.drawn = [...(this.drawn || []), { bitmap, x, y }]; }
    clearBitmap() { this.cleared = true; }
  }
  const Modules = { importNow(name) {
    if (name === 'mc/config') return { format: 'RGB565LE' };
    if (name === 'runtime-bitmap-port') return Port;
    if (name === 'commodetto/Bitmap') return Bitmap;
    throw new Error('Unexpected host module ' + name);
  } };
  const helperSource = fs.readFileSync(path.join(__dirname, '../robot/bitmap-format.js'), 'utf8')
    .replace(/^import .*\n/gm, '').replace(/^export /gm, '');
  const helpers = vm.runInNewContext(helperSource + '; ({bitmapTarget, prepareRGB565LE, copyRGB565})', { Modules, Uint8Array, Error });
  return vm.runInNewContext(source + '; ({createVisitorPlacement, PALETTE, RLE, PLACEMENT_SIZE})', {
    ...helpers, Modules, Behavior: class {}, Uint8Array, parseInt, Error,
  });
}
test('CoreS3 placement artwork is complete and compact', () => {
  const { PALETTE, RLE, PLACEMENT_SIZE } = load();
  assert.equal(PLACEMENT_SIZE.width, 144);
  assert.equal(PLACEMENT_SIZE.height, 58);
  let pixels = 0;
  for (let i = 0; i < RLE.length; i += 4) {
    pixels += parseInt(RLE.slice(i, i + 2), 16);
    assert.ok(parseInt(RLE.slice(i + 2, i + 4), 16) < PALETTE.length / 4);
  }
  assert.equal(pixels, 144 * 58);
  assert.ok(RLE.length < 3000);
});
test('Placement uses the correct screen background and one deferred draw', () => {
  const { createVisitorPlacement } = load();
  for (const dark of [false, true]) {
    const port = createVisitorPlacement({ dark });
    port.behavior.onShow(port);
    assert.equal(port.invalidated, true);
    port.behavior.onDraw(port);
    assert.equal(port.drawn.length, 1);
    const pixels = new Uint8Array(port.drawn[0].bitmap.buffer);
    assert.equal(pixels.length, 144 * 58 * 2);
    assert.deepEqual([...pixels.slice(0, 2)], dark ? [0x64, 0x00] : [0xff, 0xff]);
    assert.ok(pixels.some(value => value !== pixels[0]), 'head and NFC card are present');
    port.behavior.onDispose(port);
    assert.equal(port.cleared, true);
    port.behavior.onDraw(port);
    assert.equal(port.drawn.length, 1, 'disposed port never draws released memory');
  }
});

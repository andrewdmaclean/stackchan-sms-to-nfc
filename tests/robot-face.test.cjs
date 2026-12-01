const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
function load() {
  const dataSource = fs.readFileSync(path.join(root, 'robot/visitor-face-data.js'), 'utf8').replace(/export const /g, 'const ');
  const data = vm.runInNewContext(dataSource + '; ({ WIDTH, HEIGHT, PATCH, PALETTE, BASE, EYES })');
  const source = fs.readFileSync(path.join(root, 'robot/visitor-face.js'), 'utf8')
    .replace(/^import .*\n/gm, '').replace('export function faceFrameAt', 'function faceFrameAt')
    .replace('export default function createVisitorFace', 'function createVisitorFace');
  class Bitmap { constructor(width, height, format, buffer) { Object.assign(this, { width, height, format, buffer }); } }
  Bitmap.RGB565LE = 7;
  Bitmap.RGB565BE = 8;
  class Port {
    constructor(_, options) { Object.assign(this, options); this.behavior = new options.Behavior(); this.behavior.onCreate(this); }
    start() { this.started = true; }
    stop() { this.started = false; }
    invalidate() { this.invalidated = true; }
    fillColor() {}
    drawBitmap(bitmap, x, y) { this.drawn = [...(this.drawn || []), { bitmap, x, y }]; }
    clearBitmap() { this.cleared = true; }
  }
  const Modules = { importNow(name) {
    if (name === 'mc/config') return { format: 'RGB565LE' };
    if (name === 'runtime-bitmap-port') return Port;
    if (name === 'commodetto/Bitmap') return Bitmap;
    throw new Error('Unexpected host module ' + name);
  } };
  const helperSource = fs.readFileSync(path.join(root, 'robot/bitmap-format.js'), 'utf8')
    .replace(/^import .*\n/gm, '').replace(/^export /gm, '');
  const helpers = vm.runInNewContext(helperSource + '; ({bitmapTarget, prepareRGB565LE, copyRGB565})', { Modules, Uint8Array, Error });
  const context = { ...data, ...helpers, Modules, Behavior: class {}, Uint8Array, parseInt, Math, RangeError, Error };
  const api = vm.runInNewContext(source + '; ({createVisitorFace, faceFrameAt})', context);
  return { ...api, data };
}
test('Visitor avatar encodes a full bitmap with a small changing eye strip', () => {
  const { data } = load();
  const countPixels = hex => { let n = 0; for(let i=0;i<hex.length;i+=4)n+=parseInt(hex.slice(i,i+2),16); return n; };
  assert.equal(data.PALETTE.length % 4, 0);
  const colorCount = data.PALETTE.length / 4;
  assert.ok(colorCount > 1 && colorCount <= 256);
  assert.equal(countPixels(data.BASE), data.WIDTH * data.HEIGHT);
  assert.ok(data.BASE.length < data.WIDTH * data.HEIGHT * 2);
  assert.equal(data.EYES.length, 5);
  for (const patch of data.EYES) assert.equal(countPixels(patch), data.PATCH.width * data.PATCH.height);
  assert.ok(data.PATCH.width * data.PATCH.height < data.WIDTH * data.HEIGHT / 8);
  assert.equal(new Set(data.EYES).size, 5);
  for (const rle of [data.BASE,...data.EYES]) for(let i=0;i<rle.length;i+=4) assert.ok(parseInt(rle.slice(i+2,i+4),16)<colorCount);
});
test('Visitor avatar loops a blink and both gaze directions without servo or audio calls', () => {
  const { faceFrameAt } = load();
  assert.equal(faceFrameAt(0).eyes, 0);
  assert.equal(faceFrameAt(2860).eyes, 1);
  assert.equal(faceFrameAt(2950).eyes, 2);
  assert.equal(faceFrameAt(3050).eyes, 1);
  assert.equal(faceFrameAt(3200).eyes, 0);
  assert.equal(faceFrameAt(4400).eyes, 3);
  assert.equal(faceFrameAt(5600).eyes, 4);
  assert.equal(faceFrameAt(7050).eyes, 0);
  assert.equal(faceFrameAt(1300, 'success').eyes, 2);
});
test('Visitor avatar draws one deferred bitmap and releases its animation on hide and disposal', () => {
  const { createVisitorFace } = load();
  const port = createVisitorFace();
  port.behavior.onDisplaying(port);
  assert.equal(port.started, true);
  port.behavior.onDraw(port);
  assert.equal(port.drawn.length, 1);
  const open = new Uint8Array(port.drawn[0].bitmap.buffer).slice();
  assert.equal(port.drawn[0].bitmap.buffer.byteLength, 20000);
  port.time = 2950;
  port.behavior.onTimeChanged(port);
  assert.equal(port.behavior.frame.eyes, 2);
  port.behavior.onDraw(port);
  assert.equal(port.drawn.length, 2, 'one additional deferred bitmap per draw');
  const closed = new Uint8Array(port.drawn[1].bitmap.buffer);
  assert.ok(open.some((value, i) => value !== closed[i]), 'blinking changes composed pixels');
  assert.equal(port.drawn[1].bitmap.width, 100, 'deferred renderer retains the full portrait, not the eye strip');
  port.behavior.onUndisplaying(port);
  assert.equal(port.started, false);
  port.behavior.onDisplaying(port);
  assert.equal(port.started, true);
  port.behavior.onDispose(port);
  assert.equal(port.started, false);
  assert.equal(port.cleared, true);
  const count = port.drawn.length;
  port.behavior.onDraw(port);
  assert.equal(port.drawn.length, count);
  port.behavior.onDisplaying(port);
  assert.equal(port.started, false);
});

test('Visitor avatar uses the screen color outside the head and preserves the dark visor', () => {
  const { createVisitorFace } = load();
  const port = createVisitorFace({ state: 'success' });
  port.behavior.onDraw(port);
  const pixels = new Uint8Array(port.drawn[0].bitmap.buffer);
  assert.deepEqual([...pixels.slice(0,2)], [0x07,0xe9], 'outside uses success screen red');
  const visor = (45 * 100 + 35) * 2;
  assert.notDeepEqual([...pixels.slice(visor,visor+2)], [0x07,0xe9], 'enclosed dark visor remains artwork');
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const vm = require('node:vm');

// Piu and the native Bitmap renderer are host boundaries; the screen itself is imported unchanged.
async function fixture(t, { missingRenderer = false, missingBitmap = false } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-screen-'));
  const key = path.basename(directory).replaceAll('-', '_');
  const globalNames = ['Container', 'Label', 'Skin', 'Style', 'Behavior'];
  const previous = Object.fromEntries(globalNames.map(name => [name, globalThis[name]]));
  const imports = [], bitmaps = [], draws = [];
  class View {
    constructor(data, spec) {
      Object.assign(this, spec || data);
      this.invalidations = 0;
      if (this.Behavior) {
        this.behavior = new this.Behavior();
        this.behavior.onCreate?.(this, data);
      }
    }
    invalidate() { this.invalidations++; }
  }
  class Label extends View {}
  class RuntimeBitmapPort extends View {
    drawBitmap(bitmap, x, y, sx = 0, sy = 0, sw = bitmap.width, sh = bitmap.height) {
      this._runtimeBitmap = bitmap;
      draws.push({ bitmap, x, y, sx, sy, sw, sh });
    }
    clearBitmap() { this._runtimeBitmap = undefined; }
    fillColor() {}
  }
  class Bitmap {
    static RGB565LE = 7;
    static RGB565BE = 8;
    constructor(width, height, format, buffer, offset) {
      Object.assign(this, { width, height, format, buffer, offset });
      bitmaps.push(this);
    }
  }
  for (const name of globalNames) globalThis[name] = name === 'Behavior' ? class {} : name === 'Label' ? Label : View;
  globalThis[key] = { importNow(name) {
    imports.push(name);
    if (name === 'mc/config') return { format: 'RGB565LE' };
    if (name === 'runtime-bitmap-port') {
      if (missingRenderer) throw new Error('native renderer unavailable');
      return RuntimeBitmapPort;
    }
    if (name === 'commodetto/Bitmap') {
      if (missingBitmap) throw new Error('native bitmap unavailable');
      return Bitmap;
    }
    throw new Error('Unexpected host module ' + name);
  } };
  const pkg = (name, files, exports) => {
    const root = path.join(directory, 'node_modules', name);
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ type: 'module', exports }));
    for (const [file, source] of Object.entries(files)) fs.writeFileSync(path.join(root, file), source);
  };
  pkg('modules', { 'index.js': `export default globalThis.${key};` }, './index.js');
  pkg('piu', { 'MC.js': '' }, { './MC': './MC.js' });
  t.after(() => {
    Object.assign(globalThis, previous);
    delete globalThis[key];
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const source = path.resolve(__dirname, '../robot/scan-screen.js');
  assert.ok(fs.existsSync(source), 'the dedicated scan screen module exists');
  for (const name of ['scan-screen', 'bitmap-format']) {
    const code = fs.readFileSync(path.resolve(__dirname, '../robot/' + name + '.js'), 'utf8')
      .replace(/from '(\.\/[^']+)'/g, "from '$1.mjs'");
    fs.writeFileSync(path.join(directory, name + '.mjs'), code);
  }
  const createScanScreen = (await import(pathToFileURL(path.join(directory, 'scan-screen.mjs')))).default;
  const descendants = view => [view, ...(view.contents || []).flatMap(descendants)];
  return {
    createScanScreen, imports, bitmaps, draws,
    port(screen) { return descendants(screen.view).find(view => view instanceof RuntimeBitmapPort); },
    label(screen, text) { return descendants(screen.view).find(view => view.string === text); },
    descendants,
    // Characterize the pinned Piu bind boundary: every Label resolves its cascaded font when attached,
    // and the host ui manifest provides Open Sans 16,20,24; there is no inherited application font.
    bind(screen) {
      const availableFonts = new Set(['16px Open Sans', '20px Open Sans', '24px Open Sans']);
      const attach = (view, inheritedFont) => {
        const font = view.style?.font || inheritedFont;
        if (view instanceof Label) {
          if (!availableFonts.has(font)) throw new Error('font not found: ' + font);
          view.boundFont = font;
        }
        for (const child of view.contents || []) attach(child, font);
      };
      attach(screen.view);
    },
    draw(screen) { const port = this.port(screen); port.behavior.onDraw(port); return draws.at(-1); },
  };
}

function frame(value = 0) {
  const buffer = new ArrayBuffer(38400);
  const pixels = new Uint8Array(buffer);
  pixels.fill(value);
  return { width: 160, height: 120, imageType: 'rgb565le', buffer,
    close() { pixels.fill(0); } };
}

test('copies camera bytes before the caller closes the frame and reuses one display bitmap and buffer', async t => {
  const f = await fixture(t);
  const screen = f.createScanScreen({ font: '24px Open Sans' });
  const camera = frame(0x35);
  const pixels = new Uint8Array(camera.buffer);
  pixels.set([0x00, 0xf8, 0xe0, 0x07, 0x1f, 0x00]); // red, green, blue in RGB565 little endian
  screen.update(camera);
  camera.close();
  const first = f.draw(screen);
  assert.equal(first.bitmap.width, 160);
  assert.equal(first.bitmap.height, 120);
  assert.equal(first.bitmap.format, 7);
  assert.equal(first.bitmap.offset, 0);
  assert.notEqual(first.bitmap.buffer, camera.buffer, 'display must own the bytes after frame.close()');
  assert.deepEqual([...new Uint8Array(first.bitmap.buffer).slice(0, 8)], [0, 248, 224, 7, 31, 0, 53, 53]);
  assert.equal(new Uint8Array(first.bitmap.buffer)[38399], 0x35);
  screen.update(frame(0xa6));
  const second = f.draw(screen);
  assert.equal(second.bitmap, first.bitmap, 'updates reuse the native Bitmap');
  assert.equal(f.bitmaps.length, 1);
  assert.equal(new Uint8Array(first.bitmap.buffer)[38399], 0xa6);
  assert.deepEqual([second.x, second.y, second.sx, second.sy, second.sw, second.sh], [0, 0, 0, 0, 160, 120]);
});

test('shows the scan instructions and a separate Back action below the camera image', async t => {
  const f = await fixture(t);
  let backs = 0;
  const screen = f.createScanScreen({ font: '24px Open Sans', onBack() { backs++; } });
  assert.ok(f.label(screen, 'Show the QR from your text'));
  const port = f.port(screen);
  const back = f.label(screen, 'Back to start');
  assert.ok(back?.active, 'Back is an active action');
  assert.ok(back.height >= 40, 'Back offers a large touchscreen target');
  assert.ok(back.top >= port.top + port.height, 'Back is below the live image');
  assert.equal(back.behavior.onTouchEnded(back), true);
  assert.equal(backs, 1);
  screen.setHint('Hold it still');
  assert.ok(f.label(screen, 'Hold it still'), 'the hint updates without a balloon over the preview');
});

test('ignores missing, malformed, incorrectly sized and non-RGB565 frames without erasing the last image', async t => {
  const f = await fixture(t);
  const screen = f.createScanScreen({});
  screen.update(frame(0x7b));
  const port = f.port(screen);
  const invalidations = port.invalidations;
  const detached = new ArrayBuffer(38400);
  Object.defineProperty(detached, 'byteLength', { value: 38400 });
  structuredClone(detached, { transfer: [detached] });
  for (const invalid of [undefined, null, {}, { ...frame(), width: 320 }, { ...frame(), height: 240 },
    { ...frame(), imageType: 'jpeg' },
    { ...frame(), buffer: new ArrayBuffer(38399) }, { ...frame(), buffer: new ArrayBuffer(38401) },
    { ...frame(), buffer: new Uint8Array(38400) }, { ...frame(), buffer: { byteLength: 38400 } },
    { ...frame(), buffer: { byteLength: 38400, length: 38400 } }, { ...frame(), buffer: detached },
    { ...frame(), buffer: { get byteLength() { throw new Error('disposed camera buffer'); } } }]) {
    assert.doesNotThrow(() => screen.update(invalid));
  }
  assert.equal(port.invalidations, invalidations, 'invalid frames do not schedule redraws');
  assert.equal(new Uint8Array(f.draw(screen).bitmap.buffer)[0], 0x7b);
});

test('close prevents late frames, hints, drawing and Back callbacks and can be called twice', async t => {
  const f = await fixture(t);
  let backs = 0;
  const screen = f.createScanScreen({ onBack() { backs++; } });
  screen.setHint('Hold it still');
  screen.update(frame(0x44));
  f.draw(screen);
  const port = f.port(screen);
  const buffer = f.bitmaps[0].buffer;
  const back = f.label(screen, 'Back to start');
  const invalidations = port.invalidations;
  const draws = f.draws.length;
  screen.close();
  assert.doesNotThrow(() => screen.close());
  screen.update(frame(0x99));
  screen.setHint('Too late');
  port.behavior.onDraw(port);
  back.behavior.onTouchEnded(back);
  assert.equal(port.invalidations, invalidations);
  assert.equal(new Uint8Array(buffer)[0], 0x44);
  assert.equal(f.draws.length, draws);
  assert.equal(port._runtimeBitmap, undefined, 'releases the native port reference');
  assert.ok(f.label(screen, 'Hold it still'));
  assert.equal(backs, 0);
});

test('defers loading native renderer APIs until construction so unavailable firmware can fall back', async t => {
  const f = await fixture(t, { missingRenderer: true });
  assert.deepEqual(f.imports, [], 'importing the screen must not load native rendering');
  assert.throws(() => f.createScanScreen({}), /native renderer unavailable/);
});

test('throws catchably when the native Bitmap API is unavailable', async t => {
  const f = await fixture(t, { missingBitmap: true });
  assert.deepEqual(f.imports, []);
  assert.throws(() => f.createScanScreen({}), /native bitmap unavailable/);
});


// The camera's DisposableHostBuffer has its own byteLength and close(), without ArrayBuffer's prototype.
// Node cannot construct an XS host object; preserve readable native slots on a foreign ArrayBuffer while
// giving it that public shape. Pinned XS 10.0.2 accepts both XS_ARRAY_BUFFER_KIND and XS_HOST_KIND in
// fx_TypedArray, retaining the input as the view's buffer rather than allocating source pixel storage.
test('copies a disposable native-like buffer without requiring ArrayBuffer prototype identity', async t => {
  const f = await fixture(t);
  const screen = f.createScanScreen({});
  const buffer = vm.runInNewContext(`(() => {
    const buffer = new ArrayBuffer(38400);
    new Uint8Array(buffer).fill(0x6d);
    const DisposableHostBuffer = class { close() { new Uint8Array(this).fill(0); } };
    Object.defineProperty(buffer, 'byteLength', { value: 38400 });
    Object.setPrototypeOf(buffer, DisposableHostBuffer.prototype);
    return buffer;
  })()`);
  assert.equal(buffer instanceof ArrayBuffer, false, 'matches the camera buffer public identity');
  screen.update({ width: 160, height: 120, imageType: 'rgb565le', buffer });
  buffer.close();
  const drawn = f.draw(screen);
  assert.ok(drawn, 'a compatible camera native buffer produces a live image');
  assert.equal(new Uint8Array(drawn.bitmap.buffer)[0], 0x6d);
  assert.equal(new Uint8Array(drawn.bitmap.buffer)[38399], 0x6d);
  assert.equal(f.bitmaps.length, 1);
});


test('binds every scan label with an available explicit font even without an inherited application font', async t => {
  const f = await fixture(t);
  for (const options of [{ font: '24px Open Sans' }, {}]) {
    const screen = f.createScanScreen(options);
    assert.doesNotThrow(() => f.bind(screen), 'native Piu binding must resolve all label fonts');
    for (const label of f.descendants(screen.view).filter(view => typeof view.string === 'string')) {
      assert.ok(label.boundFont, 'each attached label has a resolved font');
    }
  }
});


test('CoreS3 big-endian frames are converted before display and More time stays separate from Back', async t => {
  const f = await fixture(t);
  let more = 0;
  const screen = f.createScanScreen({ onMoreTime() { more++; } });
  const camera = frame(); camera.imageType = 'rgb565be';
  new Uint8Array(camera.buffer).set([0xf8, 0, 0x07, 0xe0, 0, 0x1f]);
  assert.equal(screen.update(camera), true);
  camera.close();
  assert.deepEqual([...new Uint8Array(f.draw(screen).bitmap.buffer).slice(0, 6)], [0, 0xf8, 0xe0, 7, 0x1f, 0]);
  screen.setWarning(true);
  assert.equal(f.label(screen, 'More time').visible, true);
  assert.equal(f.label(screen, 'Back to start').width, 148);
  f.label(screen, 'More time').behavior.onTouchEnded(); assert.equal(more, 1);
  screen.setWarning(false);
  assert.equal(f.label(screen, 'More time').active, false);
  assert.equal(f.label(screen, 'Back to start').width, 304);
});

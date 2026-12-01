const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const QRCode = require('qrcode');

// PocoBitmapDraw silently rejects unconverted RGB565 bitmaps whose byte order differs from
// kCommodettoBitmapFormat. Model that native gate rather than accepting every draw as the old mocks did.
async function fixture(t, targetName) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'twill-pixel-format-'));
  const key = path.basename(directory).replaceAll('-', '_');
  const names = ['Container', 'Label', 'Port', 'Skin', 'Style', 'Behavior', 'trace'];
  const previous = Object.fromEntries(names.map(name => [name, globalThis[name]]));
  const accepted = [], rejected = [];
  class View {
    constructor(data, options) {
      Object.assign(this, options || data);
      if (this.Behavior) { this.behavior = new this.Behavior(); this.behavior.onCreate?.(this, data); }
    }
    invalidate() {}
    start() {}
    stop() {}
  }
  class Bitmap {
    static RGB565LE = 7;
    static RGB565BE = 8;
    constructor(width, height, format, buffer, offset = 0) { Object.assign(this, { width, height, format, buffer, offset }); }
  }
  class RuntimeBitmapPort extends View {
    fillColor() {}
    clearBitmap() { this._runtimeBitmap = undefined; }
    drawBitmap(bitmap, x, y) {
      this._runtimeBitmap = bitmap;
      const draw = { bitmap, x, y, bytes: new Uint8Array(bitmap.buffer).slice() };
      (bitmap.format === Bitmap[targetName] ? accepted : rejected).push(draw);
    }
  }
  for (const name of names) globalThis[name] = name === 'Behavior' ? class {} : name === 'trace' ? () => {} : View;
  const matrix = QRCode.create('https://go.test/stackchan?qr=1', { errorCorrectionLevel: 'M' }).modules;
  globalThis[key] = {
    codes: { sms: { size: matrix.size, rows: Array.from({ length: matrix.size }, (_, y) =>
      Array.from({ length: matrix.size }, (_, x) => matrix.get(y, x) ? '1' : '0').join('')) } },
    modules: { importNow(name) {
      if (name === 'commodetto/Bitmap') return Bitmap;
      if (name === 'runtime-bitmap-port') return RuntimeBitmapPort;
      if (name === 'mc/config') return { format: targetName };
      throw new Error('Unexpected host module: ' + name);
    } },
  };
  const pkg = (name, source, exports = './index.js') => {
    const root = path.join(directory, 'node_modules', name);
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ type: 'module', exports }));
    fs.writeFileSync(path.join(root, name === 'piu' ? 'MC.js' : 'index.js'), source);
  };
  pkg('modules', `export default globalThis.${key}.modules;`);
  pkg('text-me-qr', `export default globalThis.${key}.codes;`);
  pkg('piu', '', { './MC': './MC.js' });
  pkg('mc', `export default {format:${JSON.stringify(targetName)}};`, { './config': './index.js' });
  const robot = path.join(__dirname, '../robot');
  // The helper is an actual source dependency, not reimplemented inside the fixture.
  for (const name of ['text-me-screen', 'welcome-face-screen', 'scan-screen', 'visitor-face', 'visitor-face-data', 'visitor-placement', 'bitmap-format']) {
    const file = path.join(robot, name + '.js');
    if (!fs.existsSync(file)) continue;
    const source = fs.readFileSync(file, 'utf8').replace(/from '(\.\/[^']+)'/g, "from '$1.mjs'");
    fs.writeFileSync(path.join(directory, name + '.mjs'), source);
  }
  t.after(() => { Object.assign(globalThis, previous); delete globalThis[key]; fs.rmSync(directory, { recursive: true, force: true }); });
  const load = async name => (await import(pathToFileURL(path.join(directory, name + '.mjs')))).default;
  const descendants = view => [view, ...(view.contents || []).flatMap(descendants)];
  return {
    Bitmap, accepted, rejected, target: Bitmap[targetName], targetName,
    home: await load('text-me-screen'), welcomeFace: await load('welcome-face-screen'), scan: await load('scan-screen'),
    face: await load('visitor-face'), placement: await load('visitor-placement'),
    draw(view) {
      const port = descendants(view).find(item => item instanceof RuntimeBitmapPort);
      assert.ok(port, 'native bitmap port is attached to the view');
      port.behavior.onDraw(port);
      return port;
    },
  };
}
const bytesFor = (name, colors) => colors.flatMap(value => name === 'RGB565BE' ? [value >> 8, value & 255] : [value & 255, value >> 8]);

test('Booth Control identity colors render a contrasting rounded name pill on both welcome views', async t => {
  const f = await fixture(t, 'RGB565BE');
  const name = 'By the sign';
  const colors = {
    blue: ['#79B8FF', '#174778'], red: ['#FF8995', '#662838'], green: ['#59DFA9', '#115444'],
    yellow: ['#FFDF54', '#574312'], none: ['#ffffff', '#29364C'],
  };
  for (const [color, [tint, fill]] of Object.entries(colors)) {
    const [qrHeader] = f.home({ name, color }).contents;
    const [faceHeader] = f.welcomeFace({ name, color }).view.contents;
    for (const header of [qrHeader, faceHeader]) {
      const nameLabel = header.contents.find(item => item.string === name);
      const pill = header.contents.find(item => item.behavior?.onDraw);
      assert.equal(nameLabel.style.color, tint, color);
      assert.ok(pill, `${color} name has a background`);
      assert.equal(pill.top, nameLabel.top);
      const rows = [];
      pill.behavior.onDraw({ fillColor: (...args) => rows.push(args) });
      assert.equal(rows.length, pill.height);
      assert.ok(rows.every(row => row[0] === fill));
      assert.ok(rows.find(row => row[2] === 0)[1] > 0, 'corners curve inward');
      assert.equal(rows.find(row => row[2] === pill.height / 2)[3], pill.width);
    }
    assert.equal(qrHeader.contents.find(item => item.string === 'Make your NFC card').style.color, '#ffffff');
  }
});

for (const qrEnabled of [true, false]) test(`tracked welcome QR preserves its four-cell margin with reply scanning ${qrEnabled ? 'on' : 'off'}`, async t => {
  const f = await fixture(t, 'RGB565BE');
  const matrix = QRCode.create('https://go.test/stackchan?qr=1&r=Ab3_-zQ9xK', { errorCorrectionLevel: 'M' }).modules;
  assert.equal(matrix.size, 33);
  const qr = { size: matrix.size, rows: Array.from({ length: matrix.size }, (_, y) =>
    Array.from({ length: matrix.size }, (_, x) => matrix.get(y, x) ? '1' : '0').join('')) };
  const view = f.home({ qr, qrEnabled, name: 'W'.repeat(24) });
  const port = f.draw(view);
  const [{ bitmap, bytes }] = f.accepted;
  const scale = qrEnabled ? 3 : 4;
  const side = (matrix.size + 8) * scale;
  assert.equal(bitmap.width, side);
  assert.equal(bitmap.height, side);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const yy = Math.floor(y / scale) - 4, xx = Math.floor(x / scale) - 4;
    const ink = yy >= 0 && yy < 33 && xx >= 0 && xx < 33 && matrix.get(yy, xx);
    const offset = (y * side + x) * 2;
    assert.equal((bytes[offset] << 8) | bytes[offset + 1], ink ? 0x0064 : 0xffff, `pixel ${x},${y}`);
  }
  const header = view.contents[0];
  const action = view.contents.find(item => item.active);
  assert.equal(header.contents.find(item => item.string === 'Make your NFC card').style.font, '24px Open Sans');
  assert.equal(header.contents.filter(item => /^W+$/.test(item.string || '')).map(item => item.string).join(''), 'W'.repeat(24));
  assert.ok(port.top >= header.height);
  if (qrEnabled) {
    assert.ok(port.top + port.height < 240 - action.bottom - action.height);
  } else {
    assert.equal(action, undefined);
    assert.ok(port.top + port.height > 224 && port.top + port.height < 240);
    for (const instruction of view.contents.filter(item => item.string)) {
      assert.ok(instruction.left > port.left + port.width, `${instruction.string} clears the QR quiet zone`);
      assert.ok(instruction.top >= header.height && instruction.top + instruction.height < 240);
    }
  }
});

test('staff-only welcome features the text number and gives visitors two steps', async t => {
  const f = await fixture(t, 'RGB565BE');
  const view = f.home({ number: 'Or text (844) 986-4035', phoneEnabled: false, qrEnabled: false });
  const instructions = view.contents.filter(item => item.string);
  assert.deepEqual(instructions.map(item => item.string), ['1. Text your website to', '(844) 986-4035', '2. Show staff the reply.']);
  const [, phone, nextStep] = instructions;
  assert.ok(parseInt(phone.style.font, 10) > parseInt(nextStep.style.font, 10));
  assert.ok(nextStep.top >= 168 && nextStep.top + nextStep.height < 240);
  assert.equal(view.contents.some(item => item.active), false);
});

for (const targetName of ['RGB565BE', 'RGB565LE']) {
  test(`${targetName} welcome QR is accepted by the native display and retains ink/white pixels`, async t => {
    const f = await fixture(t, targetName);
    f.draw(f.home({ number: 'Or text (844) 986-4035' }));
    assert.equal(f.rejected.length, 0, 'Poco must not silently drop the QR bitmap');
    assert.equal(f.accepted.length, 1);
    const { bitmap, bytes } = f.accepted[0];
    assert.equal(bitmap.format, f.target);
    const pixels = new Set();
    for (let i = 0; i < bytes.length; i += 2) pixels.add(targetName === 'RGB565BE' ? bytes[i] << 8 | bytes[i + 1] : bytes[i] | bytes[i + 1] << 8);
    assert.deepEqual([...pixels].sort((a,b) => a-b), [0x0064, 0xffff]);
  });

  for (const sourceName of ['RGB565BE', 'RGB565LE']) {
    test(`${sourceName} camera frame reaches ${targetName} display with red/green/blue colors intact`, async t => {
      const f = await fixture(t, targetName);
      const screen = f.scan();
      const buffer = new ArrayBuffer(160 * 120 * 2);
      const source = new Uint8Array(buffer);
      source.set(bytesFor(sourceName, [0xf800, 0x07e0, 0x001f]));
      assert.equal(screen.update({ width: 160, height: 120, imageType: sourceName.toLowerCase(), buffer }), true);
      source.fill(0); // Models frame.close(): display bytes must be independently owned.
      f.draw(screen.view);
      assert.equal(f.rejected.length, 0, 'Poco must not silently drop the camera bitmap');
      assert.equal(f.accepted.length, 1);
      assert.deepEqual([...f.accepted[0].bytes.slice(0, 6)], bytesFor(targetName, [0xf800, 0x07e0, 0x001f]));
      screen.close();
      f.draw(screen.view);
      assert.equal(f.accepted.length, 1, 'disposed preview cannot redraw a stale bitmap');
    });
  }

  test(`${targetName} Visitor avatar remains visible while its eyes blink`, async t => {
    const f = await fixture(t, targetName);
    const face = f.face({ state: 'success' });
    f.draw(face);
    face.time = 1300;
    face.behavior.onTimeChanged(face);
    f.draw(face);
    assert.equal(f.rejected.length, 0, 'Poco must not silently drop the animated face');
    assert.equal(f.accepted.length, 2);
    assert.deepEqual([...f.accepted[0].bytes.slice(0, 2)], bytesFor(targetName, [0xe907]));
    assert.ok(f.accepted[0].bytes.some((value, i) => value !== f.accepted[1].bytes[i]), 'blink changes pixels in target byte order');
  });

  test(`${targetName} CoreS3 placement artwork is accepted on both white and navy screens`, async t => {
    const f = await fixture(t, targetName);
    f.draw(f.placement({ dark: false }));
    f.draw(f.placement({ dark: true }));
    assert.equal(f.rejected.length, 0, 'Poco must not silently drop the card placement illustration');
    assert.equal(f.accepted.length, 2);
    assert.deepEqual([...f.accepted[0].bytes.slice(0, 2)], bytesFor(targetName, [0xffff]));
    assert.deepEqual([...f.accepted[1].bytes.slice(0, 2)], bytesFor(targetName, [0x0064]));
  });
}

test('malformed camera frame cannot reach a correctly configured native display', async t => {
  const f = await fixture(t, 'RGB565BE');
  const screen = f.scan();
  assert.equal(screen.update({ width: 160, height: 120, imageType: 'rgb565be', buffer: new ArrayBuffer(12) }), undefined);
  f.draw(screen.view);
  assert.equal(f.accepted.length, 0);
  assert.equal(f.rejected.length, 0);
});

test('unsupported native display format fails catchably instead of presenting silently empty bitmap areas', async t => {
  const f = await fixture(t, 'RGB332');
  for (const create of [f.home, f.scan, f.face, f.placement]) {
    assert.throws(() => create({}), /format|RGB565|support/i);
  }
});


test('packed per-robot routing QR renders exactly like the source matrix in native RGB565BE', async t => {
  const f = await fixture(t, 'RGB565BE');
  const matrix = QRCode.create('https://go.test/stackchan?r=Ab3_-zQ9xK', {errorCorrectionLevel:'M'}).modules;
  const rows = Array.from({length:matrix.size}, (_, y) => Array.from({length:matrix.size},(_,x)=>matrix.get(y,x)?'1':'0').join(''));
  f.draw(f.home({ qr: {size:matrix.size,rows} }));
  const expected = f.accepted.at(-1).bytes;
  const packed = rows.map(row => {let hex='';for(let x=0;x<row.length;x+=4)hex+=parseInt(row.slice(x,x+4).padEnd(4,'0'),2).toString(16);return hex});
  f.draw(f.home({ qr: {size:matrix.size,rows:packed} }));
  assert.deepEqual(f.accepted.at(-1).bytes, expected);
  assert.throws(()=>f.home({qr:{size:matrix.size,rows:packed.map(()=>'?')}}), /pixels/);
});

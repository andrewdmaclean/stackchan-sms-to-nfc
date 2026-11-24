const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const QRCode = require('qrcode');

const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };

// Exercise the real MOD and controller against the host UI/camera boundaries.
async function fixture(t, { blockDoubleTake = false, random } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twill-screen-'));
  const key = path.basename(dir).replaceAll('-', '_');
  const names = ['Content', 'Container', 'Label', 'Port', 'Skin', 'Style', 'Behavior', 'trace', 'device'];
  const previous = Object.fromEntries(names.map(name => [name, globalThis[name]]));
  const bufferHelpers = { fromString: ArrayBuffer.fromString, fromArrayBuffer: String.fromArrayBuffer };
  class View {
    constructor(data, spec) {
      Object.assign(this, spec || data);
      if (this.Behavior) { this.behavior = new this.Behavior(); this.behavior.onCreate?.(this, data); }
    }
  }
  for (const name of ['Content', 'Container', 'Label', 'Port', 'Skin', 'Style']) globalThis[name] = View;
  globalThis.Behavior = class {};
  globalThis.trace = () => {};
  ArrayBuffer.fromString = text => new TextEncoder().encode(text).buffer;
  String.fromArrayBuffer = buffer => new TextDecoder().decode(buffer);
  const timers = new Map(), effects = new Set(), messages = [], balloonsOverQR = [], moves = [], buttons = new Map();
  let clock = 0, id = 0, main, observation = 'searching', noFrame = false, menuOpens = 0, starts = 0, frameCloses = 0, releaseDoubleTake;
  const previousRandom = Math.random;
  if (random !== undefined) Math.random = typeof random === 'function' ? random : () => random;
  const preferences = { id: 'test01' };
  const codes = Object.fromEntries([['sms', 'SMSTO:+15555550100:'], ['whatsapp', 'https://wa.me/15555550100']].map(([channel, url]) => {
    const m = QRCode.create(url).modules;
    return [channel, { size: m.size, rows: Array.from({ length: m.size }, (_, y) =>
      Array.from({ length: m.size }, (_, x) => m.get(y, x) ? '1' : '0').join('')) }];
  }));
  const ui = {
    addEffect(effect) { effects.add(effect); }, removeEffect(effect) { effects.delete(effect); },
    setMain(view) { main = view; }, showFace() { main = undefined; }, hideBalloon() {},
    showBalloon(message) { messages.push(message); if (main) balloonsOverQR.push(message); }, setHandAnimation() {},
    openDrawer() { menuOpens++; }, closeDrawer() {},
    drawer: { addDrawerButton(button) { buttons.set(button.key, button); }, removeDrawerButton(key) { buttons.delete(key); } },
  };
  const robot = {
    ui, camera: { available: true, async start() { starts++; }, async stop() {}, async capture() {
      if (noFrame) return;
      const buffer = new ArrayBuffer(160 * 120 * 2);
      new Uint8Array(buffer).fill(255);
      return { width: 160, height: 120, imageType: 'rgb565le', buffer,
        close() { frameCloses++; new Uint8Array(buffer).fill(0); } };
    } }, face: { setEmotion() {}, setColor() {} },
    motion: { lookAway() {}, async setTorque(on) { moves.push(['torque', on]); },
      async setPose(pose) {
        moves.push(['pose', pose.rotation]);
        if (blockDoubleTake && pose.rotation.y === 0.45) await new Promise(resolve => { releaseDoubleTake = resolve; });
      } },
  };
  globalThis.device = { sensor: { RFID: {} }, i2c: { internal: {} }, io: {}, network: { https: { client: { socket: {}, io: class {
    request(request) {
      const body = ArrayBuffer.fromString(JSON.stringify({ url: 'https://example.com', lease_id: 'lease', lease_until: Date.now() + 120000 }));
      const connection = { write() {}, read() { return body; } };
      queueMicrotask(() => {
        request.onHeaders.call(connection, 200); request.onWritable.call(connection, 4096);
        request.onReadable.call(connection, body.byteLength); request.onDone.call(connection);
      });
    }
    close() {}
  } } } } };
  const mocks = globalThis[key] = {
    config: { enableNFCWrite: true, station: 'twill', smsNumber: '+15555550100', whatsappNumber: '+15555550100', host: 'x.twil.io', token: 'test' },
    preference: { get: (_, name) => preferences[name], set(_, name, value) { preferences[name] = value; }, delete(_, name) { delete preferences[name]; } },
    timer: { set(callback, delay = 0) { timers.set(++id, { callback, due: clock + delay }); return id; }, clear(timer) { timers.delete(timer); } },
    codes,
    modules: { importNow(name) {
      if (name === 'text-me-screen') return mocks.text;
      if (name === 'qr-decoder') return class {
        decode() { this.observation = observation; return observation === 'read' ? 'SC1:abcdefghij' : undefined; }
        close() {}
      };
      if (name === 'vendor/st25r3916') return class { configure() {} close() {} inspect() {} };
      throw new Error('Unexpected module ' + name);
    } },
  };
  const pkg = (name, files, exports) => {
    const directory = path.join(dir, 'node_modules', name);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ type: 'module', exports }));
    for (const [file, code] of Object.entries(files)) fs.writeFileSync(path.join(directory, file), code);
  };
  for (const [name, property] of [['timer', 'timer'], ['modules', 'modules'], ['event-config', 'config'], ['preference', 'preference'], ['text-me-qr', 'codes']])
    pkg(name, { 'index.js': `export default globalThis.${key}.${property};` }, './index.js');
  pkg('piu', { 'MC.js': '' }, { './MC': './MC.js' });
  const source = path.resolve(__dirname, '../robot');
  pkg('vendor', { 'amazon-root-ca1.js': fs.readFileSync(path.join(source, 'vendor/amazon-root-ca1.js'), 'utf8') }, { './amazon-root-ca1': './amazon-root-ca1.js' });
  for (const name of ['mod', 'controller', 'http', 'look-around', 'personality', 'text-me-screen']) {
    const code = fs.readFileSync(path.join(source, name + '.js'), 'utf8').replace(/from '(\.\/[^']+)'/g, "from '$1.mjs'");
    fs.writeFileSync(path.join(dir, name + '.mjs'), code);
  }
  mocks.text = (await import(pathToFileURL(path.join(dir, 'text-me-screen.mjs')))).default;
  const mod = await import(pathToFileURL(path.join(dir, 'mod.mjs')));
  t.after(async () => {
    await buttons.get('event-stop')?.callback();
    releaseDoubleTake?.(); await settle();
    Object.assign(globalThis, previous);
    Math.random = previousRandom;
    ArrayBuffer.fromString = bufferHelpers.fromString; String.fromArrayBuffer = bufferHelpers.fromArrayBuffer;
    delete globalThis[key]; fs.rmSync(dir, { recursive: true, force: true });
  });
  mod.onContextCreated(robot);
  const f = {
    messages, balloonsOverQR, moves, buttons, effects,
    get time() { return clock; },
    get main() { return main; }, get menuOpens() { return menuOpens; }, get starts() { return starts; }, get frameCloses() { return frameCloses; },
    see(status) { observation = status; }, missingFrame(value) { noFrame = value; },
    releaseDoubleTake() { releaseDoubleTake?.(); },
    tap() {
      if (main?.behavior?.onTouchEnded) return main.behavior.onTouchEnded();
      const target = [...effects].find(effect => effect.active);
      assert.ok(target, 'the face has a screen tap target'); return target.behavior.onTouchEnded();
    },
    async tick() {
      const entry = [...timers].sort((a, b) => a[1].due - b[1].due)[0];
      assert.ok(entry, 'expected a scheduled camera or UI update');
      timers.delete(entry[0]); clock = entry[1].due;
      await entry[1].callback(); await settle();
    },
    async until(done, limit = 200) { while (!done()) { assert.ok(limit-- > 0, 'timed out waiting for UI state'); await this.tick(); } },
  };
  await f.until(() => messages.at(-1) === 'Got a QR? Show me!');
  return f;
}

test('a QR seen but not readable gets a hint, then Twill carries on; a read claim QR advances to the card prompt', async t => {
  const f = await fixture(t);
  f.see('detected');
  await f.until(() => f.messages.at(-1) === 'QR spotted. Hold it still!');
  f.see('wrong');
  await f.until(() => f.messages.at(-1) === 'Use the QR I sent you!');
  f.see('searching');
  await f.until(() => f.messages.at(-1) === 'Got a QR? Show me!');
  f.see('read');
  await f.until(() => f.messages.at(-1) === 'Hold your card on my reader!');
  assert.ok(f.messages.includes('QR read! Getting your link'));
  assert.equal(f.menuOpens, 0);
});

test('Stop event keeps scanning stopped until Restart', async t => {
  const f = await fixture(t);
  await f.buttons.get('event-stop').callback();
  assert.equal(f.messages.at(-1), 'Stopped');
  const starts = f.starts;
  await f.buttons.get('event-restart').callback();
  await settle();
  assert.equal(f.messages.at(-1), 'Got a QR? Show me!');
  assert.equal(f.starts, starts + 1);
});

test('ordinary face and welcome-QR presses show guidance without opening a menu or a preview', async t => {
  const f = await fixture(t);
  assert.equal(f.tap(), true);
  assert.equal(f.messages.at(-1), 'Hold up your QR code!');
  assert.equal(f.main, undefined);
  await f.until(() => f.main?.contents?.some(view => view.string === 'Scan me to text your link!'));
  assert.equal(f.main.skin.fill, '#ffffff');
  assert.equal(f.tap(), true);
  assert.equal(f.messages.at(-1), 'Hold up your QR code!');
  assert.equal(f.main, undefined);
  await f.until(() => f.main?.contents?.some(view => view.string === 'WhatsApp me your link'));
  assert.equal(f.main.skin.fill, '#128C7E');
  assert.equal(f.tap(), true);
  assert.equal(f.main, undefined);
  f.see('read');
  await f.until(() => f.messages.at(-1) === 'Hold your card on my reader!');
  f.tap();
  assert.equal(f.messages.at(-1), 'Hold your card on my reader!', 'a tap cannot interrupt the card prompt');
  assert.equal(f.menuOpens, 0);
});

test('missing camera frames produce visible feedback and scanning recovers when frames return', async t => {
  const f = await fixture(t);
  f.missingFrame(true);
  await f.until(() => f.messages.at(-1) === 'Waiting for camera...');
  assert.equal(f.main, undefined);
  f.missingFrame(false); f.see('read');
  await f.until(() => f.messages.at(-1) === 'Hold your card on my reader!');
});

test('idle animations finishing during a welcome QR never draw a balloon over the code', async t => {
  let f, start, roll = 0;
  f = await fixture(t, { random: () => {
    // The second double take starts at 35.82 s; its restore runs after the welcome QR appears at 36 s.
    const elapsed = f ? f.time - start : 0;
    if (elapsed < 18000 || (elapsed >= 34000 && elapsed < 36000)) return 0.99;
    return ++roll % 2 ? 0.01 : 0.5;
  } });
  start = f.time;
  await f.until(() => f.time - start >= 40000, 1000);
  assert.ok(f.messages.filter(message => message === 'Wait... what?').length >= 2, 'both scheduled idle routines ran');
  assert.deepEqual(f.balloonsOverQR, [], 'welcome QRs must stay clear when an earlier idle animation finishes');
});

test('reading a QR during a double take cancels the act without restarting motors in the card scene', async t => {
  const f = await fixture(t, { blockDoubleTake: true, random: 0.99 });
  await f.until(() => f.moves.some(([kind, pose]) => kind === 'pose' && pose.y === 0.45));
  f.see('read');
  await f.until(() => f.messages.at(-1) === 'Hold your card on my reader!');
  assert.deepEqual(f.moves.at(-1), ['torque', false]);
  const count = f.moves.length;
  f.releaseDoubleTake(); await settle();
  assert.equal(f.moves.length, count, 'the stale routine cannot resume head movement or power');
});

test('movement in front of the camera is noticed, but a steady scene and the head\'s own movement are not', async () => {
  const { MotionSense } = await import('../robot/personality.js');
  const frame = shade => ({ width: 160, height: 120, buffer: new Uint8Array(160 * 120 * 2).fill(shade).buffer });
  const sense = new MotionSense();
  assert.deepEqual([0, 1, 2].map(i => sense.see(frame(10), i)), [false, false, false], 'a steady scene is quiet');
  assert.deepEqual([0xe0, 0x10].map((shade, i) => sense.see(frame(shade), 10 + i)), [false, true], 'two changing frames in a row');
  assert.equal(sense.see(frame(0xe0), 20), false, 'then a cooldown');
  const moving = new MotionSense();
  moving.mute(1000);
  assert.deepEqual([0xe0, 0x10, 0xe0, 0x10].map((shade, i) => moving.see(frame(shade), i)), [false, false, false, false], 'muted while the head moves');
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const QRCode = require('qrcode');

const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };
const flatten = view => view ? [view, ...(view.contents || []).flatMap(flatten)] : [];

// Run the real MOD, controller and visitor views against the firmware's native boundaries.
async function fixture(t, { previewUnavailable = false, blockCameraStop = false, failRelease = false, enableNFCWrite = true, networkStatus = 'connected', failReservationSave = false, failReceiptSave = false, failComplete = false, nativeFace = true, readBatteryLevel } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twill-screen-'));
  const key = path.basename(dir).replaceAll('-', '_');
  const names = ['Content', 'Container', 'Label', 'Port', 'Skin', 'Style', 'Behavior', 'trace', 'device'];
  const previous = Object.fromEntries(names.map(name => [name, globalThis[name]]));
  const bufferHelpers = { fromString: ArrayBuffer.fromString, fromArrayBuffer: String.fromArrayBuffer };
  class View {
    constructor(data, spec) {
      this.visible = true;
      Object.assign(this, spec || data);
      if (this.Behavior) { this.behavior = new this.Behavior(); this.behavior.onCreate?.(this, data); }
    }
    invalidate() {}
    drawBitmap() {}
    clearBitmap() {}
  }
  for (const name of ['Content', 'Container', 'Label', 'Port', 'Skin', 'Style']) globalThis[name] = View;
  globalThis.Behavior = class {};
  const logs = [];
  globalThis.trace = text => logs.push(text);
  ArrayBuffer.fromString = text => new TextEncoder().encode(text).buffer;
  String.fromArrayBuffer = buffer => new TextDecoder().decode(buffer);
  const timers = new Map(), messages = [], moves = [], tones = [], buttons = new Map(), previews = [], requests = [], heartbeats = [];
  const heldHeartbeatReplies = [];
  let holdHeartbeatReplies = false;
  let heartbeatFails = false, completeFails = failComplete, offered = null;
  let clock = 0, id = 0, main, observation = 'searching', noFrame = false, menuOpens = 0, starts = 0, captures = 0, frameCloses = 0, touchEnabled = true, cameraActive = false;
  let releaseCenter, blockCenter = false, releaseTone, blockTone = false, releaseCameraStop, cameraStopBlocked = false, card, writtenURL, writes = 0;
  const preferences = { id: 'test01' };
  const matrix = QRCode.create('https://go.test/stackchan?qr=1').modules;
  const codes = { sms: { size: matrix.size, rows: Array.from({ length: matrix.size }, (_, y) =>
    Array.from({ length: matrix.size }, (_, x) => matrix.get(y, x) ? '1' : '0').join('')) } };
  const boothReply = { name: 'Robot 1', enabled: true, paused: false, preferred: 'phone', options: { phone: true, qr: true }, routing_token: 'routetoken1', welcome_qr: codes.sms };
  const face = { kind: 'native-face', contents: [] };
  const ui = {
    setMain(view) { main = view; }, hideBalloon() {}, showBalloon(message) { messages.push(message); }, setHandAnimation() {},
    openDrawer() { menuOpens++; }, closeDrawer() {},
    drawer: { addDrawerButton(button) { buttons.set(button.key, button); }, removeDrawerButton(key) { buttons.delete(key); } },
  };
  if (nativeFace) Object.assign(ui, {
    showFace() { main = face; },
    addEffect(view) { face.contents.push(view); },
    removeEffect(view) { face.contents = face.contents.filter(effect => effect !== view); },
  });
  const robot = {
    connectivity: { network: { ready: Promise.resolve({ status: networkStatus }) } },
    ui, audio: { volume: 1, async tone(hz, ms, volume) {
      tones.push([hz, ms, volume]);
      if (blockTone) { blockTone = false; await new Promise(resolve => { releaseTone = resolve; }); }
    } },
    // Pinned host runtime-camera: persistent start suppresses physical touch, inactive capture restores it.
    camera: { available: true, async start() { starts++; cameraActive = true; touchEnabled = false; }, async stop() {
      cameraActive = false; touchEnabled = true;
      if (blockCameraStop && observation === 'read' && !cameraStopBlocked) {
        cameraStopBlocked = true;
        await new Promise(resolve => { releaseCameraStop = resolve; });
      }
    }, async capture() {
      captures++; const wasActive = cameraActive; touchEnabled = false;
      try {
      if (noFrame) return;
      const buffer = new ArrayBuffer(160 * 120 * 2);
      new Uint8Array(buffer).fill(255);
      return { width: 160, height: 120, imageType: 'rgb565be', buffer,
        close() { frameCloses++; new Uint8Array(buffer).fill(0); } };
      } finally { if (!wasActive) touchEnabled = true; }
    } },
    motion: { lookAway() {}, async setTorque(on) { moves.push(['torque', on]); }, async setPose(pose) {
      moves.push(['pose', pose.rotation]);
      if (blockCenter) { blockCenter = false; await new Promise(resolve => { releaseCenter = resolve; }); }
    } },
  };
  globalThis.device = { sensor: { RFID: {} }, i2c: { internal: {} }, io: {}, network: { https: { client: { socket: {}, io: class {
    request(request) {
      const reply = request.path === '/api/claim' ? { url: 'https://example.com', lease_id: 'lease', lease_until: Date.now() + 120000 } :
        request.path === '/api/complete' ? { status: 'complete', card: 1 } : request.path === '/api/heartbeat' ? { ...boothReply, assignment: offered } : { status: 'pending' };
      const body = ArrayBuffer.fromString(JSON.stringify(reply));
      const connection = { write(bytes) { (request.path === '/api/heartbeat' ? heartbeats : requests).push({ path: request.path, data: JSON.parse(String.fromArrayBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))) }); }, read() { return body; } };
      queueMicrotask(() => {
        request.onHeaders.call(connection, (failRelease && request.path === '/api/release') || (heartbeatFails && request.path === '/api/heartbeat') || (completeFails && request.path === '/api/complete') ? 503 : 200);
        request.onWritable.call(connection, 4096);
        const finish = () => { request.onReadable.call(connection, body.byteLength); request.onDone.call(connection); };
        if (request.path === '/api/heartbeat' && holdHeartbeatReplies) heldHeartbeatReplies.push(finish);
        else finish();
      });
    }
    close() {}
  } } } } };
  const mocks = globalThis[key] = {
    config: { enableNFCWrite, station: 'twill', smsNumber: '+15555550100', host: 'x.twil.io', token: 'test', sound: false },
    preference: { get: (_, name) => preferences[name], set(_, name, value) { if ((failReservationSave && name === 'reservation') || (failReceiptSave && name === 'receipt')) throw new Error('Flash full'); preferences[name] = value; }, delete(_, name) { delete preferences[name]; } },
    timer: { set(callback, delay = 0) { timers.set(++id, { callback, due: clock + delay }); return id; }, clear(timer) { timers.delete(timer); } }, codes,
    modules: { has(name) { return name === 'battery-status' && readBatteryLevel !== undefined; }, importNow(name) {
      if (name === 'battery-status' && readBatteryLevel !== undefined) return readBatteryLevel;
      if (name === 'mc/config') return { format: 'RGB565LE' };
      if (name === 'text-me-screen') return mocks.text;
      if (name === 'welcome-face-screen') return mocks.welcomeFace;
      if (name === 'identity-screen') return mocks.identity;
      if (name === 'visitor-screen') return mocks.visitor;
      if (name === 'visitor-face') return options => new View(null, { ...options, kind: 'visitor-face' });
      if (name === 'commodetto/Bitmap') return class { static RGB565LE = 7; static RGB565BE = 8; constructor(...args) { this.args = args; } };
      if (name === 'runtime-bitmap-port') return View;
      if (name === 'scan-screen') return ({ onBack, onMoreTime }) => {
        if (previewUnavailable) throw new Error('native preview renderer unavailable');
        const preview = { view: { kind: 'scan-preview' }, frames: 0, closed: false, hints: [], warning: false, onBack, onMoreTime,
          update(frame) { assert.equal(this.closed, false); assert.equal(new Uint8Array(frame.buffer)[0], 255); this.frames++; return true; },
          setWarning(value) { this.warning = value; }, setHint(text) { this.hints.push(text); }, close() { this.closed = true; } };
        previews.push(preview); return preview;
      };
      if (name === 'qr-decoder') return class {
        decode() { this.observation = observation; return observation === 'read' ? 'SC1:abcdefghij' : undefined; }
        close() {}
      };
      if (name === 'vendor/st25r3916') return class {
        configure() {} close() {} inspect() { return card; }
        writeNDEF({ uri }) { writes++; writtenURL = uri; }
        readNDEF() { return { records: [{ tnf: 1, type: 'U', uri: writtenURL }] }; }
      };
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
  for (const name of ['mod', 'controller', 'http', 'look-around', 'personality', 'text-me-screen', 'welcome-face-screen', 'visitor-chrome', 'visitor-screen', 'bitmap-format', 'booth-session', 'identity-screen']) {
    const code = fs.readFileSync(path.join(source, name + '.js'), 'utf8').replace(/from '(\.\/[^']+)'/g, "from '$1.mjs'");
    fs.writeFileSync(path.join(dir, name + '.mjs'), code);
  }
  mocks.text = (await import(pathToFileURL(path.join(dir, 'text-me-screen.mjs')))).default;
  mocks.welcomeFace = (await import(pathToFileURL(path.join(dir, 'welcome-face-screen.mjs')))).default;
  mocks.identity = (await import(pathToFileURL(path.join(dir, 'identity-screen.mjs')))).default;
  mocks.visitor = (await import(pathToFileURL(path.join(dir, 'visitor-screen.mjs')))).default;
  const mod = await import(pathToFileURL(path.join(dir, 'mod.mjs')));
  t.after(async () => {
    releaseCameraStop?.(); releaseCenter?.(); releaseTone?.();
    await buttons.get('event-stop')?.callback(); await settle();
    Object.assign(globalThis, previous);
    ArrayBuffer.fromString = bufferHelpers.fromString; String.fromArrayBuffer = bufferHelpers.fromArrayBuffer;
    delete globalThis[key]; fs.rmSync(dir, { recursive: true, force: true });
  });
  mod.onContextCreated(robot);
  const f = {
    messages, moves, tones, face, buttons, previews, requests, heartbeats, boothReply, logs, preferences, robot,
    failReservationWrites(value = true) { failReservationSave = value },
    completeFails(value = true) { completeFails = value },
    offer(value = { id: 'offer1', token: 'abcdefghij' }) { offered = value }, heartbeatFails(value = true) { heartbeatFails = value },
    holdHeartbeats() { holdHeartbeatReplies = true; }, releaseHeartbeat() { assert.ok(heldHeartbeatReplies.length); heldHeartbeatReplies.shift()(); },
    get time() { return clock; }, get main() { return main; }, get menuOpens() { return menuOpens; },
    get starts() { return starts; }, get captures() { return captures; }, get touchEnabled() { return touchEnabled; }, get frameCloses() { return frameCloses; }, get writes() { return writes; },
    see(status) { observation = status; }, missingFrame(value) { noFrame = value; },
    placeCard() { card = { sak: 0, formatted: true, writable: true, uidHex: '01020304' }; }, removeCard() { card = undefined; },
    blockNextCenter() { blockCenter = true; }, releaseCenter() { releaseCenter?.(); }, releaseCameraStop() { releaseCameraStop?.(); },
    holdNextTone() { blockTone = true; }, releaseTone() { releaseTone?.(); },
    label(text) { return flatten(main).find(view => view.string === text && view.visible !== false); },
    has(text) { return Boolean(this.label(text)); },
    tap(text = 'Scan reply QR') { if (!touchEnabled) return false; return this.label(text)?.behavior?.onTouchEnded?.() ?? false; },
    back() { if (!touchEnabled) return false; previews.at(-1)?.onBack(); return true; },
    moreTime() { if (!touchEnabled) return false; previews.at(-1)?.onMoreTime(); return true; },
    recreate() { mod.onContextCreated(robot); },
    renderState(state, text = '') { return mocks.visitor({ state, text, url: 'example.com', onBack() {}, onRetry() {}, onCancel() {}, onKeepGoing() {} }).view; },
    createState(options) { return mocks.visitor(options); },
    async tick() {
      const entry = [...timers].sort((a, b) => a[1].due - b[1].due)[0];
      assert.ok(entry, 'expected a scheduled camera or UI update');
      timers.delete(entry[0]); clock = entry[1].due;
      // Native Timer does not await a callback's returned promise. Another timer must be able
      // to run while cooperative QR work is yielding for display and touch updates.
      entry[1].callback(); await settle();
    },
    async advance(ms) {
      const target = clock + ms;
      while ([...timers.values()].some(timer => timer.due <= target)) await this.tick();
      clock = target;
    },
    async until(done, limit = 300) { while (!done()) { await settle(); if (done()) break; assert.ok(limit-- > 0, 'timed out waiting for UI state'); await this.tick(); } },
  };
  await f.tick(); // Boot checks network without starting the camera.
  if (networkStatus === 'connected') { await f.tick(); await settle(); } // First booth heartbeat supplies the per-robot QR.
  return f;
}

test('idle heartbeats report the host battery percentage and leave the camera alone', async t => {
  let level = 56, reads = 0;
  const f = await fixture(t, { readBatteryLevel() { reads++; return level; } });
  assert.equal(f.heartbeats.at(-1).data.battery_percent, 56);
  assert.equal(f.heartbeats.at(-1).data.version, '0.12.7');
  assert.ok(f.has('Make your NFC card'));

  level = 0;
  await f.advance(5000);
  assert.equal(f.heartbeats.at(-1).data.battery_percent, 0);

  const previousReads = reads;
  assert.equal(f.tap(), true);
  await f.advance(5000);
  assert.equal(f.heartbeats.at(-1).data.state, 'looking');
  assert.equal('battery_percent' in f.heartbeats.at(-1).data, false);
  assert.equal(reads, previousReads);

  level = 100;
  assert.equal(f.back(), true);
  await f.until(() => f.heartbeats.at(-1).data.state === 'idle');
  assert.equal(f.heartbeats.at(-1).data.battery_percent, 100);
});

test('unavailable or failed battery reads do not interrupt the robot heartbeat', async t => {
  let level;
  const f = await fixture(t, { readBatteryLevel() {
    if (level instanceof Error) throw level;
    return level;
  } });
  assert.equal('battery_percent' in f.heartbeats.at(-1).data, false);
  for (const invalid of [-1, 101, NaN, '50', 25.5, new Error('Battery read failed')]) {
    level = invalid;
    await f.advance(5000);
    const { data } = f.heartbeats.at(-1);
    assert.equal(data.state, 'idle');
    assert.equal('battery_percent' in data, false);
    assert.ok(f.has('Make your NFC card') || f.has('Show welcome QR'));
  }
  level = 47;
  await f.advance(5000);
  assert.equal(f.heartbeats.at(-1).data.battery_percent, 47);
});

test('the welcome and smile screens rotate without running the camera', async t => {
  const f = await fixture(t);
  const home = f.main;
  assert.equal(home.skin.fill, '#ffffff');
  for (const text of ['Make your NFC card', '1. Scan this QR', 'with your phone.', '2. Text your', 'website address.', 'Robot 1', 'Scan reply QR']) assert.ok(f.has(text), text);
  const header = home.contents[0];
  assert.equal(header.top, 0);
  assert.equal(home.active, undefined, 'tapping the welcome QR or body does not start the robot scanner');
  assert.equal(f.robot.audio.volume, 0);
  await f.advance(14999);
  assert.equal(f.main, home);
  await f.advance(1);
  assert.ok(f.has('Show welcome QR'));
  assert.ok(f.has('Scan reply QR'));
  await f.advance(6000);
  assert.ok(f.has('Make your NFC card'));
  assert.equal(f.starts, 0, 'idle robots cannot grab another visitor QR');
  assert.deepEqual(f.messages, [], 'host speech balloons never cover the visitor action');
  assert.deepEqual(f.moves, []);
  assert.deepEqual(f.tones, [], 'older server replies retain the silent setting');
  assert.equal(f.tap(), true);
  await f.until(() => f.previews.at(-1)?.frames >= 2);
  assert.equal(f.starts, 0, 'persistent camera start would disable the physical touch panel');
  assert.equal(f.main.kind, 'scan-preview');
  assert.equal(f.menuOpens, 0);
});

test('showing the welcome QR by request holds it for 30 seconds, with the disabled scan action absent on both screens', async t => {
  const f = await fixture(t);
  f.boothReply.options.qr = false;
  await f.advance(5000);
  assert.equal(f.has('Scan reply QR'), false);
  await f.advance(15000);
  assert.equal(f.main, f.face);
  assert.equal(f.has('Scan reply QR'), false);
  assert.equal(f.tap('Show welcome QR'), true);
  await settle();
  const welcome = f.main;
  assert.notEqual(welcome, f.face);
  assert.equal(f.face.contents.length, 0);
  await f.advance(29999);
  assert.equal(f.main, welcome);
  assert.equal(f.has('Scan reply QR'), false);
  await f.advance(1);
  assert.equal(f.main, f.face);
  assert.equal(f.captures, 0);
});

test('a staff assignment replaces the smile screen and head movement resumes only after NFC removal', async t => {
  const f = await fixture(t);
  f.boothReply.motion = true;
  await f.until(() => f.main === f.face);
  assert.ok(f.moves.some(([kind]) => kind === 'pose'));
  const staleWelcome = f.label('Show welcome QR');
  f.offer();
  await f.until(() => f.has('Place your NFC card'));
  f.offer(null);
  assert.equal(f.face.contents.length, 0);
  staleWelcome.behavior.onTouchEnded();
  assert.ok(f.has('Place your NFC card'));
  const idleMoves = f.moves.length;
  f.placeCard();
  await f.until(() => f.has('NFC card ready!'));
  const welcomeQR = f.boothReply.welcome_qr;
  Object.assign(f.boothReply, { routing_token: null, welcome_qr: null });
  await f.advance(15000);
  assert.equal(f.moves.length, idleMoves);
  assert.equal(f.captures, 0);
  Object.assign(f.boothReply, { routing_token: 'nextRoute2', welcome_qr: welcomeQR });
  f.removeCard();
  await f.until(() => f.has('Link secured!'));
  assert.ok(f.moves.some(([kind, rotation], i) => i >= idleMoves && kind === 'pose' && Math.abs(rotation.y) === 0.25),
    'the post-removal wiggles use the original celebration dance');
  await f.advance(5000);
  assert.ok(f.has('Link secured!'), 'the fresh route is ready without cutting the celebration short');
});

test('admin motion off and mute cancel idle activity and prevent preview centering', async t => {
  const f = await fixture(t);
  Object.assign(f.boothReply, { motion: true, beepVolume: 20 });
  f.holdNextTone();
  await f.until(() => f.main === f.face);
  assert.deepEqual(f.tones, [[880, 70, 0.2]]);
  assert.ok(f.moves.some(([kind]) => kind === 'pose'));
  Object.assign(f.boothReply, { motion: false, beepVolume: 0 });
  await f.until(() => f.main !== f.face);
  f.releaseTone();
  const count = f.moves.length;
  await f.until(() => f.main === f.face);
  await f.advance(3000);
  assert.equal(f.main, f.face);
  assert.equal(f.tones.length, 1, 'muting prevents the unplayed notes of the current chirp');
  assert.equal(f.moves.length, count);
  assert.equal(f.tap(), true);
  await f.until(() => f.previews.at(-1)?.frames >= 2);
  assert.equal(f.moves.length, count);
});

test('Back closes the camera and returns to the same clear home instructions', async t => {
  const f = await fixture(t);
  f.tap(); await settle();
  const preview = f.previews.at(-1);
  await f.until(() => preview.frames >= 2);
  assert.equal(f.touchEnabled, true);
  assert.equal(f.back(), true, 'Back is physically tappable while previewing'); await settle();
  assert.equal(preview.closed, true);
  assert.ok(f.has('Scan reply QR'));
  assert.equal(f.menuOpens, 0);
  const frames = preview.frames;
  await f.advance(50000);
  assert.equal(preview.frames, frames);
  assert.equal(f.starts, 0, 'persistent camera start would disable the physical touch panel');
});

test('Back from camera preview waits for a fresh idle heartbeat before showing the welcome QR', async t => {
  const f = await fixture(t);
  f.tap(); await f.until(() => f.previews.at(-1)?.frames >= 2);
  f.holdHeartbeats();
  await f.advance(5000);
  assert.equal(f.heartbeats.at(-1).data.state, 'looking');
  assert.equal(f.back(), true);
  await settle();
  assert.ok(f.has('Connecting...'));
  assert.ok(!f.has('1. Scan this QR'), 'the server still sees a busy camera');
  f.releaseHeartbeat(); await settle();
  assert.equal(f.heartbeats.at(-1).data.state, 'idle', 'queue fresh idle status after the in-flight camera heartbeat');
  assert.ok(f.has('Connecting...'));
  assert.ok(!f.has('1. Scan this QR'), 'the camera heartbeat cannot confirm the robot is free');
  f.releaseHeartbeat(); await settle();
  assert.ok(f.has('1. Scan this QR'));
});

test('a scan warns after 35 seconds, More time resets it, and idle timeout returns home at 45 seconds', async t => {
  const f = await fixture(t);
  f.tap(); await settle();
  const preview = f.previews.at(-1), started = f.time;
  await f.advance(35000);
  assert.equal(f.time - started, 35000);
  assert.equal(preview.warning, true);
  assert.equal(f.moreTime(), true, 'More time is physically tappable while previewing');
  assert.equal(preview.warning, false);
  await f.advance(34999);
  assert.equal(preview.warning, false);
  await f.advance(1);
  assert.equal(preview.warning, true);
  assert.equal(f.main, preview.view);
  await f.advance(10000);
  assert.equal(preview.closed, true);
  assert.ok(f.has('Scan reply QR'));
  assert.equal(f.requests.filter(request => request.path === '/api/claim').length, 0);
  assert.equal(f.starts, 0, 'persistent camera start would disable the physical touch panel');
  assert.deepEqual(f.moves.filter(([kind]) => kind === 'pose'), [['pose', { y: 0, p: 0, r: 0 }]], 'only one centering move, no idle motions');
});

test('unreadable and unrelated codes give guidance inside the camera view', async t => {
  const f = await fixture(t);
  f.tap(); await settle(); const preview = f.previews.at(-1);
  f.see('detected'); await f.until(() => preview.hints.includes('Hold your phone screen steady'));
  f.see('wrong'); await f.until(() => preview.hints.includes('Open the QR attached to my reply'));
  assert.equal(f.main, preview.view);
  assert.equal(f.requests.length, 0);
  f.see('read'); await f.until(() => f.has('Place your NFC card'));
  assert.ok(f.has('flat on my head'));
  assert.ok(f.has('example.com'));
  assert.ok(f.has('Back'));
  assert.equal(preview.closed, true);
});

test('a recognized QR exits preview before asynchronous camera shutdown; stale Back and timeout cannot cancel NFC', async t => {
  const f = await fixture(t, { blockCameraStop: true });
  f.tap(); await settle(); const preview = f.previews.at(-1);
  f.see('read');
  try {
    await f.until(() => f.has('QR code read!'));
    assert.equal(preview.closed, true);
    assert.ok(f.has('QR code read!'));
    assert.ok(f.has('Getting your website...'));
    preview.onBack();
    assert.ok(f.has('QR code read!'));
  } finally { f.releaseCameraStop(); await settle(); }
  assert.ok(f.has('Place your NFC card'));
  const count = f.moves.length;
  await f.advance(46000);
  assert.ok(f.has('Place your NFC card'));
  assert.equal(f.moves.length, count);
});

test('Back during pending centering cannot start the camera or motors afterward', async t => {
  const f = await fixture(t);
  f.blockNextCenter(); f.tap(); await settle();
  assert.equal(f.main.kind, 'scan-preview');
  f.back(); await settle();
  assert.ok(f.has('Scan reply QR'));
  const count = f.moves.length;
  f.releaseCenter(); await settle();
  assert.equal(f.starts, 0);
  assert.equal(f.moves.length, count);
});

test('Cancel asks first, pauses card writing, and either resumes or releases only this visit', async t => {
  const f = await fixture(t);
  f.tap(); f.see('read'); await f.until(() => f.has('Place your NFC card'));
  f.tap('Back'); assert.ok(f.has('Cancel this visit?'));
  f.placeCard(); await f.advance(1000);
  assert.equal(f.writes, 0);
  f.tap('Keep going'); assert.ok(f.has('Place your NFC card'));
  f.removeCard(); f.tap('Back'); f.tap('Cancel visit'); await settle();
  assert.ok(f.has('Scan reply QR'));
  assert.deepEqual(f.requests.filter(request => request.path === '/api/release').map(request => request.data),
    [{ token: 'abcdefghij', station: 'twill-test01', lease_id: 'lease' }]);
  assert.equal(f.writes, 0);
});

test('the written NFC card stays protected on the success screen until it is physically removed', async t => {
  const f = await fixture(t);
  f.tap(); f.see('read'); await f.until(() => f.has('Place your NFC card'));
  f.placeCard(); await f.until(() => f.has('NFC card ready!'));
  assert.equal(f.writes, 1);
  assert.equal(f.main.skin.fill, '#EF223A');
  assert.ok(flatten(f.main).some(view => view.kind === 'visitor-face'));
  assert.ok(f.has('Take your NFC card.'));
  assert.ok(f.has('Hold it near your phone.'));
  assert.equal(flatten(f.main).some(view => /notification|unlock/i.test(view.string || '')), false, 'success stays concise; detailed phone instructions remain in SMS');
  assert.equal(f.tap(), false, 'success has no accidental restart button');
  const moves = f.moves.length;
  await f.advance(60000);
  assert.ok(f.has('NFC card ready!'));
  assert.equal(f.writes, 1);
  assert.equal(f.moves.length, moves);
  f.removeCard(); await f.until(() => f.has('Scan reply QR'));
  assert.equal(f.requests.filter(request => request.path === '/api/complete').length, 1);
  assert.equal(f.requests.filter(request => request.path === '/api/release').length, 0, 'completed codes are never released');
  assert.equal(f.preferences.receipt, undefined);
});

test('an NFC card left on the robot before the QR is claimed must be removed before a new card can be written', async t => {
  const f = await fixture(t);
  f.placeCard(); f.tap(); f.see('read');
  await f.until(() => f.has('Remove the NFC card first'));
  await f.advance(2000);
  assert.equal(f.writes, 0);
  f.removeCard(); await f.until(() => f.has('Place your NFC card'));
  f.placeCard(); await f.until(() => f.has('NFC card ready!'));
  assert.equal(f.writes, 1);
});

test('camera renderer failure provides clear recovery without starting a blind scanner', async t => {
  const f = await fixture(t, { previewUnavailable: true });
  f.tap(); await settle();
  assert.ok(f.has('Camera is not ready'));
  assert.ok(f.has('Back'));
  assert.ok(f.has('Try again'));
  assert.equal(f.starts, 0);
  f.tap('Back'); await settle();
  assert.ok(f.has('Scan reply QR'));
});

test('missing camera frames stop scanning and Try again starts a fresh preview', async t => {
  const f = await fixture(t);
  f.missingFrame(true); f.tap();
  await f.until(() => f.has('Camera is not ready'));
  const first = f.previews.at(-1);
  assert.equal(first.closed, true);
  f.missingFrame(false); f.tap('Try again'); await settle();
  const current = f.previews.at(-1);
  assert.notEqual(current, first);
  await f.until(() => current.frames >= 2);
  assert.equal(f.main, current.view);
});

test('recreating the MOD closes an old preview and invalidates its controls', async t => {
  const f = await fixture(t);
  f.tap(); await settle(); const old = f.previews.at(-1);
  f.recreate(); await settle();
  assert.equal(old.closed, true);
  assert.ok(f.has('Connecting...'));
  await f.until(() => f.has('Scan reply QR'));
  f.tap(); await settle();
  const current = f.previews.at(-1);
  old.onBack(); old.onMoreTime(); await settle();
  assert.equal(f.main, current.view);
  assert.notEqual(current, old);
});

test('all native visitor states use installed fonts and keep actions separate from content', async t => {
  const f = await fixture(t);
  const states = ['claiming', 'claimed', 'awaiting_card', 'card_left', 'writing', 'acknowledging', 'done', 'cancel', 'canceling', 'cancel_failed', 'visit-timeout', 'used', 'expired', 'another-robot', 'camera-unavailable', 'staff', 'saving', 'offline', 'stopped'];
  for (const state of states) {
    const screen = f.renderState(state);
    for (const view of flatten(screen)) if (view.string) assert.match(view.style.font, /^(16|20|24)px Open Sans$/, `${state}: ${view.string}`);
    const actions = screen.contents.filter(view => view.active);
    for (const action of actions) assert.equal(action.bottom, 7, `${state}: action remains in the reserved footer`);
    assert.equal(actions.length, ['writing', 'acknowledging', 'done', 'claiming', 'canceling', 'stopped'].includes(state) ? 0 : ['camera-unavailable', 'cancel', 'cancel_failed'].includes(state) ? 2 : 1, state);
  }
});


test('failed cancellation remains visibly paused even when an NFC card is already placed', async t => {
  const f = await fixture(t, { failRelease: true });
  f.tap(); f.see('read'); await f.until(() => f.has('Place your NFC card'));
  f.tap('Back'); f.placeCard(); f.tap('Cancel visit'); await settle();
  assert.ok(f.has('Could not cancel yet'));
  assert.ok(f.has('Try canceling')); assert.ok(f.has('Keep going'));
  await f.advance(60000); assert.equal(f.writes, 0);
  f.tap('Keep going'); await f.until(() => f.has('NFC card ready!'));
  assert.equal(f.writes, 1);
});


test('closed native visitor screens ignore delayed touch releases from a previous visit', async t => {
  const f = await fixture(t);
  let canceled = 0;
  const screen = f.createState({ state: 'cancel', onCancel: () => { canceled++; } });
  const action = flatten(screen.view).find(view => view.string === 'Cancel visit');
  screen.close(); action.behavior.onTouchEnded();
  assert.equal(canceled, 0, 'stale Cancel cannot cancel a later visitor reservation');
});


test('scan-only mode shows the website without pretending an NFC card was written and has an exit', async t => {
  const f = await fixture(t, { enableNFCWrite: false });
  f.tap(); f.see('read'); await f.until(() => f.has('Website ready!'));
  assert.ok(f.has('NFC writing is off.'));
  assert.equal(f.has('Take your NFC card.'), false);
  assert.equal(f.writes, 0);
  f.tap('Back to start'); await settle();
  assert.ok(f.has('Scan reply QR'));
});

test('unknown QR and visit timeout have distinct instructions, and attempted writes never promise an unchanged NFC card', async t => {
  const f = await fixture(t);
  const labels = (state, text) => flatten(f.createState({ state, text }).view).map(view => view.string).filter(Boolean);
  assert.ok(labels('error', "I don't know that QR code.").includes('I do not know that QR code'));
  assert.ok(labels('error', 'Oops, too slow! Try again.').includes('Your QR code still works.'));
  assert.ok(labels('error', 'QR expired. Send link again!').includes('That QR code has expired'));
  assert.equal(labels('cancel', 'A write was attempted.').includes('Your NFC card is unchanged.'), false);
  assert.ok(labels('cancel', 'A write was attempted.').includes('Setup is not finished yet.'));
});

for (const networkStatus of ['skipped', 'failed']) test(`Wi-Fi ${networkStatus} has a specific screen and never opens a blind scanner or claims a QR`, async t => {
  const f = await fixture(t, { networkStatus });
  assert.ok(f.has('Wi-Fi not connected'));
  assert.ok(f.has('Ask staff to connect this robot.'));
  assert.ok(f.has('Your QR code still works.'));
  assert.ok(f.has('Staff: press RST, then tap'));
  assert.ok(f.has('Settings within 3 seconds.'));
  assert.equal(f.has('I am taking a short break'), false);
  assert.equal(f.has('Scan reply QR'), false);
  assert.equal(f.tap('Try again'), false, 'boot readiness cannot reconnect Wi-Fi without setup and restart');
  await f.advance(50000);
  assert.ok(f.has('Wi-Fi not connected'));
  assert.equal(f.captures, 0);
  assert.equal(f.requests.length, 0);
  assert.equal(f.robot.audio.volume, 0);
});

test('network transport failures have connection recovery while NFC hardware failures ask staff', async t => {
  const f = await fixture(t);
  const { friendlyError } = await import('../robot/controller.js');
  const labels = view => flatten(view).map(v => v.string).filter(Boolean);
  let screen = f.renderState('error', friendlyError(Object.assign(new Error('TLS failed'), { kind: 'network' })));
  assert.ok(labels(screen).includes('Cannot reach the server'));
  assert.ok(labels(screen).includes('Check Wi-Fi or ask staff.'));
  assert.ok(labels(screen).includes('Try again'));
  screen = f.renderState('error', friendlyError(new Error('ST25R3916 not found')));
  assert.ok(labels(screen).includes('Please ask staff for help'));
});


test('phone and staff assignments bypass the camera and activate the same NFC workflow', async t => {
  const f = await fixture(t); f.robot.camera.available = false;
  f.offer(); await f.until(() => f.has('Place your NFC card'));
  assert.equal(f.captures, 0); assert.equal(f.requests.filter(r => r.path === '/api/claim').length, 1);
  const activation = f.heartbeats.find(r => r.data.state === 'awaiting_card');
  assert.equal(activation.data.token, 'abcdefghij'); assert.equal(activation.data.lease_id, 'lease');
  f.offer(null); f.placeCard(); await f.until(() => f.has('NFC card ready!')); assert.equal(f.writes, 1);
});

test('out-of-service, pause, phone-only and staff-only settings change available actions', async t => {
  const f = await fixture(t);
  f.boothReply.enabled = false; await f.advance(5100);
  assert.ok(f.has('Please use another robot')); assert.equal(f.has('Scan reply QR'), false);
  f.boothReply.enabled = true; f.boothReply.paused = true; await f.advance(5100);
  assert.ok(f.has('Taking a short break'));
  f.boothReply.paused = false; f.boothReply.options = { phone: false, qr: false }; await f.advance(5100);
  assert.ok(f.has('2. Show staff the reply.')); assert.ok(f.has('(555) 555-0100')); assert.equal(f.has('Scan reply QR'), false);
  f.boothReply.options = { phone: false, qr: true }; await f.advance(5100);
  assert.ok(f.has('2. Scan the QR in our reply.')); assert.ok(f.has('Scan reply QR'));
  f.boothReply.options = { phone: true, qr: false }; await f.advance(5100);
  assert.ok(f.has('1. Scan with')); assert.ok(f.has('your phone.')); assert.equal(f.has('Scan reply QR'), false);
});

test('pause and removal from service wait for the current visit, then hide new visitor actions', async t => {
  const f = await fixture(t); f.tap(); f.see('read'); await f.until(() => f.has('Place your NFC card'));
  f.boothReply.enabled = false; f.boothReply.paused = true; await f.advance(5100);
  assert.ok(f.has('Place your NFC card')); assert.equal(f.writes, 0);
  f.tap('Back'); f.tap('Cancel visit'); await f.until(() => f.has('Please use another robot'));
  assert.ok(f.requests.some(r => r.path === '/api/release')); assert.equal(f.has('Scan reply QR'), false);
});

test('an unavailable server removes the welcome QR and recovers through a fresh heartbeat', async t => {
  const f = await fixture(t); f.heartbeatFails(); await f.advance(5100);
  assert.ok(f.has('Waiting for connection')); assert.equal(f.has('Scan reply QR'), false);
  f.heartbeatFails(false); await f.advance(5100); assert.ok(f.has('1. Scan this QR'));
});

test('an already offered visit finishes even when staff pause after this visitor', async t => {
  const f = await fixture(t); f.boothReply.paused = true; f.offer();
  await f.until(() => f.has('Place your NFC card')); assert.equal(f.captures, 0);
  f.offer(null); f.tap('Back'); f.tap('Cancel visit');
  await f.until(() => f.has('Taking a short break'));
});


test('reset before NFC writing restores a held visit and requires a staff release confirmation', async t => {
  const f = await fixture(t); f.offer(); await f.until(() => f.has('Place your NFC card'));
  assert.equal(JSON.parse(f.preferences.reservation).phase, 'reserved'); f.offer(null);
  f.recreate(); await settle(); assert.ok(f.has('Visit interrupted')); assert.equal(f.writes, 0);
  assert.equal(f.requests.filter(r => r.path === '/api/release').length, 0, 'reset never silently cancels a visit');
  await f.advance(5100); assert.ok(f.has('Visit interrupted'));
  f.tap('Release visit'); assert.ok(f.has('Staff: check the NFC card')); f.tap('Back'); assert.ok(f.has('Visit interrupted'));
  f.tap('Release visit'); f.tap('Staff: release visit'); await f.until(() => f.has('Scan reply QR'));
  assert.equal(f.preferences.reservation, undefined); assert.equal(f.writes, 0);
  assert.equal(f.requests.find(r => r.path === '/api/release').data.recovery, true);
});

test('reset after a write attempt never resumes or rewrites the uncertain NFC card', async t => {
  const f = await fixture(t); f.offer(); await f.until(() => f.has('Place your NFC card')); f.offer(null);
  const saved = JSON.parse(f.preferences.reservation); saved.phase = 'writing'; f.preferences.reservation = JSON.stringify(saved);
  f.recreate(); await settle(); await f.advance(12000);
  assert.ok(f.has('An NFC card may be written.')); assert.equal(f.writes, 0); assert.equal(f.has('Scan reply QR'), false);
  f.placeCard(); await f.advance(2000); assert.equal(f.writes, 0);
});

test('failed interrupted-visit release remains held with the NFC field closed', async t => {
  const f = await fixture(t, { failRelease: true }); f.offer(); await f.until(() => f.has('Place your NFC card')); f.offer(null);
  f.recreate(); await settle(); f.tap('Release visit'); f.tap('Staff: release visit'); await settle();
  assert.ok(f.has('Visit interrupted')); assert.ok(f.has('Could not release. Try again.'));
  assert.ok(f.preferences.reservation); f.placeCard(); await f.advance(10000); assert.equal(f.writes, 0);
});

test('reservation persistence failure releases before activation and never opens a write', async t => {
  const f = await fixture(t, { failReservationSave: true }); f.offer();
  await f.until(() => f.has('Please ask staff for help')); f.offer(null);
  assert.equal(f.writes, 0); assert.equal(f.heartbeats.some(r => r.data.state === 'awaiting_card'), false);
  assert.ok(f.requests.some(r => r.path === '/api/release'));
});

test('a verified pending receipt takes priority over interrupted-visit release after reset', async t => {
  const f = await fixture(t, { failComplete: true }); f.offer(); await f.until(() => f.has('Place your NFC card')); f.offer(null);
  f.placeCard(); await f.until(() => f.has('NFC card ready!')); assert.equal(f.writes, 1); assert.ok(f.preferences.receipt);
  f.recreate(); await settle(); assert.ok(f.has('NFC card ready!')); assert.equal(f.has('Release visit'), false);
  f.completeFails(false); f.removeCard(); await f.until(() => f.has('Scan reply QR'));
  assert.equal(f.writes, 1); assert.equal(f.preferences.receipt, undefined); assert.equal(f.preferences.reservation, undefined);
});

test('identify shows the custom name and optional color silently, then resumes once', async t => {
  const f = await fixture(t); f.boothReply.name = 'By the sign'; f.boothReply.color = 'blue';
  f.boothReply.identify = { id: 'identify-1', name: 'By the sign', color: 'blue' };
  await f.until(() => f.has('This is')); assert.ok(f.has('By the sign')); assert.ok(f.has('Blue'));
  assert.equal(f.tap('Scan reply QR'), false); await f.advance(5000);
  assert.ok(f.heartbeats.some(r => r.data.state === 'identifying')); assert.equal(f.writes, 0); assert.equal(f.robot.audio.volume, 0);
  await f.until(() => f.has('Scan reply QR')); const home = f.main;
  await f.advance(10000); assert.equal(f.main, home, 'repeated command is ignored');
});

test('a retained server visit without a local checkpoint shows a truthful staff hold', async t => {
  const f = await fixture(t); f.boothReply.retained = true; f.boothReply.routing_token = null; f.boothReply.welcome_qr = null;
  await f.advance(5100); assert.ok(f.has('Visit needs staff review')); assert.ok(f.has('A previous visit is still reserved.'));
  assert.equal(f.has('Waiting for connection'), false); assert.equal(f.has('Scan reply QR'), false);
});


test('reset after physical verification but before receipt persistence keeps an uncertain visit held', async t => {
  const f = await fixture(t, { failReceiptSave: true }); f.offer(); await f.until(() => f.has('Place your NFC card')); f.offer(null);
  f.placeCard(); await f.until(() => f.has('Your NFC card is ready'));
  assert.equal(f.writes, 1); assert.equal(f.preferences.receipt, undefined); assert.equal(JSON.parse(f.preferences.reservation).phase, 'writing');
  f.recreate(); await settle(); await f.advance(15000); assert.ok(f.has('Visit interrupted')); assert.equal(f.writes, 1);
});

test('write-intent persistence failure stops before touching NFC contents', async t => {
  const f = await fixture(t); f.offer(); await f.until(() => f.has('Place your NFC card')); f.offer(null);
  f.failReservationWrites(); f.placeCard(); await f.until(() => f.has('Please ask staff for help'));
  assert.equal(f.writes, 0); assert.equal(JSON.parse(f.preferences.reservation).phase, 'reserved');
});


test('staff Stop cannot hide an interrupted visit recovery screen', async t => {
  const f = await fixture(t); f.offer(); await f.until(() => f.has('Place your NFC card')); f.offer(null);
  f.recreate(); await settle(); await f.buttons.get('event-stop').callback(); await settle();
  assert.ok(f.has('Visit interrupted')); assert.ok(f.has('Release visit')); assert.equal(f.has('Twill is stopped'), false);
});

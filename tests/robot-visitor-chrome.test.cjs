const { test } = require('node:test');
const assert = require('node:assert/strict');

async function adapter() {
  let module;
  try { module = await import('../robot/visitor-chrome.js'); }
  catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') assert.fail('visitor chrome adapter has not been implemented');
    throw error;
  }
  return module.default;
}

// Piu exposes content flags/timers through inherited native accessors. A hidden
// content can still receive touches when active, so test both independently.
class Content {
  #visible; #active; #running;
  constructor(name, { visible = true, active = true, running = false } = {}) {
    this.name = name;
    this.#visible = visible; this.#active = active; this.#running = running;
    this.time = 51; this.duration = 4000; this.interval = 250;
    this.first = null; this.next = null;
  }
  get visible() { return this.#visible; }
  // Native visibility changes do not dispatch the binding/placement lifecycle.
  set visible(value) { this.#visible = value; }
  get active() { return this.#active; }
  set active(value) { this.#active = value; }
  get running() { return this.#running; }
  start() { this.#running = true; }
  stop() { this.#running = false; }
}

function children(parent, items) {
  parent.first = items[0] || null;
  items.forEach((item, index) => {
    item.container = parent;
    item.next = items[index + 1] || null;
  });
}

function fixture({ visible = true } = {}) {
  const actions = [];
  const controls = Object.fromEntries(['backButton', 'title', 'battery', 'clock', 'statusIcon', 'statusIndicator', 'levelTrack', 'appsButton', 'menuButton']
    .map((name, index) => [name, new Content(name, { visible: index !== 0, active: index % 2 === 0, running: name === 'clock' })]));
  // Pinned ActionButton checks data.enabled on release, independently of the
  // native active/visible flags. Piu delivers already captured releases anyway.
  class ActionBehavior {
    constructor(action) { this.data = { enabled: true, action }; this.moved = false; }
    onTouchBegan() { if (this.data.enabled) this.moved = false; }
    onTouchEnded(container) {
      if (!this.moved && this.data.enabled) container.bubble(this.data.action);
      this.moved = false;
    }
  }
  for (const [name, action] of [['menuButton', 'onDrawerToggle'], ['appsButton', 'onMiniAppLauncher'], ['backButton', 'onMiniAppBack']]) {
    controls[name].behavior = new ActionBehavior(action);
    controls[name].bubble = action => actions.push(action);
  }
  const icon = new Content('menuIcon');
  children(controls.menuButton, [icon]);
  const bar = new Content('ChatStatusBar', { visible, active: false, running: visible });
  children(bar, Object.values(controls));
  class BarBehavior {
    #faceVisible = visible;
    get faceVisible() { return this.#faceVisible; }
    showFaceBar(container) {
      this.setFaceBarVisible(true);
      container.stop(); container.duration = 4000; container.time = 0; container.start();
    }
    setFaceBarVisible(value) { this.#faceVisible = value; this.updateFaceActions(); this.updateUI(); }
    updateFaceActions() {
      controls.menuButton.visible = this.#faceVisible; controls.menuButton.active = this.#faceVisible;
      controls.appsButton.visible = this.#faceVisible; controls.appsButton.active = this.#faceVisible;
    }
    updateUI() {
      bar.visible = this.#faceVisible || this.speaking;
      controls.clock.visible = this.#faceVisible; controls.battery.visible = this.#faceVisible;
    }
    onDisplaying(container) { this.showFaceBar(container); }
    onAppBarReveal(container) { this.showFaceBar(container); }
    onUndisplaying(container) { controls.clock.stop(); controls.battery.stop(); controls.statusIndicator.stop(); container.stop(); }
    onChatState() { this.speaking = true; this.updateUI(); }
    onMiniAppAvailability() { this.updateFaceActions(); }
    onAppBarMode(container) {
      controls.backButton.visible = true; controls.backButton.active = true;
      controls.title.visible = true; container.visible = true;
      this.updateFaceActions(); this.updateUI();
    }
  }
  bar.behavior = new BarBehavior();
  const view = new Content('FaceView');
  children(view, [bar]);
  view.behavior = { appBar: bar };
  const ui = { application: { first: view } };
  return { ui, bar, view, controls, actions, nodes: [bar, ...Object.values(controls), icon],
    captureTouch(name) {
      const target = controls[name];
      assert.equal(target.active, true, 'the touch begins on an active target');
      target.behavior.onTouchBegan(target);
      return () => target.behavior.onTouchEnded(target);
    },
  };
}

function assertHidden(f) {
  for (const node of f.nodes) {
    assert.equal(node.visible, false, `${node.name} is hidden`);
    assert.equal(node.active, false, `${node.name} cannot intercept touches`);
    assert.equal(node.running, false, `${node.name} has no chrome timer`);
  }
}

function snapshot(f) {
  return f.nodes.map(node => ({ node, visible: node.visible, active: node.active, running: node.running,
    time: node.time, duration: node.duration, interval: node.interval, keys: Reflect.ownKeys(node) }));
}

function assertRestored(before) {
  for (const state of before) {
    const { node, keys, ...properties } = state;
    for (const [name, value] of Object.entries(properties)) assert.equal(node[name], value, `${node.name}.${name} restored`);
    assert.deepEqual(Reflect.ownKeys(node), keys, `${node.name} has no leftover accessor shadows`);
  }
}

test('hides and disables the full pinned AppBar subtree while preserving its main-content insertion anchor', async () => {
  const hide = await adapter();
  const f = fixture();
  const session = hide(f.ui);
  assert.equal(session.hidden, true);
  assertHidden(f);
  assert.equal(f.view.first, f.bar);
  assert.equal(f.bar.container, f.view);
  assert.equal(f.view.behavior.appBar, f.bar);
  session.close();
});

test('display, reveal, availability, chat, and app-mode events cannot restore chrome or touch targets', async () => {
  const hide = await adapter();
  const f = fixture();
  const session = hide(f.ui);
  for (const event of ['onDisplaying', 'onAppBarReveal', 'onMiniAppAvailability', 'onChatState', 'onAppBarMode']) {
    f.bar.behavior[event](f.bar);
    assertHidden(f);
  }
  f.bar.behavior.setFaceBarVisible(true);
  assertHidden(f);
  session.close();
});

test('close restores flags, timers, inherited method ownership, and private reveal state exactly once', async () => {
  const hide = await adapter();
  const f = fixture();
  const before = snapshot(f);
  const behaviorKeys = Reflect.ownKeys(f.bar.behavior);
  const methods = Object.fromEntries(['showFaceBar', 'setFaceBarVisible', 'updateUI', 'updateFaceActions']
    .map(name => [name, f.bar.behavior[name]]));
  const session = hide(f.ui);
  assert.equal(f.bar.behavior.faceVisible, true, 'suppression does not change inaccessible host state');
  session.close(); session.close();
  assertRestored(before);
  assert.deepEqual(Reflect.ownKeys(f.bar.behavior), behaviorKeys);
  for (const [name, method] of Object.entries(methods)) assert.equal(f.bar.behavior[name], method);
  f.bar.behavior.onAppBarReveal(f.bar);
  assert.equal(f.controls.menuButton.active, true, 'native reveal works again after close');
});

test('close preserves a bar that was already hidden', async () => {
  const hide = await adapter();
  const f = fixture({ visible: false });
  const before = snapshot(f);
  const session = hide(f.ui);
  session.close();
  assertRestored(before);
  assert.equal(f.bar.behavior.faceVisible, false);
});

test('recreating suppression for the same host restores the original state and makes old cleanup harmless', async () => {
  const hide = await adapter();
  const f = fixture();
  const before = snapshot(f);
  const first = hide(f.ui);
  const second = hide(f.ui);
  first.close();
  assertHidden(f);
  second.close();
  assertRestored(before);
});

test('unsupported UI shapes return a harmless handle without modifying unrelated screens', async () => {
  const hide = await adapter();
  const settings = { visible: true, active: true, behavior: {} };
  for (const ui of [undefined, null, {}, { application: {} }, { application: { first: { behavior: {} } } },
    { application: { first: { behavior: { appBar: settings } } } },
    { get application() { throw new Error('host unavailable'); } }]) {
    const messages = [];
    const session = hide(ui, message => messages.push(message));
    assert.equal(session.hidden, false);
    assert.doesNotThrow(() => session.close());
  }
  assert.deepEqual(settings, { visible: true, active: true, behavior: {} });
});

test('unsupported immutable behavior is rejected without leaving partial suppression behind', async () => {
  const hide = await adapter();
  const f = fixture();
  Object.defineProperty(f.bar.behavior, 'setFaceBarVisible', {
    value: f.bar.behavior.setFaceBarVisible, writable: false, configurable: false,
  });
  const before = snapshot(f);
  const behaviorKeys = Reflect.ownKeys(f.bar.behavior);
  const session = hide(f.ui);
  assert.equal(session.hidden, false);
  assertRestored(before);
  assert.deepEqual(Reflect.ownKeys(f.bar.behavior), behaviorKeys);
});

test('own behavior method descriptors are restored after visitor chrome is closed', async () => {
  const hide = await adapter();
  const f = fixture();
  const original = f.bar.behavior.showFaceBar;
  Object.defineProperty(f.bar.behavior, 'showFaceBar', { value: original, enumerable: false, writable: true, configurable: true });
  const descriptor = Object.getOwnPropertyDescriptor(f.bar.behavior, 'showFaceBar');
  const session = hide(f.ui);
  assertHidden(f);
  session.close();
  assert.deepEqual(Object.getOwnPropertyDescriptor(f.bar.behavior, 'showFaceBar'), descriptor);
});

test('captured Menu, Apps, and Back releases cannot navigate while hidden and normal activation resumes on close', async () => {
  const hide = await adapter();
  const f = fixture();
  const names = ['menuButton', 'appsButton', 'backButton'];
  const ownBehavior = f.controls.menuButton.behavior;
  Object.defineProperty(ownBehavior, 'onTouchEnded', {
    value: ownBehavior.onTouchEnded, enumerable: false, writable: true, configurable: true,
  });
  const descriptors = names.map(name => Object.getOwnPropertyDescriptor(f.controls[name].behavior, 'onTouchEnded'));
  const releases = names.map(name => {
    f.controls[name].visible = true; f.controls[name].active = true;
    return f.captureTouch(name);
  });
  const session = hide(f.ui);
  releases.forEach(release => release());
  assert.deepEqual(f.actions, [], 'captured releases must not open hidden host navigation');
  assertHidden(f);
  session.close();
  names.forEach((name, index) => {
    assert.deepEqual(Object.getOwnPropertyDescriptor(f.controls[name].behavior, 'onTouchEnded'), descriptors[index]);
    f.captureTouch(name)();
  });
  assert.deepEqual(f.actions, ['onDrawerToggle', 'onMiniAppLauncher', 'onMiniAppBack']);
});

test('an immutable captured-touch callback rolls back suppression and preserves original activation', async () => {
  const hide = await adapter();
  const f = fixture();
  const target = f.controls.menuButton;
  Object.defineProperty(target.behavior, 'onTouchEnded', {
    value: target.behavior.onTouchEnded, writable: false, configurable: false,
  });
  const before = snapshot(f);
  const descriptor = Object.getOwnPropertyDescriptor(target.behavior, 'onTouchEnded');
  const session = hide(f.ui);
  assert.equal(session.hidden, false);
  assertRestored(before);
  assert.deepEqual(Object.getOwnPropertyDescriptor(target.behavior, 'onTouchEnded'), descriptor);
  f.captureTouch('menuButton')();
  assert.deepEqual(f.actions, ['onDrawerToggle']);
});

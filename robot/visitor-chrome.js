// Adapter for the ChatStatusBar shipped by Stack-chan host v2.0.1. Keep the
// AppBar attached: CommonView.setMain() uses it as its insertion anchor.
const sessions = new WeakMap();
const methods = ['showFaceBar', 'setFaceBarVisible', 'updateUI', 'updateFaceActions'];

function capture(node, name) {
  return { name, value: node[name], descriptor: Object.getOwnPropertyDescriptor(node, name) };
}

function restore(node, property) {
  if (node[property.name] !== property.value) node[property.name] = property.value;
  if (property.descriptor) Object.defineProperty(node, property.name, property.descriptor);
  else if (Object.prototype.hasOwnProperty.call(node, property.name)) delete node[property.name];
}

export default function hideVisitorChrome(ui, log = () => {}) {
  const unsupported = () => {
    try { log('Visitor chrome suppression unavailable on this host'); } catch {}
    return { hidden: false, close() {} };
  };
  let bar, behavior, states, originals;
  try {
    bar = ui?.application?.first?.behavior?.appBar;
    behavior = bar?.behavior;
    if (bar?.name !== 'ChatStatusBar' || methods.some(name => typeof behavior?.[name] !== 'function')) return unsupported();
    sessions.get(bar)?.close();
    const seen = new Set();
    states = [];
    const visit = node => {
      if (seen.has(node) || typeof node.visible !== 'boolean' || typeof node.active !== 'boolean') throw new Error('Unsupported AppBar content');
      seen.add(node);
      const properties = [capture(node, 'visible'), capture(node, 'active')];
      for (const name of ['time', 'duration', 'interval']) {
        if (typeof node[name] === 'number') properties.push(capture(node, name));
      }
      const running = node.running;
      if (typeof running === 'boolean' && (typeof node.stop !== 'function' || typeof node.start !== 'function')) throw new Error('Unsupported AppBar timer');
      states.push({ node, properties, running });
      for (let child = node.first; child; child = child.next) visit(child);
    };
    visit(bar);
    originals = methods.map(name => ({ target: behavior, name, descriptor: Object.getOwnPropertyDescriptor(behavior, name) }));
    // Deactivating content prevents new hits, but Piu still delivers a release
    // for a touch captured before suppression. Block ActionButton activation
    // at its callback rather than changing inaccessible button/host state.
    for (const { node } of states) {
      const target = node.behavior;
      if (typeof target?.onTouchEnded === 'function') {
        originals.push({ target, name: 'onTouchEnded', descriptor: Object.getOwnPropertyDescriptor(target, 'onTouchEnded') });
      }
    }
  } catch {
    return unsupported();
  }

  let closed = false;
  const hide = () => {
    if (closed) return;
    // Do not call native setFaceBarVisible(): its private state cannot be
    // snapshotted/restored. Shadow all its reveal/update paths while active.
    for (const { node } of states) {
      node.active = false;
      if (typeof node.stop === 'function') node.stop();
      node.visible = false;
    }
  };
  const close = () => {
    if (closed) return;
    closed = true;
    if (sessions.get(bar)?.close === close) sessions.delete(bar);
    // Keep callbacks suppressed until flags/timing and method ownership have
    // been restored. Visibility and binding/placement are separate Piu events.
    for (const { node, properties } of states) {
      for (const property of properties) {
        try { restore(node, property); } catch {}
      }
    }
    for (const { node, running } of states) {
      try {
        if (running === true) node.start();
        else if (running === false) node.stop();
      } catch {}
    }
    for (const { target, name, descriptor } of originals) {
      try {
        if (descriptor) Object.defineProperty(target, name, descriptor);
        else delete target[name];
      } catch {}
    }
  };

  try {
    for (const { target, name } of originals) {
      Object.defineProperty(target, name, { value: hide, configurable: true, writable: true });
    }
    hide();
  } catch {
    close();
    return unsupported();
  }
  const session = { hidden: true, close };
  sessions.set(bar, session);
  return session;
}

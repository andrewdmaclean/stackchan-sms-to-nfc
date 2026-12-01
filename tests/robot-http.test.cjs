const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function fixture({ dns = true, tcp = true, constructorError = false, requestError = false, closeThrows = false } = {}) {
  let nextTimer = 0, client, constructorOptions, request, callbackDepth = 0;
  const timers = new Map(), closes = [], writes = [];
  const Timer = { set(fn, delay = 0) { const id = ++nextTimer; timers.set(id, { fn, delay }); return id; }, clear(id) { timers.delete(id); } };
  const callback = fn => { callbackDepth++; try { return fn(); } finally { callbackDepth--; } };
  class DNS { resolve(options) { this.options = options; } }
  class TCP { constructor(options) { this.options = options; } }
  class Client {
    constructor(options) { client = this; constructorOptions = options; if (constructorError) options.onError?.(Object.assign(new Error('dns unavailable'), { code: 'ENETDOWN' })); }
    request(options) { if (requestError) throw new Error('request failed'); request = options; }
    close() { closes.push({ insideCallback: callbackDepth > 0 }); if (closeThrows) throw new Error('close failed'); }
  }
  const network = { io: Client, socket: { tls: { applicationLayerProtocol: 'http/1.1' }, ...(tcp ? { TCP: { io: TCP } } : {}) }, ...(dns ? { dns: { io: DNS } } : {}) };
  const text = fs.readFileSync(path.join(__dirname, '../robot/http.js'), 'utf8').replace(/^import .*\n/gm, '').replace('export function createPost', 'function createPost');
  const CustomString = Object.assign(value => String(value), { fromArrayBuffer: value => new TextDecoder().decode(value) });
  const { createPost } = vm.runInNewContext(text + ';({createPost})', {
    Timer, twilioRootCA: new Uint8Array([1,2,3]).buffer, device: { network: { https: { client: network } } },
    ArrayBuffer: { fromString: value => new TextEncoder().encode(value).buffer }, Uint8Array, DataView,
    String: CustomString, Map, Promise, JSON, Error, Number, Math, Object,
  });
  let incoming;
  const connection = { write(value) { writes.push(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)); }, read() { return incoming; } };
  return {
    post: createPost({ host: 'event.example', token: 'private-token' }), closes, writes,
    options: () => constructorOptions,
    request: () => request,
    respond(code, body) {
      incoming = new TextEncoder().encode(typeof body === 'string' ? body : JSON.stringify(body)).buffer;
      callback(() => { request.onHeaders.call(connection, code); request.onWritable.call(connection, 4096); request.onReadable.call(connection, incoming.byteLength); request.onDone.call(connection); });
    },
    fail(error) { callback(() => constructorOptions.onError?.(error)); },
    lateCallbacks() { callback(() => { request.onHeaders.call(connection, 500); request.onWritable.call(connection, 4096); request.onReadable.call(connection, 999999); request.onDone.call(connection, new Error('late')); }); },
    runTimers(delay) { for (const [id, timer] of [...timers]) if (timer.delay === delay) { timers.delete(id); timer.fn(); } },
    callback,
  };
}

test('successful HTTPS response closes after the SDK callback and preserves JSON bearer contract', async () => {
  const f = fixture();
  const promise = f.post('/api/claim', { token: 'test-claim', station: 'robot-1' });
  f.respond(200, { url: 'https://example.com' });
  assert.deepEqual(JSON.parse(JSON.stringify(await promise)), { url: 'https://example.com' });
  assert.equal(f.request().headers.get('authorization'), 'Bearer private-token');
  assert.equal(f.request().headers.get('content-type'), 'application/json');
  assert.equal(f.options().socket.tls.applicationLayerProtocol, 'http/1.1');
  assert.equal(f.options().socket.tls.ca.byteLength, 3);
  assert.equal(f.closes.length, 0, 'SDK callback must unwind before close');
  f.runTimers(0);
  assert.deepEqual(f.closes, [{ insideCallback: false }]);
});

test('transport and timeout failures are classified separately from HTTP refusals', async () => {
  const f = fixture(); const promise = f.post('/api/claim', {});
  f.fail(Object.assign(new Error('network unavailable'), { code: 'ENETDOWN' })); f.runTimers(10000);
  await assert.rejects(promise, error => error.kind === 'network' && error.code === 'ENETDOWN');
  const timeout = fixture(); const waiting = timeout.post('/api/claim', {}); timeout.runTimers(10000);
  await assert.rejects(waiting, error => error.kind === 'network' && /timed out/i.test(error.message));
  const denied = fixture(); const http = denied.post('/api/claim', {}); denied.respond(409, { error: 'Claim is reserved' });
  await assert.rejects(http, error => error.kind === 'http' && error.status === 409 && error.message === 'Claim is reserved');
});

test('constructor transport errors settle and still close the newly returned client safely', async () => {
  const f = fixture({ constructorError: true });
  const promise = f.post('/api/claim', {}); f.runTimers(10000);
  await assert.rejects(promise, error => error.kind === 'network' && error.code === 'ENETDOWN');
  assert.equal(f.request(), undefined, 'do not enqueue after a synchronous constructor error');
  f.runTimers(0); assert.deepEqual(f.closes, [{ insideCallback: false }]);
});

test('late DNS callbacks cannot open an orphan socket after timeout', async () => {
  const f = fixture(); const promise = f.post('/api/claim', {});
  const Resolver = f.options().dns.io; const resolver = new Resolver({}); let resolved = 0, errors = 0;
  resolver.resolve({ onResolved() { resolved++; }, onError() { errors++; } });
  resolver.options.onResolved('event.example', '192.0.2.1'); assert.equal(resolved, 1);
  f.runTimers(10000); await assert.rejects(promise);
  resolver.options.onResolved('event.example', '192.0.2.1'); resolver.options.onError(new Error('late'));
  assert.equal(resolved, 1); assert.equal(errors, 0);
});

test('TLS processing exceptions reach the transport error path and late callbacks are ignored', async () => {
  const f = fixture(); const promise = f.post('/api/claim', {});
  let transportErrors = 0;
  const Socket = f.options().socket.TCP.io; const socket = new Socket({
    onReadable() { throw Object.assign(new Error('TLS verification failed'), { code: 'ETLS' }); },
    onError(error) { transportErrors++; f.fail(error); },
  });
  assert.doesNotThrow(() => socket.options.onReadable.call(socket, 1));
  await assert.rejects(promise, error => error.kind === 'network' && error.code === 'ETLS');
  assert.doesNotThrow(() => f.lateCallbacks());
  socket.options.onReadable.call(socket, 1);
  assert.equal(transportErrors, 1);
});

test('optional host DNS/TCP providers and close exceptions do not break a completed response', async () => {
  const f = fixture({ dns: false, tcp: false, closeThrows: true }); const promise = f.post('/api/release', {});
  f.respond(200, { status: 'pending' }); assert.equal((await promise).status, 'pending');
  assert.doesNotThrow(() => f.runTimers(0));
  assert.doesNotThrow(() => f.lateCallbacks());
});

test('malformed successful JSON is a protocol failure and request exceptions are transport failures', async () => {
  const f = fixture(); const promise = f.post('/api/claim', {}); f.respond(200, 'not JSON');
  await assert.rejects(promise, error => error.kind === 'protocol');
  const broken = fixture({ requestError: true });
  await assert.rejects(broken.post('/api/claim', {}), error => error.kind === 'network');
});

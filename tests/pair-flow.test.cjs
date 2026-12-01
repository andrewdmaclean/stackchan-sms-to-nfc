const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const pairAuth = require('../backend/functions/pair-auth.private.js');
const { MockSyncService } = require('../backend/mock-sync.cjs');

const context = { DOMAIN_NAME: 'twill-test.twil.io', EVENT_PAIR_SECRET: 'a'.repeat(40) };
const token = 'AbCdEf1234';
const left = { station: 'left', name: '<Left table>', color: 'blue' };
const right = { station: 'right', name: 'Workshop desk', color: 'yellow' };
const pending = { status: 'pending', robots: [left, right], preferredStation: 'left', qrFallback: true };
const assigned = { status: 'reserved', robots: [], preferredStation: null, qrFallback: true, robot: left };
const postHeaders = { origin: `https://${context.DOMAIN_NAME}`, 'content-type': 'application/x-www-form-urlencoded' };
const codeAt = (now = Date.now()) => pairAuth.makePairToken(context, { token, created: now, expires: now + 86400000 }, now);

function setup({ info = pending, write = assigned } = {}) {
  const reads = [], writes = [], logs = [];
  const sync = new MockSyncService();
  const claims = sync.syncMaps('event_claim_tokens').syncMapItems;
  const modules = {
    'pair-auth': pairAuth,
    runtime: {
      appFor: () => ({ store: {
        claims,
        pairingInfo: async (...args) => { reads.push(args); if (info instanceof Error) throw info; return info; },
        pair: async (...args) => { writes.push(args); if (write instanceof Error) throw write; return write; },
      } }),
      respond: (status, body, type, referrerPolicy) => ({ status, body, type, referrerPolicy, headers: {},
        appendHeader(key, value) { this.headers[key] = value; } }),
    },
  };
  const folder = path.join(__dirname, '../backend/functions');
  const load = (key, file = `${key}.js`) => {
    if (modules[key]) return modules[key];
    const module = { exports: {} };
    modules[key] = module.exports;
    vm.runInNewContext(fs.readFileSync(path.join(folder, file), 'utf8'), {
      module, exports: module.exports, console: { error: (...args) => logs.push(args) },
      Runtime: { getFunctions: () => Object.fromEntries(['runtime', 'pair-auth', 'pair-page'].map(name => [name, { path: name }])) },
      require: name => load(name, `${name}.private.js`),
    }, { filename: file });
    modules[key] = module.exports;
    return module.exports;
  };
  const call = (name, event) => new Promise((resolve, reject) => {
    load(name).handler(context, event, (error, result) => error ? reject(error) : resolve(result)).catch(reject);
  });
  return { call, reads, writes, logs, sync, claims };
}

test('short SMS URL opens the cookie-scoped picker directly and the same code submits the form', async () => {
  const f = setup();
  const now = Date.now();
  const short = await pairAuth.makeShortPairToken(context, f.claims, { token, created: now, expires: now + 86400000 }, now);
  const before = f.sync.snapshot();
  const preview = await f.call('pair', { p: short, station: 'right', request: { method: 'GET', headers: { 'user-agent': 'Applebot' } } });
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.Location, undefined);
  const picker = await f.call('pair', { p: short, request: { cookies: { twill_robot: 'routeleft1' } } });
  assert.equal(picker.status, 200);
  assert.ok(picker.body.includes(`name="p" value="${short}"`));
  assert.deepEqual(f.reads, [[token, undefined], [token, 'routeleft1']]);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.sync.snapshot(), before, 'preview and picker do not update Sync');
  const saved = await f.call('pair/confirm', { p: short, station: 'right', request: { method: 'POST', headers: postHeaders } });
  assert.equal(saved.status, 200);
  assert.match(saved.body, /&lt;Left table&gt;/);
  assert.deepEqual(f.writes, [[token, 'right']]);
});

test('missing, malformed and unknown short codes cannot open a picker or pair', async () => {
  const f = setup();
  for (const p of [undefined, 'not-long-enough', '//example.test/x', ['abcdefghijklmnop'], 'abcdefghijklmnop']) {
    assert.equal((await f.call('pair', { p })).status, 410);
    assert.equal((await f.call('pair/confirm', { p, station: 'left', request: { headers: postHeaders } })).status, 410);
  }
  assert.deepEqual(f.reads, []);
  assert.deepEqual(f.writes, []);
});

test('even repeated or preview GETs are read-only and show a named confirmation for the remembered robot', async () => {
  const f = setup();
  const p = codeAt();
  for (const agent of ['Applebot', 'Dub link preview', 'Mobile Safari']) {
    const response = await f.call('pair', { p, request: { method: 'GET', cookies: { twill_robot: 'routeleft1' }, headers: { 'user-agent': agent } } });
    assert.equal(response.status, 200);
    assert.match(response.body, /Confirm your robot/);
    assert.match(response.body, /&lt;Left table&gt;/);
    assert.match(response.body, /\bBlue\b/);
    assert.match(response.body, /Choose another robot/);
    assert.match(response.body, /Send to <strong>&lt;Left table&gt;<\/strong>/);
    assert.match(response.body, /action="\/pair\/confirm" method="post"/i);
    assert.match(response.body, /name="station" value="left"/i);
    assert.match(response.body, /name="p"/);
    assert.equal(response.referrerPolicy, 'strict-origin');
    assert.match(response.headers['X-Robots-Tag'], /noindex/);
    assert.match(response.headers['Content-Security-Policy'], /form-action 'self'/);
    assert.doesNotMatch(response.body, /<script|https?:\/\//i);
  }
  assert.deepEqual(f.reads, Array(3).fill([token, 'routeleft1']));
  assert.deepEqual(f.writes, []);
});

test('missing or invalid remembered cookie shows free robots, with QR fallback only if enabled', async () => {
  const f = setup({ info: { ...pending, preferredStation: null } });
  const p = codeAt();
  const response = await f.call('pair', { p, request: { cookies: { twill_robot: 'bad/"' } } });
  assert.match(response.body, /Choose a free robot/);
  assert.match(response.body, /Pick a robot by matching the name on its screen/);
  assert.match(response.body, /Workshop desk/);
  assert.match(response.body, /\bYellow\b/);
  assert.match(response.body, /Use a reply QR instead/);
  assert.match(response.body, /href="\/ticket\?t=AbCdEf1234"/);
  assert.deepEqual(f.reads, [[token, undefined]]);
  const empty = setup({ info: { ...pending, robots: [], preferredStation: null, qrFallback: false } });
  const wait = await empty.call('pair', { p });
  assert.match(wait.body, /All robots are busy or unavailable/);
  assert.match(wait.body, /Check again/);
  assert.doesNotMatch(wait.body, /\/ticket\?|<form/i);
});

test('valid native POST pairs once through the store and shows its result on repeated submissions', async () => {
  const f = setup();
  const p = codeAt();
  // The hosted Twilio request may supply headers and cookies without an explicit `method` property.
  for (const method of ['POST', undefined]) {
    const response = await f.call('pair/confirm', { p, station: 'right', request: { method, headers: postHeaders } });
    assert.equal(response.status, 200);
    assert.match(response.body, /Look at/);
    assert.match(response.body, /&lt;Left table&gt;/);
    assert.match(response.body, /lay your NFC card flat on top of its head/i);
    assert.doesNotMatch(response.body, /<form|\/ticket\?|Workshop desk/i);
  }
  assert.deepEqual(f.writes, [[token, 'right'], [token, 'right']]);
});

test('confirmation rejects link previews, non-POST methods, foreign origins, JSON and invalid station IDs', async () => {
  const f = setup();
  const p = codeAt();
  for (const [request, status] of [[{}, 403], [{ method: 'GET', headers: postHeaders }, 405],
    [{ headers: { ...postHeaders, origin: 'https://unrelated.test' } }, 403],
    [{ headers: { ...postHeaders, 'content-type': 'application/json' } }, 415]]) {
    assert.equal((await f.call('pair/confirm', { p, station: 'left', request })).status, status);
  }
  assert.equal((await f.call('pair/confirm', { p, station: '__proto__', request: { headers: postHeaders } })).status, 400);
  assert.deepEqual(f.writes, []);
});

test('missing, tampered and expired private links never reach the store or echo sensitive input', async () => {
  const f = setup();
  const p = codeAt();
  for (const supplied of [undefined, p.replace(/^A/, 'B'), codeAt(Date.now() - 31 * 60000), ['wrong']]) {
    for (const name of ['pair', 'pair/confirm']) {
      const response = await f.call(name, { p: supplied, station: 'left', request: { headers: postHeaders } });
      assert.equal(response.status, 410);
      assert.match(response.body, /link has expired/i);
      if (typeof supplied === 'string') assert.ok(!response.body.includes(supplied));
    }
  }
  assert.deepEqual(f.reads, []);
  assert.deepEqual(f.writes, []);
});

test('a robot occupied during selection refreshes the picker and suppresses store error details', async () => {
  const f = setup({ info: { ...pending, preferredStation: null, robots: [right] },
    write: Object.assign(new Error('PRIVATE https://example.com/ +18445550100'), { status: 409 }) });
  const response = await f.call('pair/confirm', { p: codeAt(), station: 'left', request: { headers: postHeaders } });
  assert.equal(response.status, 409);
  assert.match(response.body, /no longer available/i);
  assert.match(response.body, /Workshop desk/);
  assert.doesNotMatch(response.body, /PRIVATE|example\.com|18445550100|Left table/i);
  assert.deepEqual(f.reads, [[token]]);
  assert.deepEqual(f.logs, []);
});

test('a visitor with an active robot is guided back to it before switching', async () => {
  const f = setup({ write: Object.assign(new Error('Internal error details'), { status: 409, activeRobot: left.name }) });
  const response = await f.call('pair/confirm', { p: codeAt(), station: 'right', request: { headers: postHeaders } });
  assert.equal(response.status, 409);
  assert.match(response.body, /Go back to <strong>&lt;Left table&gt;/);
  assert.match(response.body, /confirm cancellation/);
  assert.match(response.body, /If it is writing, wait for it to finish/);
  assert.doesNotMatch(response.body, /<form|Internal error details|no longer available/i);
  assert.deepEqual(f.reads, []);
});

test('terminal and disabled states offer instructions without an assignment action', async () => {
  for (const [status, text] of [['complete', /Your NFC card is ready/], ['canceled', /This visit has ended/], ['disabled', /Ask staff for help/]]) {
    const f = setup({ info: { status, robots: [], preferredStation: null, qrFallback: false } });
    const page = await f.call('pair', { p: codeAt() });
    assert.equal(page.status, 200);
    assert.match(page.body, text);
    assert.doesNotMatch(page.body, /<form|\/ticket\?/);
    assert.deepEqual(f.writes, []);
  }
});

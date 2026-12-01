const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const dir = path.join(__dirname, '../backend/assets/admin');
const load = file => import('data:text/javascript;base64,' + fs.readFileSync(path.join(dir, file)).toString('base64'));

test('live battery readings preserve zero percent and the freshness boundary', async () => {
  const { batteryLabel } = await load('model.js');
  const now = 100000;
  assert.equal(batteryLabel({ lastSeen: now, batteryPercent: 0, batteryUpdatedAt: now - 60000 }, now), 'Battery 0%');
  assert.equal(batteryLabel({ lastSeen: now, batteryPercent: 100, batteryUpdatedAt: now }, now), 'Battery 100%');
});

test('old battery readings are labeled last reported even if the robot still responds', async () => {
  const { batteryLabel } = await load('model.js');
  const now = 100000;
  assert.equal(batteryLabel({ lastSeen: now, batteryPercent: 54, batteryUpdatedAt: now - 60001 }, now), 'Last battery reading 54%');
  assert.equal(batteryLabel({ lastSeen: now - 20001, batteryPercent: 54, batteryUpdatedAt: now - 25000 }, now), 'Last battery reading 54%');
});

test('robots without a usable battery reading display battery unavailable', async () => {
  const { batteryLabel } = await load('model.js');
  const now = 100000;
  assert.equal(batteryLabel({ lastSeen: now, version: '0.12.6' }, now), 'Battery unavailable');
  assert.equal(batteryLabel({ lastSeen: now, batteryPercent: 24 }, now), 'Battery unavailable');
  for (const batteryPercent of [-1, 101, 3.5, '54', null]) {
    assert.equal(batteryLabel({ lastSeen: now, batteryPercent, batteryUpdatedAt: now }, now), 'Battery unavailable');
  }
});

test('assignment availability excludes every unsafe robot state and stale connection', async () => {
  const { available, robotStatus } = await load('model.js');
  const now = 100000, base = { lastSeen: now, enabled: true, paused: false, state: 'idle', options: { phone: true, qr: true } };
  assert.equal(available(base, now), true);
  for (const robot of [{ ...base, enabled: false }, { ...base, paused: true }, { ...base, lastSeen: now - 20001 },
    { ...base, state: 'looking' }, { ...base, state: 'writing' }, { ...base, state: 'awaiting_card' }, { ...base, state: 'error' },
    { ...base, assignment: { token: 'abc' } }, { ...base, activeToken: 'abc' }]) assert.equal(available(robot, now), false);
  assert.equal(robotStatus({ ...base, state: 'writing', paused: true }, now).label, 'Writing NFC card');
  assert.equal(robotStatus({ ...base, state: 'writing', enabled: false }, now).label, 'Writing NFC card');
  const stale = robotStatus({ ...base, lastSeen: now - 20001, assignment: { token: 'abc' } }, now);
  assert.equal(stale.label, 'Not responding');
  assert.match(stale.detail, /retained/);
  assert.ok(!stale.detail.includes('Wi-Fi'), 'silence does not prove a Wi-Fi failure');
});

test('physical robot identity includes color text, identify is busy, and service intent stays visible offline', async () => {
  const { identityColor, robotStatus, serviceDescription, available } = await load('model.js');
  const now = 100000, base = { name: 'Robot 2', color: 'green', enabled: false, paused: true, lastSeen: 1, state: 'writing' };
  assert.deepEqual(identityColor(base.color), { value: 'green', label: 'Green' });
  assert.deepEqual(identityColor('url(javascript:evil)'), { value: 'none', label: 'No color' });
  assert.deepEqual(identityColor('__proto__'), { value: 'none', label: 'No color' });
  assert.equal(robotStatus(base, now).label, 'Not responding');
  assert.match(serviceDescription(base), /Out of service/); assert.match(serviceDescription(base), /Paused/);
  assert.equal(robotStatus({ ...base, enabled: true, paused: false, lastSeen: now, state: 'identifying' }, now).label, 'Showing label');
  assert.equal(available({ ...base, enabled: true, paused: false, lastSeen: now, state: 'identifying' }, now), false);
});

test('only an unactivated assignment can be withdrawn, including from an offline robot', async () => {
  const { canWithdraw } = await load('model.js');
  assert.equal(canWithdraw({ assignment: { token: 'visitor' }, state: 'idle', lastSeen: 1 }), true);
  assert.equal(canWithdraw({ assignment: { token: 'visitor' }, state: 'claiming', lastSeen: 1 }), true);
  assert.equal(canWithdraw({ assignment: { token: 'visitor' }, activeToken: 'visitor', state: 'writing' }), false);
  assert.equal(canWithdraw({ activeToken: 'visitor' }), false);
  assert.equal(canWithdraw({ assignment: null }), false);
});

test('a pending identify command blocks visitors immediately and expires using the server clock', async () => {
  const { available, occupied, robotStatus } = await load('model.js');
  const now = 100000, base = { lastSeen: now, enabled: true, paused: false, state: 'idle', identifyingUntil: now + 10000 };
  assert.equal(occupied(base, now), true);
  assert.equal(available(base, now), false);
  assert.equal(robotStatus(base, now).label, 'Showing label');
  assert.equal(occupied(base, now + 10000), false);
  assert.equal(available(base, now + 10000), true);
  assert.equal(robotStatus(base, now + 10000).label, 'Available');
  assert.equal(available({ ...base, state: 'identifying' }, now + 10000), false);
  assert.equal(robotStatus({ ...base, state: 'identifying' }, now + 10000).label, 'Showing label');
});

test('links reject executable URLs and credentials; search uses only masked public fields', async () => {
  const { safeURL, matches } = await load('model.js');
  for (const url of ['javascript:alert(1)', 'data:text/html,x', 'https://user:password@example.com', 'not a URL']) assert.equal(safeURL(url), null);
  assert.equal(safeURL('https://example.com/path?q=x'), 'https://example.com/path?q=x');
  assert.equal(matches({ url: 'https://example.com/a', phone: '••• 1234', station: 'twill-2', status: 'pending' }, '1234'), true);
  assert.equal(matches({ url: 'https://example.com/a', phone: '••• 1234' }, 'EXAMPLE'), true);
});

test('CSV export neutralizes formulas, quotes content, preserves masking, and reports actual completion', async () => {
  const { csvCell, exportCSV, deliveryLabel } = await load('model.js');
  for (const value of ['=HYPERLINK("http://evil")', '+1234', '-1+2', '@SUM(1)', '  =1', '\t=1']) assert.match(csvCell(value), /^"'/);
  assert.equal(csvCell('a,"b"'), '"a,""b"""');
  const csv = exportCSV([{ url: 'https://example.com/a?b=1,2', phone: '••• 1234', created: 1000, completed: 2000, status: 'complete', notification: { status: 'accepted', delivery: 'delivered' } }], []);
  assert.ok(csv.startsWith('\uFEFF')); assert.match(csv, /Phone \(masked\)/); assert.match(csv, /••• 1234/); assert.match(csv, /NFC card ready/); assert.match(csv, /Delivered/);
  assert.ok(!csv.includes('Code'), 'removed six-digit flow is not exported');
  assert.equal(deliveryLabel({ status: 'failed', errorCode: 30003 }), 'Text failed (30003)');
  assert.equal(deliveryLabel({ status: 'uncertain' }), 'Text pending');
});

test('admin requests use cookie, POST, custom CSRF header, no browser device credential', async () => {
  const { requestAdmin } = await load('transport.js'); let request;
  const snapshot = { now: 100, robots: [], requests: [], settings: {} };
  assert.deepEqual(await requestAdmin({ action: 'assign', station: 'a', token: 'request-token' }, { fetcher: async (url, options) => {
    request = { url, ...options }; return { ok: true, status: 200, json: async () => snapshot };
  } }), snapshot);
  assert.equal(request.url, '/admin/api'); assert.equal(request.method, 'POST'); assert.equal(request.credentials, 'same-origin');
  assert.equal(request.headers['X-Stackchan-Admin'], '1'); assert.equal(request.headers.Authorization, undefined);
  assert.deepEqual(JSON.parse(request.body), { action: 'assign', station: 'a', token: 'request-token' });
});

test('lost mutation replies are not retried and sessions expire explicitly', async () => {
  const { requestAdmin, SessionExpired } = await load('transport.js'); let calls = 0;
  await assert.rejects(requestAdmin({ action: 'assign' }, { fetcher: async () => { calls++; throw new TypeError('Network error'); } }), /may have succeeded/);
  assert.equal(calls, 1);
  await assert.rejects(requestAdmin({ action: 'snapshot' }, { fetcher: async () => ({ status: 401 }) }), SessionExpired);
  await assert.rejects(requestAdmin({ action: 'snapshot' }, { fetcher: async () => ({ ok: true, status: 200, json: async () => ({ now: 100 }) }) }), /incomplete status/);
});

test('dashboard renders user data through text nodes and ships no fixture fallback or code-entry UI', () => {
  const app = fs.readFileSync(path.join(dir, 'app.js'), 'utf8'), html = fs.readFileSync(path.join(dir, 'index.private.html'), 'utf8');
  assert.ok(!/\.innerHTML\s*=|insertAdjacentHTML|document\.write\(/.test(app));
  assert.ok(!/EVENT_DEVICE_TOKEN|Bearer /.test(app));
  assert.ok(!/six.digit|Enter code|default-code/.test(html));
  for (const id of ['robots', 'queue', 'progress', 'action-dialog', 'default-phone', 'default-qr', 'preferred', 'apply-all', 'signout']) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /\/admin\/theme\.js/); assert.match(app, /No robots are available/);
});

test('booth personality has a labeled accessible volume slider, including the mute boundary', () => {
  const html = fs.readFileSync(path.join(dir, 'index.private.html'), 'utf8');
  assert.match(html, /<label[^>]*><input id="default-motion" type="checkbox">Enable head movement<\/label>/);
  assert.match(html, /<label for="default-beep-volume">Beep volume<\/label>/);
  assert.match(html, /<input id="default-beep-volume" type="range" min="0" max="100" step="1"/);
  assert.match(html, /Set to 0% to mute/);
});

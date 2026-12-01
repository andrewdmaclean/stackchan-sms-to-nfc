const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const repo = path.resolve(__dirname, '..');
const phoneDraft = route => `[Twill:${route}]\nKeep the first line so your link reaches this robot.\n\nEnter your website URL: `;
const websitePrompt = 'Paste your website link here:\n';

async function render(info, event = {}, userAgent = 'Android', pairing = true) {
  let received;
  const module = { exports: {} };
  const source = fs.readFileSync(path.join(repo, 'backend/functions/start.js'), 'utf8');
  vm.runInNewContext(source, { exports: module.exports, Runtime: { getFunctions: () => ({ runtime: { path: 'runtime' }, 'pair-auth': { path: 'pair-auth' } }) },
    require: name => name === 'pair-auth' ? { pairingConfigured: () => pairing } : ({ appFor: () => ({ store: { startInfo: async token => { received = token; return info; } } }),
      respond: (status, body, type) => ({ status, body, type, headers: {}, cookies: [], appendHeader(k, v) { this.headers[k] = v; },
        setCookie(key, value, attributes) { this.cookies.push({ key, value, attributes: Array.from(attributes) }); } }),
      failure: () => ({ status: 500, body: 'Internal error.' }) }) });
  const response = await new Promise(resolve => module.exports.handler({ EVENT_TWILIO_NUMBER: '+15555550100' },
    { ...event, request: { headers: { 'user-agent': userAgent } } }, (_, response) => resolve(response)));
  return { ...response, received };
}

function launcher({ flow = 'phone', route = 'ABCDEFGHIJ', draft = '', number = '+15555550100', auto = 'true', ua = 'Android', visible = true,
  storage = new Map(), storageThrows = false, navigateThrows = false } = {}) {
  let click;
  const targets = [], listeners = [];
  const node = { dataset: { flow, draft, number, auto } };
  const button = { addEventListener(name, callback) { if (name === 'click') click = callback; }, href: '' };
  const status = { textContent: '' };
  const document = { visibilityState: visible ? 'visible' : 'hidden', querySelector: id => ({ '#sms-launcher': node, '#open-message': button, '#launch-status': status }[id]),
    addEventListener: (...args) => listeners.push(args) };
  const location = { search: route ? `?r=${route}` : '', set href(value) { if (navigateThrows) throw new Error('No handler'); targets.push(value); } };
  const sessionStorage = { getItem(k) { if (storageThrows) throw new Error('Storage blocked'); return storage.get(k) || null; },
    setItem(k, v) { if (storageThrows) throw new Error('Storage blocked'); storage.set(k, v); } };
  const context = { document, navigator: { userAgent: ua, maxTouchPoints: ua.includes('Macintosh') ? 5 : 0 }, location,
    sessionStorage, Date, URL, setTimeout: fn => { fn(); return 1; } };
  vm.runInNewContext(fs.readFileSync(path.join(repo, 'backend/assets/start/app.js'), 'utf8'), context);
  return { targets, node, button, status, listeners, storage, click: () => click?.({ preventDefault() {} }) };
}

test('selected automatic flow is an SMS launcher with no website form or staff directions', async () => {
  const response = await render({ flow: 'phone', selected: true, available: true, name: '<b>Left side</b>', routing_token: 'ABCDEFGHIJ' }, { r: 'ABCDEFGHIJ' });
  assert.equal(response.status, 200);
  assert.equal(response.received, 'ABCDEFGHIJ');
  assert.match(response.body, /Text your website/);
  assert.match(response.body, /&lt;b&gt;Left side&lt;\/b&gt;/);
  assert.ok(response.body.includes(`href="sms:+15555550100?body=${encodeURIComponent(websitePrompt)}"`));
  assert.ok(response.body.includes(`data-draft="${websitePrompt}"`));
  assert.doesNotMatch(response.body, /ABCDEFGHIJ|\[Twill:|first line/i);
  assert.match(response.body, /Tap the link in our reply/);
  assert.equal(response.cookies.length, 1);
  assert.equal(response.cookies[0].key, 'twill_robot');
  assert.equal(response.cookies[0].value, 'ABCDEFGHIJ');
  for (const attribute of ['Secure', 'HttpOnly', 'SameSite=Lax', 'Path=/pair', 'Max-Age=600']) assert.ok(response.cookies[0].attributes.includes(attribute));
  assert.match(response.body, /data-auto="true"/);
  assert.match(response.body, /Open text message/);
  assert.match(response.body, /press <strong>Send<\/strong>/);
  assert.ok(!/<form|<input|<textarea|\bstaff\b/i.test(response.body));
});

test('Apple and Android fallback links contain only the website prompt and a final newline', async () => {
  const info = { flow: 'phone', selected: true, available: true, name: 'Left side', routing_token: 'ABCDEFGHIJ' };
  for (const [ua, separator] of [['iPhone', '&amp;'], ['iPad', '&amp;'], ['Android', '?']]) {
    const response = await render(info, { r: 'ABCDEFGHIJ' }, ua);
    const href = response.body.match(/id="open-message" class="button" href="([^"]+)"/)[1];
    assert.equal(href, `sms:+15555550100${separator}body=${encodeURIComponent(websitePrompt)}`);
    assert.equal(decodeURIComponent(href.split('body=')[1]), websitePrompt);
  }
});

test('a service without pairing configured retains existing phone routing', async () => {
  const response = await render({ flow: 'phone', selected: true, available: true, name: 'Left side', routing_token: 'ABCDEFGHIJ' },
    { r: 'ABCDEFGHIJ' }, 'Android', false);
  assert.equal(response.cookies.length, 0);
  assert.ok(response.body.includes(`href="sms:+15555550100?body=${encodeURIComponent(phoneDraft('ABCDEFGHIJ'))}"`));
});

test('generic automatic start asks visitors to choose a robot without sending an unassigned text', async () => {
  const response = await render({ flow: 'phone', selected: false, available: true, name: 'this robot' });
  assert.equal(response.status, 200);
  assert.equal(response.received, undefined);
  assert.match(response.body, /Choose a free robot/);
  assert.equal(response.cookies.length, 0);
  assert.ok(!/id="sms-launcher"|id="open-message"|\bstaff\b/i.test(response.body));
});

test('camera and staff start pages explain only their configured normal path', async () => {
  const qr = await render({ flow: 'qr', selected: false, available: true, name: 'this robot' });
  assert.match(qr.body, /Scan reply QR/);
  assert.match(qr.body, /QR picture/);
  assert.match(qr.body, /data-flow="qr"/);
  assert.ok(!/\bstaff\b/i.test(qr.body));
  const staff = await render({ flow: 'staff', selected: false, available: true, name: 'this robot' });
  assert.match(staff.body, /show the reply to staff/i);
  assert.match(staff.body, /data-flow="staff"/);
  assert.ok(!staff.body.includes('Scan reply QR'));
});

test('a valid robot link can select camera or staff flow without adding an automatic routing marker', async () => {
  for (const flow of ['qr', 'staff']) {
    const response = await render({ flow, selected: true, available: true, name: 'Left side' }, { r: 'ABCDEFGHIJ' });
    assert.equal(response.status, 200);
    assert.match(response.body, new RegExp(`data-flow="${flow}"`));
    assert.equal(response.cookies.length, 0);
    assert.match(response.body, /href="sms:\+15555550100"/);
    assert.doesNotMatch(response.body, /\[Twill:|data-draft|body=/);
  }
});

test('unavailable or malformed selected robot never launches another route', async () => {
  const response = await render({ flow: 'phone', selected: true, available: false, name: 'this robot' }, { r: 'invalid' });
  assert.equal(response.received, '');
  assert.match(response.body, /This robot is unavailable/);
  assert.ok(!/id="sms-launcher"|id="open-message"/.test(response.body));
  assert.match(response.body, /another free robot/);
  assert.match(response.body, /staff/i);
  assert.equal(response.cookies.length, 0);
});

test('phone flow opens the code-free prompt on iPhone, iPad and Android', () => {
  for (const [ua, separator] of [['iPhone', '&'], ['iPad', '&'], ['Macintosh', '&'], ['Android', '?']]) {
    const app = launcher({ ua, draft: websitePrompt });
    const href = `sms:+15555550100${separator}body=${encodeURIComponent(websitePrompt)}`;
    assert.deepEqual(app.targets, [href]);
    assert.equal(app.button.href, href);
    assert.ok(!/is ready|has opened|was sent/i.test(app.status.textContent));
    app.click();
    assert.deepEqual(app.targets, [href, href], 'the explicit fallback works after an automatic attempt');
  }
});

test('legacy unconfigured service retains the platform-specific draft syntax', () => {
  for (const [ua, separator] of [['iPhone', '&'], ['Android', '?']]) {
    const draft = phoneDraft('ABCDEFGHIJ');
    assert.deepEqual(launcher({ ua, draft }).targets, [`sms:+15555550100${separator}body=${encodeURIComponent(draft)}`]);
  }
});

test('camera and staff modes open a blank SMS draft without a robot marker', () => {
  for (const flow of ['qr', 'staff']) {
    const app = launcher({ flow, route: '' });
    assert.deepEqual(app.targets, ['sms:+15555550100']);
  }
});

test('automatic launch is not repeated on reload or visibility changes', () => {
  const storage = new Map();
  assert.equal(launcher({ storage }).targets.length, 1);
  const reloaded = launcher({ storage });
  assert.equal(reloaded.targets.length, 0);
  reloaded.click();
  assert.equal(reloaded.targets.length, 1);
  assert.equal(reloaded.listeners.length, 0, 'returning from Messages must not trigger another automatic launch');
  assert.equal(launcher({ storage, route: 'different1' }).targets.length, 1, 'choosing another robot is a fresh launch');
});

test('hidden pages and desktop browsers wait for an explicit action', () => {
  for (const options of [{ visible: false }, { ua: 'Mozilla Macintosh desktop', route: 'ABCDEFGHIJ' }]) {
    const app = launcher(options.ua ? { ...options, ua: 'Linux desktop' } : options);
    assert.equal(app.targets.length, 0);
    app.click();
    assert.equal(app.targets.length, 1);
  }
});

test('invalid launcher metadata fails closed and disabled auto-launch still allows manual opening', () => {
  for (const options of [{ number: 'bad' }, { flow: 'unknown' }]) {
    const app = launcher(options); app.click(); assert.equal(app.targets.length, 0);
  }
  const app = launcher({ auto: 'false' });
  assert.equal(app.targets.length, 0); app.click(); assert.equal(app.targets.length, 1);
});

test('blocked browser storage or native navigation does not break the manual fallback', () => {
  const app = launcher({ storageThrows: true });
  assert.equal(app.targets.length, 1); app.click(); assert.equal(app.targets.length, 2);
  const blocked = launcher({ navigateThrows: true });
  assert.equal(blocked.targets.length, 0);
  assert.doesNotThrow(() => blocked.click());
  assert.match(blocked.status.textContent, /tap|open|messaging/i);
});

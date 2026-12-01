const {test} = require('node:test');
const assert = require('node:assert/strict');
const {Store} = require('../backend/store.cjs');
const {createFunctions} = require('../backend/handlers.cjs');
const {makePairToken, readPairToken, makeShortPairToken, resolvePairToken} = require('../backend/functions/pair-auth.private.js');

const context = {DOMAIN_NAME: 'event.example', EVENT_PAIR_SECRET: 'test-pair-auth-secret-long-enough'};
const baseURL = 'https://' + context.DOMAIN_NAME;
const timestamp = 1796083200000;
const now = () => timestamp;

test('a private pairing capability binds its request, expiration, host, and server secret', () => {
  const request = {token: 'Abc_12-def', created: timestamp, expires: timestamp + 86400000};
  const code = makePairToken(context, request, timestamp);
  assert.match(code, /^[A-Za-z0-9_.-]+$/);
  assert.equal(readPairToken(context, code, timestamp), request.token);
  assert.equal(makePairToken(context, request, timestamp + 1000), code);
  assert.equal(readPairToken(context, 'ZZZZZZZZZZ' + code.slice(10), timestamp), undefined);
  assert.equal(readPairToken(context, code.replace(/\d{10}/, '1999999999'), timestamp), undefined);
  assert.equal(readPairToken({...context, DOMAIN_NAME: 'other.example'}, code, timestamp), undefined);
  assert.equal(readPairToken({...context, EVENT_PAIR_SECRET: 'another-pair-test-secret-long-enough'}, code, timestamp), undefined);
  assert.equal(readPairToken(context, [code], timestamp), undefined);
  assert.equal(readPairToken(context, code + '.', timestamp), undefined);
  assert.equal(readPairToken(context, code, timestamp + 30 * 60000), undefined);
  assert.equal(makePairToken(context, request, timestamp + 30 * 60000), undefined);
  assert.equal(makePairToken({}, request, timestamp), undefined);
  const short = makePairToken(context, {...request, expires: timestamp + 5000}, timestamp);
  assert.equal(readPairToken(context, short, timestamp + 5000), undefined);
});

function fixture() {
  const store = new Store({now});
  const pairingURL = async item => {
    const code = await makeShortPairToken(context, store.claims, item, timestamp);
    return code && baseURL + '/pair?p=' + code;
  };
  return {store, functions: createFunctions({store, baseURL, pairingURL, qrImageURL: () => baseURL + '/qr-image'})};
}

test('a bare URL in automatic mode receives a private link for its saved request and holds no robot yet', async () => {
  const {store, functions} = fixture();
  const input = {MessageSid: 'SM_paired_url', From: '+15555550101', Body: 'example.com/page?ref=booth'};
  const robot = await store.heartbeat({station: 'left', state: 'idle', version: 'test'});
  const reply = await functions.sms(input);
  const code = reply.body.match(/https:\/\/event\.example\/pair\?p=([A-Za-z0-9_-]{16})<\/Message>/)?.[1];
  assert.equal(await resolvePairToken(context, store.claims, code, timestamp), reply.ticket.token);
  assert.match(reply.body, /Your website is saved\. Tap the link below to confirm your robot\.\n/);
  assert.doesNotMatch(reply.body, /<Media>|\[Twill:|robot code|example\.com\/page/);
  const item = await store.get(reply.ticket.token);
  assert.equal(item.url, 'https://example.com/page?ref=booth');
  assert.equal(item.status, 'pending');
  assert.equal((await store.routeInfo(robot.routing_token)).available, true);
  assert.equal((await functions.sms(input)).body, reply.body);
});

test('a split SMS draft only replies to the website, in either order', async () => {
  for (const body of ['Paste your website link here:\r\n',
    '[Twill:abcdefghij]\r\nKeep the first line so your link reaches this robot.\r\n\r\nEnter your website URL: ']) {
    for (const guideFirst of [true, false]) {
      const {store, functions} = fixture();
      const from = '+15555550101';
      const guide = {MessageSid: 'SM_only_guide', From: from, Body: body};
      const website = {MessageSid: 'SM_actual_website', From: from, Body: 'example.com/visitor'};
      const events = guideFirst ? [guide, website] : [website, guide];
      for (const event of events) {
        const reply = await functions.sms(event);
        if (event === guide) assert.equal(reply.body, '<Response/>');
        else assert.match(reply.body, /Tap the link below to confirm your robot/);
      }
      assert.equal((await store.snapshot()).requests.length, 1);
    }
  }
});

test('visitor-entered invalid text still gets a correction', async () => {
  const {store, functions} = fixture();
  const invalid = {MessageSid: 'SM_invalid_website', From: '+15555550101', Body: 'Paste your website link here:\nI want to use my home page'};
  assert.match((await functions.sms(invalid)).body, /doesn&apos;t look like a website address/);
  assert.equal((await store.snapshot()).requests.length, 0);
});

test('a delayed webhook retry cannot resend a paired link after withdrawal', async () => {
  const {store, functions} = fixture();
  const input = {MessageSid: 'SM_withdrawn_pair', From: '+15555550101', Body: 'example.com'};
  await store.heartbeat({station: 'left', state: 'idle', version: 'test'});
  const {ticket} = await functions.sms(input);
  await store.pair(ticket.token, 'left');
  const item = await store.get(ticket.token);
  await store.release(item.token, {station: 'left', leaseId: item.leaseId});
  assert.equal((await functions.sms(input)).body, '<Response/>');
  await store.admin({action: 'settings', settings: {preferred: 'qr', options: {phone: true, qr: true}, messageIntro: ''}});
  assert.equal((await functions.sms(input)).body, '<Response/>');
  assert.match((await functions.sms({...input, MessageSid: 'SM_new_qr_visit'})).body, /<Media>/);
});

test('explicit staff and reply QR modes and in-flight legacy SMS drafts keep their existing behavior', async () => {
  const {store, functions} = fixture();
  await store.admin({action: 'settings', settings: {preferred:'staff', options:{qr:true, phone:true}, messageIntro:''}});
  const first = {MessageSid: 'SM_staff_pair_test', From: '+15555550101', Body:'example.com'};
  const staff = await functions.sms(first);
  assert.match(staff.body, /Show this text to staff/);
  assert.doesNotMatch(staff.body, /\/pair\?p=|<Media>/);
  await store.admin({action: 'settings', settings: {preferred:'qr', options:{qr:true, phone:true}, messageIntro:''}});
  const camera = await functions.sms({...first, MessageSid:'SM_qr_pair_test'});
  assert.match(camera.body, /<Media>/);
  assert.doesNotMatch(camera.body, /\/pair\?p=/);
  await store.admin({action: 'settings', settings: {preferred:'phone', options:{qr:true, phone:true}, messageIntro:''}});
  const beat = await store.heartbeat({station:'west', state:'idle', version:'test'});
  const legacy = await functions.sms({...first, MessageSid:'SM_legacy_pair_test', Body:`[Twill:${beat.routing_token}] https://example.com`});
  assert.match(legacy.body, /Your link is going to Robot 1/);
  assert.doesNotMatch(legacy.body, /\/pair\?p=|<Media>/);
  assert.equal((await store.get(legacy.ticket.token)).station, 'west');
});

// Twilio Functions adapter for the shared event handlers: live Sync, device bearer auth, HTTP responses.
// store.private.js and event.private.js are copies of backend/store.cjs and handlers.cjs (made by deploy.sh).
const crypto = require('crypto');
const { Store, EventError } = require(Runtime.getFunctions()['store'].path);
const { createFunctions, ticketPage, claimQR, completionText } = require(Runtime.getFunctions()['event'].path);
const { makeShortPairToken, pairingConfigured } = require(Runtime.getFunctions()['pair-auth'].path);

function appFor(context) {
  const client = context.getTwilioClient();
  const store = new Store({ sync: client.sync.v1.services(context.SYNC_SERVICE_SID), timeZone: context.EVENT_TIMEZONE || undefined });
  const baseURL = `https://${context.DOMAIN_NAME}`;
  const senderFor = item => {
    const whatsapp = item.from.startsWith('whatsapp:');
    const whatsappNumber = (context.EVENT_WHATSAPP_NUMBER || '').replace(/^whatsapp:/, '');
    return whatsapp ? (whatsappNumber && `whatsapp:${whatsappNumber}`) : context.EVENT_TWILIO_NUMBER;
  };
  // A persisted outbox owns retries. Never swallow an API failure and tell the robot its receipt is saved.
  const notify = async (item, attempt) => {
    if (context.EVENT_THANK_YOU_SMS === 'off' ||
        (item.from.startsWith('whatsapp:') && Date.now() - item.created >= 24 * 3600 * 1000)) return { skipped: true };
    const from = senderFor(item);
    if (!from) throw Object.assign(new Error('Completion sender is not configured.'), { status: 400 });
    const sent = await client.messages.create({ from, to: item.from, body: completionText(item),
      statusCallback: `${baseURL}/message-status?t=${encodeURIComponent(item.token)}&a=${encodeURIComponent(attempt)}` });
    return { sid: sent?.sid, status: sent?.status || 'queued' };
  };
  const reconcile = async item => {
    const messages = await client.messages.list({ from: senderFor(item), to: item.from, limit: 100 });
    const body = completionText(item);
    const earliest = Math.min(...item.notification.history.map(h => h.started)) - 5000;
    const legacyBody = `Your card is ready! Hold it near the top or back of your phone to open ${item.url}\nCard #${item.card} today. Thanks for visiting!\n- Twill`;
    const found = messages.find(message => message.from === senderFor(item) && message.to === item.from &&
      (message.body === body || (item.notification.legacy && message.body === legacyBody)) &&
      new Date(message.dateCreated).getTime() >= earliest);
    if (found) return { sid: found.sid, status: found.status };
    // A full page might hide our attempt: absence is only established when the filtered history is complete.
    return { inconclusive: messages.length >= 100 };
  };
  const qrImageURL = (token, event) => context.EVENT_MMS === 'off' && !event.From.startsWith('whatsapp:')
    ? undefined : `${baseURL}/qr?t=${token}`;
  const pairingURL = pairingConfigured(context) ? async item => {
    const code = await makeShortPairToken(context, store.claims, item);
    return code && `${baseURL}/pair?p=${code}`;
  } : undefined;
  return { store, senderFor, functions: createFunctions({ store, baseURL, qrImageURL, pairingURL, notify, reconcile }) };
}
function respond(status, body, type = 'application/json', referrerPolicy = 'no-referrer') {
  const response = new Twilio.Response();
  response.setStatusCode(status);
  response.appendHeader('Content-Type', type);
  response.appendHeader('Cache-Control', 'no-store');
  response.appendHeader('Referrer-Policy', referrerPolicy);
  response.appendHeader('X-Content-Type-Options', 'nosniff');
  response.setBody(body); // Twilio serializes objects itself when the type is JSON.
  return response;
}
// Store errors carry their own HTTP status; anything else (including Sync failures) is internal.
function failure(error, type = 'application/json') {
  if (error instanceof EventError) return respond(error.status, type === 'application/json' ? { error: error.message } : error.message, type);
  console.error(error);
  return respond(500, type === 'application/json' ? { error: 'Internal error.' } : 'Internal error.', type);
}
function authorized(context, event) {
  const secret = context.EVENT_DEVICE_TOKEN;
  const expected = Buffer.from(`Bearer ${secret || ''}`), actual = Buffer.from(String(event.request?.headers?.authorization || ''));
  return Boolean(secret) && expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}
function welcomeMatrix(context, routingToken) {
  const QRCode = require('qrcode');
  const create = url => {
    // qr=1 classifies tracked scans. The r parameter identifies the robot's visit.
    url.searchParams.set('qr', '1');
    url.searchParams.set('r', routingToken);
    return QRCode.create(url.href, { errorCorrectionLevel: 'M' }).modules;
  };
  if (context.EVENT_WELCOME_URL) {
    try {
      const url = new URL(context.EVENT_WELCOME_URL);
      if (url.protocol === 'https:' && !url.username && !url.password) {
        const qr = create(url);
        if (qr.size <= 41) return qr; // Keep the code within the robot's display limit.
      }
    } catch {} // A bad tracking URL should not prevent the robot from checking in.
  }
  return create(new URL(`https://${context.DOMAIN_NAME}/start`));
}
// Robot endpoints: POST JSON with the shared device bearer token.
function deviceHandler(name) {
  return async (context, event, callback) => {
    if (!authorized(context, event)) return callback(null, respond(401, { error: 'Unauthorized.' }));
    try {
      const { functions } = appFor(context);
      const input = name === 'claim' ? { token: event.token, station: event.station, lease_id: event.lease_id }
        : name === 'heartbeat' ? { station: event.station, version: event.version, state: event.state,
            token: event.token, lease_id: event.lease_id, battery_percent: event.battery_percent }
        : name === 'release' ? { token: event.token, station: event.station, lease_id: event.lease_id, recovery: event.recovery === true }
        : { token: event.token, station: event.station, lease_id: event.lease_id, uid: event.uid,
            verified: event.verified === true || event.verified === 'true' };
      const result = await functions[name](input);
      if (name === 'heartbeat' && result.body.routing_token) {
        const qr = welcomeMatrix(context, result.body.routing_token);
        const rows = [];
        for (let y = 0; y < qr.size; y++) {
          let row = '';
          for (let x = 0; x < qr.size; x += 4) {
            let nibble = 0;
            for (let bit = 0; bit < 4; bit++) if (x + bit < qr.size && qr.get(y, x + bit)) nibble |= 1 << (3 - bit);
            row += nibble.toString(16);
          }
          rows.push(row);
        }
        result.body.welcome_qr = { size: qr.size, rows };
      }
      return callback(null, respond(result.status, result.body));
    } catch (error) { return callback(null, failure(error)); }
  };
}
// Staff sessions for the hosted install tools: "<expires>.<HMAC>" in an HttpOnly cookie, keyed by the device token
// and bound to the staff password, so changing either one signs everyone out. No password configured: no sessions.
const STAFF_COOKIE = 'stackchan_staff', STAFF_SESSION_MS = 12 * 3600 * 1000;
const equal = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const sessionMAC = (context, expires) =>
  crypto.createHmac('sha256', context.EVENT_DEVICE_TOKEN).update(`staff:${expires}:${context.EVENT_STAFF_PASSWORD}`).digest('base64url');
const staffConfigured = context => Boolean(context.EVENT_STAFF_PASSWORD && context.EVENT_DEVICE_TOKEN);
// Spaces around a pasted password (common when copying from a terminal) are ignored.
const staffPassword = (context, password) => staffConfigured(context) && equal(String(password ?? '').trim(), context.EVENT_STAFF_PASSWORD);
function staffSession(context, event, now = Date.now()) {
  const [expires, mac] = String(event.request?.cookies?.[STAFF_COOKIE] || '').split('.');
  return staffConfigured(context) && Number(expires) > now && equal(mac ?? '', sessionMAC(context, expires));
}
function startStaffSession(context, response, now = Date.now()) {
  const expires = now + STAFF_SESSION_MS;
  response.setCookie(STAFF_COOKIE, `${expires}.${sessionMAC(context, expires)}`,
    ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/', `Max-Age=${STAFF_SESSION_MS / 1000}`]);
  return response;
}
module.exports = { appFor, respond, failure, deviceHandler, ticketPage, claimQR, staffPassword, staffSession, startStaffSession, STAFF_COOKIE };

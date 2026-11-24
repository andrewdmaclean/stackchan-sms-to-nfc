// Twilio Functions adapter for the shared event handlers: live Sync, device bearer auth, HTTP responses.
// store.private.js and event.private.js are copies of backend/store.cjs and handlers.cjs (made by deploy.sh).
const crypto = require('crypto');
const { Store, EventError } = require(Runtime.getFunctions()['store'].path);
const { createFunctions, ticketPage, claimQR } = require(Runtime.getFunctions()['event'].path);

function appFor(context) {
  const client = context.getTwilioClient();
  const store = new Store({ sync: client.sync.v1.services(context.SYNC_SERVICE_SID), timeZone: context.EVENT_TIMEZONE || undefined });
  const baseURL = `https://${context.DOMAIN_NAME}`;
  // Thank the guest once their card is written. A failed text never fails the robot's completion.
  const notify = async item => {
    if (context.EVENT_THANK_YOU_SMS === 'off') return;
    const whatsapp = item.from.startsWith('whatsapp:');
    // Late offline receipts must not attempt a free-form WhatsApp message outside the reply window.
    if (whatsapp && Date.now() - item.created >= 24 * 3600 * 1000) return;
    const whatsappNumber = (context.EVENT_WHATSAPP_NUMBER || '').replace(/^whatsapp:/, '');
    const from = whatsapp ? (whatsappNumber && `whatsapp:${whatsappNumber}`) : context.EVENT_TWILIO_NUMBER;
    if (!from) return;
    try {
      await client.messages.create({ from, to: item.from,
        body: `Your card is ready! Hold it near the top or back of your phone to open ${item.url}\nCard #${item.card} today. Thanks for visiting!\n- Twill` });
    } catch (error) { console.error(error); }
  };
  const qrImageURL = (token, event) => context.EVENT_MMS === 'off' && !event.From.startsWith('whatsapp:')
    ? undefined : `${baseURL}/qr?t=${token}`;
  return { store, functions: createFunctions({ store, baseURL, qrImageURL, notify }) };
}
function respond(status, body, type = 'application/json') {
  const response = new Twilio.Response();
  response.setStatusCode(status);
  response.appendHeader('Content-Type', type);
  response.appendHeader('Cache-Control', 'no-store');
  response.appendHeader('Referrer-Policy', 'no-referrer');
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
// Robot endpoints: POST JSON with the shared device bearer token.
function deviceHandler(name) {
  return async (context, event, callback) => {
    if (!authorized(context, event)) return callback(null, respond(401, { error: 'Unauthorized.' }));
    try {
      const { functions } = appFor(context);
      const input = name === 'claim' ? { token: event.token, station: event.station }
        : { token: event.token, station: event.station, lease_id: event.lease_id, uid: event.uid,
            verified: event.verified === true || event.verified === 'true' };
      const result = await functions[name](input);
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
module.exports = { appFor, respond, failure, deviceHandler, ticketPage, claimQR, staffPassword, staffSession, startStaffSession };

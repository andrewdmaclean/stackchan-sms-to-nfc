// The tracked welcome link opens an SMS draft. Only the visitor pressing Send creates a request.
const { appFor, respond, failure } = require(Runtime.getFunctions()['runtime'].path);
const { pairingConfigured } = require(Runtime.getFunctions()['pair-auth'].path);
const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function messageLink(number, draft, userAgent) {
  if (!draft) return `sms:${number}`;
  const separator = /iPad|iPhone|iPod/.test(userAgent) ? '&' : '?';
  return `sms:${number}${separator}body=${encodeURIComponent(draft)}`;
}

function contentFor(info, pairing) {
  if (!info.available) return {
    heading: 'This robot is unavailable.',
    body: '<p>Scan the QR on another free robot, or ask staff for help.</p><p>If you already sent your website, show staff the reply.</p>',
  };
  if (info.flow === 'phone' && !info.selected) return {
    heading: 'Choose a robot<br>to start.',
    body: '<ol><li>Choose a free robot.</li><li>Scan the QR on its screen with your phone.</li><li>Text the website address you want on your NFC card.</li></ol>',
  };
  if (info.flow === 'phone' && pairing) return {
    heading: 'Text your website.',
    body: `<p class="robot-name">Your robot: <strong>${escape(info.name)}</strong></p><ol><li>Type or paste your website link into the draft, then press <strong>Send</strong>.</li><li>Tap the link in our reply to confirm which robot gets your website.</li><li>Wait for the robot to ask for your NFC card.</li></ol>`,
  };
  if (info.flow === 'phone') return {
    heading: 'Text your website.',
    body: `<p class="robot-name">Your robot: <strong>${escape(info.name)}</strong></p><ol><li>Add your website URL on the last line, then press <strong>Send</strong>.</li><li>Watch <strong>${escape(info.name)}</strong>. Place your NFC card flat on top of its head only when it asks.</li></ol><p class="note">Keep the first line so your text reaches this robot.</p>`,
  };
  if (info.flow === 'qr') return {
    heading: 'Text your website.',
    body: '<p class="intro">Then show the QR in our reply to a free robot.</p><ol><li>Text the website address your NFC card should open, then press <strong>Send</strong>.</li><li>Open the <strong>QR picture</strong> attached to our reply.</li><li>On a free robot, tap <strong>Scan reply QR</strong> and show that picture to its camera.</li></ol>',
  };
  return {
    heading: 'Text your website.',
    body: '<p class="intro">Then show the reply to staff.</p><ol><li>Text the website address your NFC card should open, then press <strong>Send</strong>.</li><li>Show the reply to staff. They will choose an available robot for you.</li><li>Wait for that robot to ask for your NFC card.</li></ol>',
  };
}

exports.handler = async (context, event, callback) => {
  try {
    // Preserve the difference between no selected robot and a malformed/old selected link.
    const token = event.r === undefined ? undefined
      : typeof event.r === 'string' && /^[A-Za-z0-9_-]{10}$/.test(event.r) ? event.r : '';
    const info = await appFor(context).store.startInfo(token);
    if (!info || !['phone', 'qr', 'staff'].includes(info.flow) || typeof info.selected !== 'boolean' || typeof info.available !== 'boolean')
      throw new Error('Start instructions are unavailable');
    const number = String(context.EVENT_TWILIO_NUMBER || '');
    if (!/^\+[1-9]\d{6,14}$/.test(number)) throw new Error('SMS sender is not configured');
    const route = info.flow === 'phone' && info.available && info.selected ? info.routing_token : '';
    if (info.flow === 'phone' && info.available && info.selected && !/^[A-Za-z0-9_-]{10}$/.test(route || ''))
      throw new Error('Selected robot is unavailable');
    const launch = info.available && (info.flow !== 'phone' || info.selected);
    const pairing = Boolean(route && pairingConfigured(context));
    const content = contentFor(info, pairing);
    const draft = pairing ? 'Paste your website link here:\n'
      : route ? `[Twill:${route}]\nKeep the first line so your link reaches this robot.\n\nEnter your website URL: ` : '';
    const href = messageLink(number, draft, String(event.request?.headers?.['user-agent'] || ''));
    const draftAttribute = draft ? ` data-draft="${escape(draft)}"` : '';
    const action = launch ? `<section id="sms-launcher" data-number="${escape(number)}"${draftAttribute} data-flow="${info.flow}" data-auto="true"><p id="launch-status" class="launch-help" role="status">Tap below if your messaging app stays closed.</p><a id="open-message" class="button" href="${escape(href)}">Open text message</a><p class="note">You must press Send in your messaging app. Message and data rates may apply.</p></section>` : '';
    const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Make your NFC card · Twill</title><link rel="stylesheet" href="/start/app.css"><script src="/start/app.js?v=3" defer></script></head><body><main><div class="brand">TWILIO <span>/ TWILL</span></div><h1>${content.heading}</h1>${content.body}${action}<footer>Place your NFC card on the robot’s head only when it asks.</footer></main></body></html>`;
    const response = respond(200, body, 'text/html; charset=utf-8');
    response.appendHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'");
    if (pairing) response.setCookie('twill_robot', route, ['Secure', 'HttpOnly', 'SameSite=Lax', 'Path=/pair', 'Max-Age=600']);
    callback(null, response);
  } catch (error) { callback(null, failure(error, 'text/plain')); }
};

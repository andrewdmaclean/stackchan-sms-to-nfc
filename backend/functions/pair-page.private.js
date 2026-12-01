const { respond } = require(Runtime.getFunctions()['runtime'].path);
const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const colorLabels = { blue: 'Blue', red: 'Red', green: 'Green', yellow: 'Yellow' };

function page(status, title, content, allowedMethod) {
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Make your NFC card · Twill</title><link rel="stylesheet" href="/start/app.css"></head><body><main class="pair-page"><div class="brand">TWILIO <span>/ TWILL</span></div><h1>${title}</h1>${content}</main></body></html>`;
  const response = respond(status, body, 'text/html; charset=utf-8', 'strict-origin');
  response.appendHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  response.appendHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  if (allowedMethod) response.appendHeader('Allow', allowedMethod);
  return response;
}

function pairError(status) {
  if (status === 404 || status === 410) return page(410, 'This link has expired.', '<p>Text your website again to start a new visit.</p>');
  if (status === 405) return page(405, 'Open your text reply.', '<p>Use the link in our reply to choose a robot.</p>', 'POST');
  if ([400, 403, 415].includes(status)) return page(status, 'Open your text reply.', '<p>Use the link in our reply to choose a robot.</p>');
  return page(503, 'Could not connect.', '<p>Open the link in our reply to try again, or ask staff for help.</p>');
}

function rememberedRobot(event) {
  const cookie = event.request?.cookies?.twill_robot;
  return typeof cookie === 'string' && /^[A-Za-z0-9_-]{10}$/.test(cookie) ? cookie : undefined;
}

function activeVisitPage(name, code) {
  return page(409, 'You already have a robot.', `<p class="intro">Go back to <strong>${escape(name)}</strong>.</p><p>If it is writing, wait for it to finish. To switch before it starts writing, tap <strong>Back</strong> on that robot and confirm cancellation.</p><p><a class="button" href="/pair?p=${encodeURIComponent(code)}" rel="noreferrer">Choose again</a></p>`);
}

function colorBadge(color) {
  return Object.hasOwn(colorLabels, color) ? `<span class="robot-color robot-color-${color}">${colorLabels[color]}</span>` : '';
}

function robotForm(robots, code) {
  return `<form class="robot-options" action="/pair/confirm" method="post"><input type="hidden" name="p" value="${escape(code)}">${robots.map(robot =>
    `<button class="robot-option" type="submit" name="station" value="${escape(robot.station)}"><span>Send to <strong>${escape(robot.name)}</strong></span>${colorBadge(robot.color)}</button>`,
  ).join('')}</form>`;
}

function pairPage(info, code, token, status = 200) {
  const fallback = info.qrFallback ? `<p class="pair-fallback"><a href="/ticket?t=${encodeURIComponent(token)}" rel="noreferrer">Use a reply QR instead</a></p>` : '';
  if (info.status === 'reserved') {
    const robot = info.robot ? `<strong>${escape(info.robot.name)}</strong> ${colorBadge(info.robot.color)}` : 'your robot';
    return page(200, 'Website sent to your robot.', `<p class="intro">Look at ${robot}.</p><p>When it asks, lay your NFC card flat on top of its head.</p>`);
  }
  if (info.status === 'complete') return page(200, 'Your NFC card is ready.', '<p>Take your NFC card and hold it near your phone to open your website.</p>');
  if (info.status === 'canceled') return page(200, 'This visit has ended.', '<p>Text your website again to start a new visit.</p>');
  if (info.status === 'disabled') return page(200, 'Choose how to continue.', `<p>Ask staff for help sending your website to a robot.</p>${fallback}`);
  if (info.status !== 'pending') return pairError(503);

  const noLongerFree = status === 409 ? '<p class="pair-notice" role="status">Your selection is no longer available. Choose another robot, or ask staff if you already started a visit.</p>' : '';
  if (!info.robots.length) return page(status, 'All robots are busy or unavailable.', `${noLongerFree}<p>Wait for a robot to free up, or ask staff for help.</p><p><a class="button" href="/pair?p=${encodeURIComponent(code)}" rel="noreferrer">Check again</a></p>${fallback}`);

  const preferred = info.robots.find(robot => robot.station === info.preferredStation);
  if (preferred) {
    const others = info.robots.filter(robot => robot !== preferred);
    const change = others.length ? `<details class="more-robots"><summary>Choose another robot</summary>${robotForm(others, code)}</details>` : '';
    return page(status, 'Confirm your robot.', `${noLongerFree}<p class="intro">Match the name below to the name on the robot’s screen.</p>${robotForm([preferred], code)}${change}${fallback}`);
  }
  return page(status, 'Choose a free robot.', `${noLongerFree}<p class="intro">Pick a robot by matching the name on its screen.</p>${robotForm(info.robots, code)}${fallback}`);
}

module.exports = { pairPage, pairError, rememberedRobot, activeVisitPage };

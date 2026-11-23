// GET/POST /install: staff sign-in for the hosted StackChan tools, then links to each step. The tools themselves are
// public assets; only the built MOD (it holds the device token) needs the session (mod-gallery/.../sms-to-nfc.xsa).
const { respond, staffPassword, staffSession, startStaffSession } = require(Runtime.getFunctions()['runtime'].path);
const MOD = 'mod-gallery/index.html?mod=local.stackchan.sms-to-nfc';
const page = body => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Set up Twill</title><style>body{margin:0;padding:24px 16px;background:#fff;color:#000d25;font:18px system-ui}main{max-width:34rem;margin:auto}h1{color:#ef223a}ol{padding-left:1.4em}li{margin:14px 0}a{color:#000d25;font-weight:600}input,button{font:inherit;padding:10px 12px;border-radius:6px;border:1px solid #000d25}button{background:#ef223a;color:#fff;border-color:#ef223a}.error{color:#ef223a}small{color:#555}</style><main><h1>Set up Twill</h1>${body}</main></html>`;
const signIn = error => page(`<form method="post" action="install"><p><label>Staff password<br><input type="password" name="password" autocomplete="current-password" required autofocus></label></p>${error ? '<p class="error">That password is not right.</p>' : ''}<p><button>Sign in</button></p></form><p><small>The password is EVENT_STAFF_PASSWORD in .deploy/event/.env on the computer that deployed.</small></p>`);
const steps = page(`<p>Use Google Chrome on a computer, with Twill plugged in over a USB-C <b>data</b> cable.</p><ol>
<li><a href="flash/index.html">Install StackChan firmware</a> (first time only; choose <b>M5StackChan CoreS3</b>). This erases the robot's settings.</li>
<li><a href="preference/index.html">Set Twill's Wi-Fi</a>. At an event, use a phone hotspot you control.</li>
<li><a href="${MOD}">Install Twill's software</a> and choose <b>Write to device</b>.</li>
</ol><p><small>Also here: the <a href="editor/index.html">MOD editor</a> and the <a href="simulator/index.html">simulator</a>. This sign-in lasts 12 hours.</small></p>`);
const html = (status, body) => {
  const response = respond(status, body, 'text/html; charset=utf-8');
  response.appendHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
  return response;
};
exports.handler = (context, event, callback) => {
  if (event.password !== undefined) {
    if (!staffPassword(context, event.password)) return callback(null, html(401, signIn(true)));
    const response = startStaffSession(context, respond(303, '', 'text/plain; charset=utf-8'));
    response.appendHeader('Location', 'install');
    return callback(null, response);
  }
  return callback(null, staffSession(context, event) ? html(200, steps) : html(200, signIn(false)));
};

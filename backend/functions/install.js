// GET/POST /install: staff sign-in, then a page that installs Twill's software (the built MOD) over USB. The page's
// scripts are public assets (assets/install/); the MOD holds the device token, so /install/mod needs the session.
// Firmware and Wi-Fi are set with the official StackChan tools.
const { respond, staffPassword, staffSession, startStaffSession } = require(Runtime.getFunctions()['runtime'].path);
const { loginBudget, sameOrigin } = require(Runtime.getFunctions()['staff-auth'].path);
// What StackChan community v2.0.1 firmware reports; scripts/vendor/stackchan (the MOD builder) is the same version.
const FIRMWARE = '10.0.2+stackchan.2';
const TOOLS = 'https://stack-chan.github.io/stack-chan/web';
const page = (body, attributes = '') => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Set up Twill</title><style>body{margin:0;padding:24px 16px;background:#fff;color:#000d25;font:18px system-ui}main{max-width:36rem;margin:auto}h1{color:#ef223a}ol{padding-left:1.4em}li{margin:16px 0}a{color:#000d25;font-weight:600}input,button{font:inherit;padding:10px 14px;border-radius:6px;border:1px solid #000d25}button{background:#ef223a;color:#fff;border-color:#ef223a;cursor:pointer}button:disabled{opacity:.5}button.quiet{background:#fff;color:#000d25;border-color:#000d25}.error{color:#ef223a}small{color:#555}progress{width:100%}pre{white-space:pre-wrap;font-size:12px;max-height:12rem;overflow:auto;background:#f4f4f4;padding:8px}</style><body${attributes}><main><h1>Set up Twill</h1>${body}</main></body></html>`;
const signIn = error => page(`<form method="post" action="install"><p><label>Staff password<br><input type="password" name="password" autocomplete="current-password" required autofocus></label></p>${error ? '<p class="error">That password is not right. Copy only the part after <code>EVENT_STAFF_PASSWORD=</code>.</p>' : ''}<p><button>Sign in</button></p></form><p><small>The password is EVENT_STAFF_PASSWORD in .deploy/event/.env on the computer that deployed.</small></p>`);
const steps = page(`<p>Use Google Chrome on a computer. Plug Twill in with a USB-C <b>data</b> cable.</p><ol>
<li><b>First time only:</b> <a href="${TOOLS}/flash/" target="_blank" rel="noopener">install StackChan firmware</a>
(choose <b>M5StackChan CoreS3</b>; this erases the robot's settings) and
<a href="${TOOLS}/preference/" target="_blank" rel="noopener">set Twill's Wi-Fi</a>. At an event, use a phone hotspot you control.</li>
<li><p><button id="install">Install Twill's software</button></p>
<progress id="progress" max="1" hidden></progress><p id="status" role="status"></p></li>
</ol><p><small>Twill's software is built for StackChan firmware ${FIRMWARE} (v2.0.1). If the robot has other firmware, you are asked before anything is written.
This sign-in lasts 12 hours.</small></p>
<p><button id="remove" class="quiet">Remove Twill's software</button></p>
<details><summary><small>Details</small></summary><pre id="log"></pre></details>
<script type="module" src="install/app.js"></script>`, ` data-firmware="${FIRMWARE}"`);
const html = (status, body) => {
  const response = respond(status, body, 'text/html; charset=utf-8', 'same-origin');
  response.appendHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
  return response;
};
exports.handler = async (context, event, callback) => {
  if (event.password !== undefined) {
    if (!sameOrigin(context, event)) return callback(null, html(403, signIn(true)));
    try { await loginBudget(context); }
    catch (error) { return callback(null, html(error.status || 503, page(`<p class="error">Sign-in is busy. Please wait up to 15 minutes, then try again.</p>`))); }
    if (!staffPassword(context, event.password)) return callback(null, html(401, signIn(true)));
    const response = startStaffSession(context, respond(303, '', 'text/plain; charset=utf-8'));
    // An absolute URL: Twilio turns a relative Location into "https://<domain>install" (no slash).
    response.appendHeader('Location', `https://${context.DOMAIN_NAME}/install`);
    return callback(null, response);
  }
  return callback(null, staffSession(context, event) ? html(200, steps) : html(200, signIn(false)));
};

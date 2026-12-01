const fs = require('fs');
const { respond, failure, staffPassword, staffSession, startStaffSession } = require(Runtime.getFunctions()['runtime'].path);
const { loginBudget, sameOrigin } = require(Runtime.getFunctions()['staff-auth'].path);
const escape = s => String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const signIn = error => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Staff sign in · Twill</title><link rel="stylesheet" href="/admin/app.css"><style>body{background:#000d25;color:#fff;margin:0;font-family:'Twilio Text',system-ui}main{width:min(400px,calc(100% - 64px));margin:12vh auto;background:white;color:#000d25;padding:32px;border-top:6px solid #ef223a}h1{font-size:32px;line-height:1.1}label{display:block;margin:28px 0 8px}input,button{box-sizing:border-box;width:100%;min-height:48px;font:inherit;padding:10px}button{background:#b10f23;color:white;border:0;margin-top:20px;cursor:pointer}input:focus-visible,button:focus-visible{outline:3px solid #008cff;outline-offset:3px}.error{color:#b10f23}small{color:#4d5777}</style></head><body><main><small>TWILIO / TWILL BOOTH</small><h1>Ready when<br>your visitors are.</h1><p>Sign in to manage robots and NFC card requests.</p><form method="post" action="/admin"><label for="password">Staff password</label><input id="password" name="password" type="password" required autocomplete="current-password" autofocus>${error ? `<p class="error" role="alert">${escape(error)}</p>` : ''}<button type="submit">Sign in</button></form><p><small>Use the same staff password as the robot install page.</small></p></main></body></html>`;
function html(status, body) {
  // A no-referrer navigation makes Chromium send Origin:null on form POST. Keep same-origin
  // origin validation meaningful while withholding the admin URL from other sites.
  const response = respond(status, body, 'text/html; charset=utf-8', 'same-origin');
  response.appendHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; style-src 'self' 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  return response;
}
exports.handler = async (context, event, callback) => {
  try {
    if (event.password !== undefined) {
      if (!sameOrigin(context, event)) return callback(null, html(403, signIn('Please sign in using this page.')));
      await loginBudget(context);
      if (!staffPassword(context, event.password)) return callback(null, html(401, signIn('That password is not right. Please try again.')));
      const response = startStaffSession(context, respond(303, '', 'text/plain'));
      response.appendHeader('Location', `https://${context.DOMAIN_NAME}/admin`);
      return callback(null, response);
    }
    if (!staffSession(context, event)) return callback(null, html(200, signIn()));
    const asset = Runtime.getAssets()['/admin/index.html'];
    if (!asset) return callback(null, respond(503, 'Admin assets are unavailable.', 'text/plain'));
    return callback(null, html(200, fs.readFileSync(asset.path, 'utf8')));
  } catch (error) {
    if (error.status === 429 || error.status === 503) return callback(null, html(error.status, signIn(error.message)));
    return callback(null, failure(error));
  }
};

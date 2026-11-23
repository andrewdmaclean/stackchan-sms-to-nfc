// GET /mod-gallery/samples/sms-to-nfc/sms-to-nfc.xsa: the built MOD, at the path the hosted Gallery fetches it from.
// It contains the device token, so it is a private asset (sms-to-nfc.private.xsa) served only to signed-in staff.
const fs = require('fs');
const { respond, staffSession } = require(Runtime.getFunctions()['runtime'].path);
exports.handler = (context, event, callback) => {
  if (!staffSession(context, event))
    return callback(null, respond(401, 'Sign in at /install first, then reload this page.', 'text/plain; charset=utf-8'));
  const asset = Runtime.getAssets()['/sms-to-nfc.xsa'];
  if (!asset) return callback(null, respond(404, 'Twill\'s software is not deployed. Run npm run deploy with the StackChan tools set up.', 'text/plain; charset=utf-8'));
  return callback(null, respond(200, fs.readFileSync(asset.path), 'application/octet-stream'));
};

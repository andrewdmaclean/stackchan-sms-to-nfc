// GET /install/mod: the built MOD, for the /install page to write to the robot. It contains the device token, so it is
// a private asset (sms-to-nfc.private.xsa) served only to signed-in staff.
const fs = require('fs');
const { respond, staffSession } = require(Runtime.getFunctions()['runtime'].path);
exports.handler = (context, event, callback) => {
  if (!staffSession(context, event))
    return callback(null, respond(401, 'Sign in at /install first.', 'text/plain; charset=utf-8'));
  const asset = Runtime.getAssets()['/sms-to-nfc.xsa'];
  if (!asset) return callback(null, respond(404, 'Twill\'s software is not deployed. Run npm run deploy again.', 'text/plain; charset=utf-8'));
  return callback(null, respond(200, fs.readFileSync(asset.path), 'application/octet-stream'));
};

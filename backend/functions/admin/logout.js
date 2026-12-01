const { respond, staffSession, STAFF_COOKIE } = require(Runtime.getFunctions()['runtime'].path);
const { adminRequest } = require(Runtime.getFunctions()['staff-auth'].path);
exports.handler = (context, event, callback) => {
  if (!staffSession(context, event)) return callback(null, respond(401, { error: 'Your staff session ended.' }));
  if (!adminRequest(context, event)) return callback(null, respond(403, { error: 'Please use the admin app to sign out.' }));
  const response = respond(200, { signedOut: true });
  response.setCookie(STAFF_COOKIE, '', ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/', 'Max-Age=0']);
  callback(null, response);
};

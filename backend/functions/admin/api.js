const { appFor, respond, failure, staffSession } = require(Runtime.getFunctions()['runtime'].path);
const { adminRequest } = require(Runtime.getFunctions()['staff-auth'].path);
exports.handler = async (context, event, callback) => {
  if (!staffSession(context, event)) return callback(null, respond(401, { error: 'Your staff session ended. Please sign in again.' }));
  if (!adminRequest(context, event)) return callback(null, respond(403, { error: 'Please use the admin app to make changes.' }));
  try {
    const { functions } = appFor(context);
    const result = await functions.admin({ action: event.action, station: event.station, token: event.token,
      name: event.name, color: event.color, paused: event.paused, enabled: event.enabled, options: event.options,
      motion: event.motion, beepVolume: event.beepVolume,
      settings: event.settings, applyAll: event.applyAll });
    return callback(null, respond(result.status, result.body));
  } catch (error) { return callback(null, failure(error)); }
};

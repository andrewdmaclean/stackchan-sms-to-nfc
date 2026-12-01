const { appFor } = require(Runtime.getFunctions()['runtime'].path);
const { resolvePairToken } = require(Runtime.getFunctions()['pair-auth'].path);
const { pairPage, pairError, activeVisitPage } = require(Runtime.getFunctions()['pair-page'].path);

exports.handler = async (context, event, callback) => {
  const { headers, method } = event.request || {};
  if (method !== undefined && method !== 'POST') return callback(null, pairError(405));
  if (headers?.origin !== `https://${context.DOMAIN_NAME}`) return callback(null, pairError(403));
  // Twilio provides headers even when the HTTP method is missing from request metadata.
  const type = headers['content-type'];
  if (typeof type !== 'string' || type.split(';', 1)[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded')
    return callback(null, pairError(415));

  try {
    const { store } = appFor(context);
    const token = await resolvePairToken(context, store.claims, event.p);
    if (!token) return callback(null, pairError(410));
    const { station } = event;
    if (typeof station !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(station) || ['constructor', 'prototype', '__proto__'].includes(station))
      return callback(null, pairError(400));
    let info;
    try { info = await store.pair(token, station); }
    catch (error) {
      if (error?.status !== 409) throw error;
      if (error.activeRobot) return callback(null, activeVisitPage(error.activeRobot, event.p));
      info = await store.pairingInfo(token);
    }
    return callback(null, pairPage(info, event.p, token, info.status === 'pending' ? 409 : 200));
  } catch (error) { return callback(null, pairError(error?.status)); }
};

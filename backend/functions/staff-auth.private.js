const { EventError } = require(Runtime.getFunctions()['store'].path);
// A shared persisted budget works across Function instances. Login is rare at a staffed booth;
// this limits password guessing without relying on a caller-supplied IP address.
async function loginBudget(context, now = Date.now()) {
  const items = context.getTwilioClient().sync.v1.services(context.SYNC_SERVICE_SID).syncMaps('event_staff_auth').syncMapItems;
  const key = 'login', window = Math.floor(now / 900000);
  for (let attempt = 0; attempt < 10; attempt++) {
    let row;
    try { row = await items(key).fetch(); }
    catch (error) { if (error.status !== 404) throw error; }
    const count = row?.data.window === window ? row.data.count : 0;
    if (count >= 30) throw new EventError('Too many sign-in attempts. Please wait up to 15 minutes, then try again.', 429);
    try {
      const data = { window, count: count + 1 };
      if (row) await items(key).update({ data, ifMatch: row.revision, ttl: 1800 });
      else await items.create({ key, data, ttl: 1800 });
      return;
    } catch (error) { if (![409, 412].includes(error.status)) throw error; }
  }
  throw new EventError('Sign-in is busy. Please try again.', 503);
}
function sameOrigin(context, event) {
  return event.request?.headers?.origin === `https://${context.DOMAIN_NAME}`;
}
function adminRequest(context, event) {
  const headers = event.request?.headers || {};
  return sameOrigin(context, event) && headers['x-stackchan-admin'] === '1' &&
    /^application\/json(?:\s*;|$)/i.test(headers['content-type'] || '');
}
module.exports = { loginBudget, sameOrigin, adminRequest };

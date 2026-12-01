// Twilio validates the signature before invoking this protected Function.
const { appFor, respond, failure } = require(Runtime.getFunctions()['runtime'].path);
exports.handler = async (context, event, callback) => {
  try {
    const { store, senderFor } = appFor(context);
    const item = await store.get(event.t);
    await store.notificationStatus(event.t, event.a, { sid: event.MessageSid,
      status: event.MessageStatus, to: event.To, from: event.From, sender: senderFor(item), errorCode: event.ErrorCode });
    return callback(null, respond(204, '', 'text/plain'));
  } catch (error) { return callback(null, failure(error)); }
};

// Incoming SMS or WhatsApp (Twilio-signed; protected visibility checks the signature) -> claim QR as TwiML.
const { appFor, respond } = require(Runtime.getFunctions()['runtime'].path);
exports.handler = async (context, event, callback) => {
  const allowed = (context.EVENT_ALLOWED_SENDERS || '').split(',').map(number => number.trim()).filter(Boolean);
  const whatsapp = typeof event.From === 'string' && event.From.startsWith('whatsapp:');
  const whatsappNumber = (context.EVENT_WHATSAPP_NUMBER || '').replace(/^whatsapp:/, '');
  const destination = whatsapp ? (whatsappNumber && `whatsapp:${whatsappNumber}`) : context.EVENT_TWILIO_NUMBER;
  const phone = whatsapp ? event.From.slice(9) : event.From;
  if (!destination || event.To !== destination || (allowed.length && !allowed.includes(event.From) && !allowed.includes(phone)))
    return callback(null, respond(200, '<Response/>', 'text/xml'));
  try {
    const result = await appFor(context).functions.sms(event);
    return callback(null, respond(result.status, result.body, result.type));
  } catch (error) {
    console.error(error);
    return callback(null, respond(200, '<Response><Message>I am having trouble getting your link. Please send it again in a moment. - Twill</Message></Response>', 'text/xml'));
  }
};

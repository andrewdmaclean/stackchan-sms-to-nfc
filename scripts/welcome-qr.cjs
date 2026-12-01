// Keep the exact tracked payload, including Dub's ?qr=1 classification, in the generated QR.
module.exports = function welcomeDestinations(config) {
  let sms = config.smsNumber && `SMSTO:${config.smsNumber}:`;
  if (config.welcomeURL) {
    const url = new URL(config.welcomeURL);
    if (url.protocol !== 'https:' || url.username || url.password)
      throw new Error('welcomeURL must be an HTTPS link without credentials');
    sms = config.welcomeURL;
  }
  return {
    sms,
    whatsapp: config.whatsappNumber && `https://wa.me/${config.whatsappNumber.replace(/^\+/, '')}`,
  };
};

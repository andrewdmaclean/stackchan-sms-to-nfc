// Event business handlers. HTTP authentication and responses belong to the Twilio Functions adapter (runtime.private.js).
const escape = text => String(text).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
const { EventError } = require(typeof Runtime === 'undefined' ? './store.cjs' : Runtime.getFunctions()['store'].path);
// Claim QR content as one byte-mode segment. Left to itself the QR library splits runs like "SC1:S" into
// alphanumeric/numeric segments, which the robot's decoders handle less reliably than plain bytes.
const claimQR = token => [{ data: 'SC1:' + token, mode: 'byte' }];
// The QR page shown on the guest's phone; qrSource is an image URL or data: URI.
const ticketPage = qrSource => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Your Twill QR</title><style>body{margin:0;padding:24px 12px;background:white;color:#000d25;text-align:center;font:20px system-ui}img{display:block;width:min(92vw,560px);height:auto;margin:20px auto}p{max-width:34ch;margin:16px auto}</style><h1>Show this QR to the robot</h1><img src="${escape(qrSource)}" alt="Your single-use QR code"><p>Turn your screen brightness up. On any free robot, tap <strong>Scan reply QR</strong>. Hold your phone screen in front of its camera and use the preview to line up the entire QR code. Tap <strong>Back to start</strong> to try later.</p><p>When asked, lay your NFC card flat on top of the robot's head. Keep the NFC card still until the robot says it is ready.</p><p>Take your NFC card and hold it near the top or back of your unlocked phone. If a website notification appears, tap it.</p><p>Keep this QR private. It makes one NFC card and expires after 24 hours.</p></html>`;
// notify(item, attempt) sends from the durable per-request outbox; reconcile(item) resolves interrupted sends.
// qrImageURL(token), when given, sends the QR as an MMS picture and no link; otherwise the text links to the QR page.
// The reply to a guest's link: what Twill will write, and the two steps left.
// Keep the complete path/query visible so two links from one visitor remain distinguishable.
const displayLink = url => url.replace(/^https?:\/\//, '').replace(/\/$/, '');
const qrSteps = instruction => `1. ${instruction}\n2. On a free robot, tap "Scan reply QR".\n3. Show this QR to its camera.\n\nThe robot will tell you when to place your NFC card.`;
const usesReplyQR = (settings, route) => Boolean(settings.options.qr && settings.preferred !== 'staff' &&
  (!route || route.status === 'waiting'));
function isDraftOnly(event) {
  const { Body, From, NumMedia } = event;
  if (typeof Body !== 'string' || typeof From !== 'string' || From.startsWith('whatsapp:') || Number(NumMedia || 0) !== 0) return false;
  // Some phones send the stock draft and the pasted website as separate SMS messages.
  const text = Body.trim();
  return /^Paste your website link here:$/i.test(text) ||
    /^\[Twill:[A-Za-z0-9_-]{10}\]\s+Keep the first line so your link reaches this robot\.\s+Enter your website URL:$/i.test(text);
}
const nextSteps = (item, qrInstruction, settings, route, pairURL) => {
  if (pairURL) return [settings.messageIntro, 'Your website is saved. Tap the link below to confirm your robot.\n' + pairURL].filter(Boolean).join('\n\n');
  const website = `Your website: ${displayLink(item.url)}`;
  let steps;
  if (route?.status === 'sent') steps = `Your link is going to ${route.name || 'your robot'}.\n\nStay at that robot. It will tell you when to place your NFC card flat on top of its head.`;
  else if (route?.status === 'blocked') steps = `${route.name} is already helping you.\n\nBefore moving, tap Back on that robot and confirm cancellation. If it is writing, wait for it to finish. Ask staff if unavailable.`;
  else if (route) steps = usesReplyQR(settings, route)
    ? `That robot is no longer available. Your website is saved.\n\n${qrSteps(qrInstruction)}\n\nOr show this text to staff. They can send your website to a free robot.`
    : 'That robot is no longer available. Your website is saved.\n\nShow this text to staff. They can send your website to a free robot.';
  else if (usesReplyQR(settings, route)) steps = qrSteps(qrInstruction);
  else if (settings.preferred === 'phone' && settings.options.phone) steps =
    'Your text arrived without a robot code.\n\n' +
    '1. Scan the welcome QR on your robot.\n' +
    '2. Open the new draft. Keep its first line, add your website, and tap Send.\n\n' +
    'Show this text to staff if you need help.';
  else steps = 'Show this text to staff. They can send your website to a free robot.';
  return [settings.messageIntro, website, steps].filter(Boolean).join('\n\n');
};
const completionText = item => `Your NFC card is ready!\n\n1. Unlock your phone.\n2. Hold the NFC card near the top or back of your phone.\n3. If a website notification appears, tap it.\n\nYour website:\n${item.url}\n\nNFC card #${item.card} (${item.cardDay}). Thanks for visiting!\n- Twill`;
const acceptedNotification = sent => {
  if (sent?.skipped) return { status: 'skipped' };
  if (!/^(SM|MM)[0-9a-f]{32}$/i.test(sent?.sid || '')) throw new Error('Message acceptance could not be confirmed.');
  return { status: ['failed', 'undelivered', 'canceled'].includes(sent.status) ? 'failed' : 'accepted',
    sid: sent.sid, delivery: sent.status || 'queued' };
};
function createFunctions({ store, baseURL, qrImageURL, pairingURL, notify = async () => ({ skipped: true }), reconcile = async () => ({ inconclusive: true }) }) {
  const ticket = item => ({ token: item.token, qr_payload: 'SC1:' + item.token,
    ticket_url: `${baseURL}/ticket?t=${item.token}`, expires: item.expires });
  return {
    ticket,
    async sms(event) {
      if (isDraftOnly(event)) return { status: 200, type: 'text/xml', body: '<Response/>' };
      try {
        const item = await store.create({ sid: event.MessageSid, from: event.From, body: event.Body });
        // A delayed retry of the original webhook must not place a used QR after the completion text.
        if (['complete','canceled'].includes(item.status) || item.releasedLeaseId) return { status: 200, type: 'text/xml', body: '<Response/>' };
        const link = ticket(item).ticket_url;
        const routing = String(event.Body || '').match(/\[Twill:([A-Za-z0-9_-]{10})\]/i)?.[1];
        const route = routing ? await store.route(item, routing) : undefined;
        const settings = await store.booth.settings();
        const phonePairing = !routing && !item.from.startsWith('whatsapp:') && pairingURL && store.phonePairingEnabled(settings);
        const pairURL = phonePairing ? await pairingURL(item) : undefined;
        if (phonePairing && !pairURL) return { status: 200, type: 'text/xml', body: '<Response/>' };
        const imageURL = !pairURL && usesReplyQR(settings, route) ? qrImageURL?.(item.token, event) : undefined;
        // A delayed inbound webhook must not instruct an earlier robot after cancellation/transfer,
        // or put an initial QR after a card that completed while this handler was running.
        const latest = await store.get(item.token);
        if (['complete','canceled'].includes(latest.status) || latest.releasedLeaseId || route?.status === 'obsolete' ||
            (route?.status === 'sent' && (latest.status !== 'reserved' || latest.station !== route.station)) ||
            (route?.status !== 'sent' && latest.status === 'reserved'))
          return { status: 200, type: 'text/xml', body: '<Response/>' };
        const text = nextSteps(item, imageURL ? 'Tap the QR code attached to this text to open it full screen.' : `Open your QR: ${link}`, settings, route, pairURL);
        const body = imageURL
          ? `<Response><Message><Body>${escape(text)}</Body><Media>${escape(imageURL)}</Media></Message></Response>`
          : `<Response><Message>${escape(text)}</Message></Response>`;
        return { status: 200, type: 'text/xml', ticket: ticket(item), body };
      } catch (error) {
        if (error.status !== 400) throw error;
        const retry = /\[Twill:[A-Za-z0-9_-]{10}\]/i.test(String(event.Body || ''))
          ? '\n\nTo try on the same robot, scan its QR again. If you reply here with a website instead, ask staff to send it to a robot.' : '';
        return { status: 200, type: 'text/xml', body: `<Response><Message>${escape(error.message + retry)}</Message></Response>` };
      }
    },
    async claim(event) {
      const item = await store.claim(event.token, event.station, { leaseId: event.lease_id });
      return { status: 200, body: { url: item.url, lease_id: item.leaseId, lease_until: item.leaseUntil } };
    },
    async heartbeat(event) { return { status: 200, body: await store.heartbeat(event) }; },
    async admin(event) { return { status: 200, body: await store.admin(event) }; },
    async release(event) {
      const item = await store.release(event.token, { station: event.station, leaseId: event.lease_id, recovery: event.recovery === true });
      return { status: 200, body: { status: item.status } };
    },
    async complete(event) {
      await store.finish(event.token, { station: event.station, leaseId: event.lease_id, verified: event.verified, uid: event.uid });
      await store.number(event.token);
      const { item, action, lock } = await store.notificationAttempt(event.token);
      if (action) {
        try {
          if (action === 'reconcile') {
            const found = await reconcile(item);
            if (found?.sid) await store.notificationUpdate(item.token, lock, acceptedNotification(found));
            else {
              // Only a successful history lookup can allow a new attempt. A temporary lookup failure keeps
              // the outbox unresolved. Wait two minutes for callbacks/history to catch up before resending.
              const canRetry = !found?.inconclusive && store.now() - item.notification.started >= 120000;
              await store.notificationUpdate(item.token, lock, { status: canRetry ? 'retry' : 'uncertain', retryAfter: canRetry ? 0 : store.now() + 15000 });
              throw Object.assign(new Error('Completion text acceptance is pending.'), { pending: true });
            }
          } else {
            const sent = await notify(item, item.notification.attempt);
            await store.notificationUpdate(item.token, lock, acceptedNotification(sent));
          }
        } catch (error) {
          if (!error.pending) {
            // HTTP 4xx is a definitive API rejection, so a 429 can be retried safely. Network/5xx failures
            // may have been accepted remotely: reconcile rather than immediately creating a duplicate.
            const definite = error.status >= 400 && error.status < 500 && error.status !== 408;
            const terminal = definite && error.status !== 429;
            const delay = Math.min(60000, 2000 * 2 ** (item.notification.attempts - 1));
            await store.notificationUpdate(item.token, lock, { status: terminal ? 'failed' : definite ? 'retry' : 'uncertain',
              errorCode: Number(error.code) || undefined, retryAfter: store.now() + delay });
          }
          const latest = await store.get(item.token);
          if (!['accepted', 'skipped', 'failed'].includes(latest.notification?.status))
            throw new EventError('Completion text is pending. Please retry.', 503);
        }
      }
      const updated = await store.get(item.token);
      // Keep the robot's verified receipt until the message was accepted or explicitly disabled/terminal.
      // Carrier delivery is tracked by the protected callback, independently from the completed NFC write.
      // Our send may have outlived its lock: another Function can still be reconciling the same attempt.
      if (!['accepted', 'skipped', 'failed'].includes(updated.notification?.status))
        throw new EventError('Completion text is pending. Please retry.', 503);
      return { status: 200, body: { status: updated.status, card: updated.card, notification: updated.notification.status } };
    },
  };
}
module.exports = { createFunctions, ticketPage, claimQR, completionText };

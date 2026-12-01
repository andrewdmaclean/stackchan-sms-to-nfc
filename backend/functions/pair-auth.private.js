const crypto = require('node:crypto');

const LIFETIME_MS = 30 * 60 * 1000;
const REQUEST_TOKEN = /^[A-Za-z0-9_-]{10}$/;
const PAIR_TOKEN = /^([A-Za-z0-9_-]{10})\.([0-9]{10})\.([A-Za-z0-9_-]{22})$/;
const isShortPairToken = code => typeof code === 'string' && code.length === 16 && /^[A-Za-z0-9_-]{16}$/.test(code);
const pairExpires = item => Math.floor(Math.min(item.expires, item.created + LIFETIME_MS) / 1000);
const pairMapKey = code => `pair-v1-${code}`;

function pairingConfigured(context) {
  return typeof context.DOMAIN_NAME === 'string' && Boolean(context.DOMAIN_NAME) &&
    typeof context.EVENT_PAIR_SECRET === 'string' && context.EVENT_PAIR_SECRET.length >= 32;
}

function signature(context, token, expires) {
  return crypto.createHmac('sha256', context.EVENT_PAIR_SECRET)
    .update(`twill-pair-v1:${context.DOMAIN_NAME}:${token}:${expires}`)
    .digest().subarray(0, 16).toString('base64url');
}

function makePairToken(context, item, now = Date.now()) {
  if (!pairingConfigured(context) || !REQUEST_TOKEN.test(item.token)) return undefined;
  const expires = pairExpires(item);
  if (!Number.isSafeInteger(expires) || expires * 1000 <= now) return undefined;
  return `${item.token}.${expires}.${signature(context, item.token, expires)}`;
}

function readPairToken(context, code, now = Date.now()) {
  if (!pairingConfigured(context) || typeof code !== 'string' || code.length !== 44) return undefined;
  const match = PAIR_TOKEN.exec(code);
  if (!match) return undefined;
  const [, token, expires, supplied] = match;
  if (Number(expires) * 1000 <= now) return undefined;
  const expected = signature(context, token, expires);
  return crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected)) ? token : undefined;
}

function shortSignature(context, token, expires) {
  return crypto.createHmac('sha256', context.EVENT_PAIR_SECRET)
    .update(`twill-pair-short-v1:${context.DOMAIN_NAME}:${token}:${expires}`)
    .digest().subarray(0, 12).toString('base64url');
}

// The same inbound SMS always issues the same short capability. Retries never extend its lifetime.
async function makeShortPairToken(context, claims, item, now = Date.now()) {
  if (!pairingConfigured(context) || typeof item?.token !== 'string' || item.token.length !== 10 || !REQUEST_TOKEN.test(item.token))
    return undefined;
  const expires = pairExpires(item);
  if (!Number.isSafeInteger(expires) || expires * 1000 <= now) return undefined;
  const code = shortSignature(context, item.token, expires);
  const key = pairMapKey(code);
  try {
    await claims.create({ key, data: { schema: 1, token: item.token, expires }, ttl: Math.ceil((expires * 1000 - now) / 1000) });
  } catch (error) {
    if (error?.status !== 409) throw error;
    const { data } = await claims(key).fetch();
    if (data?.schema !== 1 || data.token !== item.token || data.expires !== expires) throw new Error('Pairing code conflict.');
  }
  return code;
}

async function resolvePairToken(context, claims, code, now = Date.now()) {
  if (!isShortPairToken(code)) return readPairToken(context, code, now);
  if (!pairingConfigured(context)) return undefined;
  try {
    const { data } = await claims(pairMapKey(code)).fetch();
    if (data?.schema !== 1 || typeof data.token !== 'string' || data.token.length !== 10 || !REQUEST_TOKEN.test(data.token) ||
        !Number.isSafeInteger(data.expires) || data.expires * 1000 <= now) return undefined;
    const expected = shortSignature(context, data.token, data.expires);
    return crypto.timingSafeEqual(Buffer.from(code), Buffer.from(expected)) ? data.token : undefined;
  } catch (error) {
    if (error?.status === 404) return undefined;
    throw error;
  }
}

module.exports = { makePairToken, readPairToken, pairingConfigured, isShortPairToken, makeShortPairToken, resolvePairToken };

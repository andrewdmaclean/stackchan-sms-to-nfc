const { test } = require('node:test');
const assert = require('node:assert/strict');
const welcomeDestinations = require('../scripts/welcome-qr.cjs');

test('shared Dub welcome code preserves the exact QR tracking URL', () => {
  assert.equal(welcomeDestinations({ smsNumber: '+15555550100', welcomeURL: 'https://go.test/stackchan?qr=1' }).sms,
    'https://go.test/stackchan?qr=1');
});

test('direct text fallback remains available and unsafe tracked links are rejected', () => {
  assert.equal(welcomeDestinations({ smsNumber: '+15555550100' }).sms, 'SMSTO:+15555550100:');
  for (const welcomeURL of ['javascript:alert(1)', 'http://example.com', 'https://user:pass@example.com'])
    assert.throws(() => welcomeDestinations({ welcomeURL }), /HTTPS link/);
});

// npm run deploy writes robot/config.js like this (scripts/robot-config.cjs); edit the optional settings there.
// Never commit config.js: it holds the device token.
export default {
  host: 'stackchan-event-1234.twil.io', // the deployed backend (HTTPS)
  token: 'replace-with-EVENT_DEVICE_TOKEN',
  station: 'stackchan-01',
  // The Twilio number guests text their link to; shown on screen as a "text me" QR between glances.
  smsNumber: '+15555550100',
  // Optional registered WhatsApp sender. Set EVENT_WHATSAPP_NUMBER in .deploy/event/.env before deploying.
  // whatsappNumber: '+15555550100',
  // Seconds with no guest before the robot naps (servos off); a QR or screen tap wakes it.
  napAfterSeconds: 180,
  // false: never move or power the head servos (for diagnosing resets).
  motion: true,
  // Keep the personality's sounds and movement detection settings across deployments.
  sound: true,
  volume: 0.3,
  motionSensitivity: 0.1,
  // Card writing is enabled by default. Set false explicitly for a scan-only test.
  enableNFCWrite: true,
}

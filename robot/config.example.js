// npm run deploy writes robot/config.js like this (scripts/robot-config.cjs); edit the optional settings there.
// Never commit config.js: it holds the device token.
export default {
  host: 'stackchan-event-1234.twil.io', // the deployed backend (HTTPS)
  token: 'replace-with-EVENT_DEVICE_TOKEN',
  station: 'stackchan-01',
  // The Twilio number guests text their link to; shown on screen as a "text me" QR between glances.
  smsNumber: '+15555550100',
  // Seconds with no guest before the robot naps (servos off) until a head pat wakes it.
  napAfterSeconds: 180,
  // false: never move or power the head servos (for diagnosing resets).
  motion: true,
  // Seconds the camera looks for a QR after a head pat before going back to waiting.
  scanTimeoutSeconds: 30,
  // Leave false until scanning/claiming works; turn on only with writable test tags.
  enableNFCWrite: false,
}

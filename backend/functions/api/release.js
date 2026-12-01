// POST /api/release (device bearer token): cancel only the matching unwritten reservation.
exports.handler = require(Runtime.getFunctions()['runtime'].path).deviceHandler('release');

// One bounded response combines robot presence, desired settings and acknowledged staff assignment.
exports.handler = require(Runtime.getFunctions()['runtime'].path).deviceHandler('heartbeat');

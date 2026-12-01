// Presentation helpers stay independent of the DOM so statuses and exports can be tested directly.
export const FRESH_MS = 20000;
const BATTERY_FRESH_MS = 60000;
export const activeStates = new Set(['claiming', 'awaiting_card', 'card_left', 'writing', 'acknowledging', 'done', 'canceling', 'cancel_failed', 'identifying']);
const COLORS = { none: 'No color', blue: 'Blue', red: 'Red', green: 'Green', yellow: 'Yellow' };
export function identityColor(value) { const key = Object.hasOwn(COLORS, value) ? value : 'none'; return { value: key, label: COLORS[key] }; }
export const canWithdraw = robot => Boolean(robot.assignment?.token && !robot.activeToken);
export const serviceDescription = robot => `${robot.enabled === false ? 'Out of service' : 'In service'}${robot.paused ? ' · Paused' : ''}`;
export const displayURL = value => String(value || '').replace(/^https?:\/\//i, '').replace(/\/$/, '');
export function safeURL(value) {
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null; }
  catch { return null; }
}
export function elapsed(time, now) {
  if (!Number.isFinite(Number(time)) || !time) return 'Never';
  const seconds = Math.max(0, Math.floor((now - Number(time)) / 1000));
  if (seconds < 5) return 'Just now';
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  return `${Math.floor(seconds / 3600)}h ago`;
}
export const responding = (robot, now) => Number.isFinite(robot.lastSeen) && robot.lastSeen > 0 && now - robot.lastSeen <= FRESH_MS;
export function batteryLabel(robot, now) {
  const { batteryPercent, batteryUpdatedAt } = robot;
  if (!Number.isInteger(batteryPercent) || batteryPercent < 0 || batteryPercent > 100 ||
      !Number.isFinite(batteryUpdatedAt) || batteryUpdatedAt <= 0) return 'Battery unavailable';
  const age = now - batteryUpdatedAt;
  const fresh = age >= 0 && age <= BATTERY_FRESH_MS && responding(robot, now);
  return `${fresh ? 'Battery' : 'Last battery reading'} ${batteryPercent}%`;
}
export const identifying = (robot, now) => robot.state === 'identifying' || Number(robot.identifyingUntil) > now;
export const occupied = (robot, now = Date.now()) => Boolean(robot.assignment || robot.activeToken || activeStates.has(robot.state) || identifying(robot, now));
export const available = (robot, now) => robot.enabled !== false && !robot.paused && responding(robot, now) && robot.state === 'idle' && !occupied(robot, now);
export function robotStatus(robot, now) {
  if (!responding(robot, now)) return { label: 'Not responding', kind: 'offline', detail: robot.assignment || robot.activeToken ? 'Visit retained. Check this robot before moving the visitor.' : 'Check its power and connection.' };
  const states = {
    claiming: ['Preparing link', 'The robot is getting this visitor’s website ready.'],
    awaiting_card: ['Waiting for NFC card', 'Place the NFC card flat on top of its head.'],
    card_left: ['Remove NFC card first', 'The visitor needs to lift the NFC card, then place it again.'],
    writing: ['Writing NFC card', 'Keep the NFC card still. This write cannot be interrupted.'],
    acknowledging: ['Saving result', 'The NFC write finished. Saving its confirmation.'],
    done: ['NFC card ready', 'Waiting for the visitor to take their NFC card.'],
    canceling: ['Releasing visitor', 'Wait for the robot to confirm the release.'],
    cancel_failed: ['Release needs help', 'Check this robot. Its visitor remains reserved.'],
    identifying: ['Showing label', 'The robot is showing its name for 10 seconds. No sound plays.'],
  };
  if (states[robot.state]) return { label: states[robot.state][0], detail: states[robot.state][1], kind: 'busy' };
  if (identifying(robot, now)) return { label: 'Showing label', kind: 'busy', detail: 'A label was requested. Waiting for the robot to finish showing it.' };
  if (robot.assignment) return { label: 'Sending to robot', kind: 'busy', detail: 'Waiting for this robot to accept the visitor.' };
  if (robot.activeToken) return { label: 'Visit retained', kind: 'busy', detail: 'Waiting for the robot to finish or confirm a safe release.' };
  if (robot.enabled === false) return { label: 'Out of service', kind: 'offline', detail: 'Excluded from new visitors.' };
  if (robot.paused) return { label: 'Paused', kind: 'paused', detail: 'Resume when it is ready for new visitors.' };
  if (robot.state === 'looking') return { label: 'Scanning QR', kind: 'busy', detail: 'A visitor is showing this robot their QR code.' };
  if (robot.state !== 'idle') return { label: 'Needs attention', kind: 'offline', detail: 'Check the message on this robot.' };
  return { label: 'Available', kind: 'available', detail: !robot.options?.phone && !robot.options?.qr ? 'Staff assignment only.' : 'Ready for the next visitor.' };
}
export const waiting = (request, now) => request.status === 'pending' && request.expires > now;
export function requestStatus(request, robots) {
  if (request.status === 'complete') return 'NFC card ready';
  if (request.status === 'canceled') return 'Removed from queue';
  const robot = robots.find(item => item.station === request.station || item.assignment?.token === request.token || item.activeToken === request.token);
  if (robot?.assignment?.token === request.token && !robot.activeToken) return 'Sending to robot';
  if (request.status === 'reserved') return 'In progress';
  return 'Waiting';
}
export function deliveryLabel(notification) {
  if (!notification) return 'Not sent yet';
  if (notification.status === 'skipped') return 'Text turned off';
  if (notification.delivery === 'delivered' || notification.delivery === 'read') return 'Delivered';
  if (notification.status === 'failed' || ['failed', 'undelivered'].includes(notification.delivery)) return `Text failed${notification.errorCode ? ` (${notification.errorCode})` : ''}`;
  if (notification.status === 'accepted') return notification.delivery === 'sent' ? 'Sent' : 'Queued';
  return 'Text pending';
}
export function matches(request, query) {
  return [request.url, request.phone, request.station, request.status].join(' ').toLowerCase().includes(String(query).trim().toLowerCase());
}
// Spreadsheet formula execution is possible even in a quoted CSV cell. Prefix dangerous cells before quoting.
export function csvCell(value) {
  let text = String(value ?? '');
  if (/^[\s\u0000-\u001f]*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}
export function exportCSV(requests, robots) {
  const rows = [['Website', 'Phone (masked)', 'Status', 'Robot', 'Received (UTC)', 'Completed (UTC)', 'Completion text']];
  for (const request of requests) rows.push([request.url, request.phone, requestStatus(request, robots),
    robots.find(robot => robot.station === request.station)?.name || request.station || '',
    new Date(request.created).toISOString(), request.completed ? new Date(request.completed).toISOString() : '', deliveryLabel(request.notification)]);
  return '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

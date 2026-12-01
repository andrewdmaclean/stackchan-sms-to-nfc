import { available, responding, occupied, robotStatus, identityColor, canWithdraw, serviceDescription, displayURL, elapsed, safeURL, waiting, requestStatus, deliveryLabel, matches, exportCSV, batteryLabel } from './model.js?v=2';
import { requestAdmin, SessionExpired } from './transport.js';

const $ = id => document.getElementById(id);
const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
const state = { snapshot: null, received: 0, busy: false, connection: 'loading', expired: false, view: 'live', settingsDirty: false, dialog: null, mutating: false, task: Promise.resolve() };
const now = () => state.snapshot ? state.snapshot.now + Date.now() - state.received : Date.now();
const robots = () => state.snapshot?.robots || [];
const requests = () => state.snapshot?.requests || [];
const robotLabel = robot => `${robot.name || robot.station}${identityColor(robot.color).value !== 'none' ? ` (${identityColor(robot.color).label})` : ''}`;
const canAssign = () => state.connection === 'ready' && !state.expired && robots().some(robot => available(robot, now()));
const volumeLabel = volume => volume > 0 ? `${volume}%` : 'Muted';
function showVolume(input, output) {
  const label = volumeLabel(input.valueAsNumber);
  output.textContent = label;
  input.setAttribute('aria-valuetext', label);
}
let noticeTimer;

function empty(title, copy) { const node = el('div', 'empty-state'); node.append(el('strong', '', title), el('p', '', copy)); return node; }
function link(url) { const href = safeURL(url); const node = el(href ? 'a' : 'span', 'website-link', displayURL(url)); if (href) { node.href = href; node.target = '_blank'; node.rel = 'noopener noreferrer'; } return node; }
function button(text, className, onClick, disabled = false) { const node = el('button', className, text); node.type = 'button'; node.disabled = disabled || state.mutating || state.expired; node.addEventListener('click', onClick); return node; }
function announce(message, error = false) {
  clearTimeout(noticeTimer); const node = $('notice'); node.replaceChildren(el('span', '', message)); node.className = `banner${error ? ' error' : ''}`; node.hidden = false;
  if (!error) noticeTimer = setTimeout(() => { node.hidden = true; }, 7000);
}
function connectionError(error) {
  state.connection = 'error'; const node = $('connection-banner'); node.replaceChildren(el('span', '', error.message)); node.hidden = false;
  if (error instanceof SessionExpired) {
    state.expired = true; const signIn = el('a', '', 'Sign in again'); signIn.href = '/admin'; node.append(signIn);
    if ($('action-dialog').open) $('action-dialog').close();
  }
}
async function update(payload, { quiet = false, success } = {}) {
  if (state.expired) return false;
  if (state.busy) {
    if (payload.action === 'snapshot' || state.mutating) return false;
    await state.task;
    return update(payload, { quiet, success });
  }
  let finishCurrent; state.task = new Promise(resolve => { finishCurrent = resolve; });
  state.busy = true; state.mutating = payload.action !== 'snapshot'; setBusy();
  try {
    state.snapshot = await requestAdmin(payload); state.received = Date.now(); state.connection = 'ready'; $('connection-banner').hidden = true;
    if (payload.action === 'settings') { state.settingsDirty = false; $('apply-all').checked = false; }
    render(); if (success) announce(success); return true;
  } catch (error) {
    if (payload.action === 'snapshot' || error instanceof SessionExpired) connectionError(error);
    else { announce(error.message, true); if (state.dialog) { $('dialog-error').textContent = error.message; $('dialog-error').hidden = false; } }
    if (!quiet) console.warn('Booth control request failed:', error.message);
    renderLive(); return false;
  } finally { state.busy = false; state.mutating = false; setBusy(); finishCurrent(); }
}
function setBusy() {
  const busy = state.mutating;
  $('refresh').disabled = state.busy || state.expired; $('refresh').textContent = state.busy ? 'Updating…' : 'Refresh';
  for (const node of document.querySelectorAll('[data-server-action]')) node.disabled = busy || state.expired || node.dataset.unavailable === 'true';
  $('save-settings').disabled = busy || state.expired || !state.snapshot;
  $('dialog-submit').disabled = busy || state.expired || $('dialog-submit').dataset.unavailable === 'true';
  $('signout').disabled = busy;
}
function serverButton(text, className, onClick, disabled = false) { const node = button(text, className, onClick, disabled); node.dataset.serverAction = 'true'; node.dataset.unavailable = String(disabled); return node; }
function render() {
  renderLive(); renderHistory(); if (!state.settingsDirty) fillSettings();
  const badge = $('sound-label'), defaultVolume = state.snapshot.settings.beepVolume;
  badge.textContent = defaultVolume > 0 ? `Default beeps ${defaultVolume}%` : 'Default beeps muted';
  badge.hidden = false;
  $('last-updated').textContent = 'Updated just now';
}

function renderLive() {
  if (!state.snapshot) return;
  const all = robots(), instant = now(), count = all.filter(robot => robot.enabled !== false).length, fresh = all.filter(robot => responding(robot, instant)).length;
  $('robot-count').textContent = String(all.length);
  $('robot-summary').textContent = `${count} in service · ${all.filter(robot => available(robot, instant)).length} available · ${fresh} responding`;
  // Keep focused controls stable while still updating battery readings and their freshness labels.
  const robotGrid = $('robots');
  if (robotGrid.contains(document.activeElement)) {
    for (const card of robotGrid.querySelectorAll('.robot-card')) {
      const robot = all.find(item => item.station === card.dataset.station);
      if (!robot) continue;
      const battery = card.querySelector('.robot-battery'), label = batteryLabel(robot, instant);
      if (battery.textContent !== label) battery.textContent = label;
    }
  } else robotGrid.replaceChildren(...(all.length ? all.map(robotCard) : [empty('Connect your first robot', 'Install the latest Twill app, connect it to Wi-Fi, and it will appear here automatically.')]));
  const query = $('queue-search').value, pending = requests().filter(request => waiting(request, instant));
  const assignedTokens = new Set(all.map(robot => robot.assignment?.token).filter(Boolean));
  const queued = pending.filter(request => !assignedTokens.has(request.token)), visible = queued.filter(request => matches(request, query));
  $('queue-count').textContent = String(queued.length);
  if (!$('queue').contains(document.activeElement)) $('queue').replaceChildren(...(visible.length ? visible.map(queueRow) : [empty(query ? 'No matching visitors' : 'Ready for the next visitor', query ? 'Try another website or the last few phone digits.' : 'Incoming website texts appear here. Visitors can also start at a free robot.')]));
  const noFree = !canAssign(); $('availability-note').hidden = !noFree || !queued.length;
  $('availability-note').textContent = state.connection !== 'ready' ? 'Live status is unavailable. Refresh before assigning a visitor. The waiting list is retained.' : 'No robots are available right now. Visitors stay in this waiting list until a robot is free and responding.';
  const progress = requests().filter(request => request.status === 'reserved' || assignedTokens.has(request.token));
  $('progress-count').textContent = String(progress.length);
  if (!$('progress').contains(document.activeElement)) $('progress').replaceChildren(...(progress.length ? progress.map(progressRow) : [empty('No visits in progress', 'When a robot accepts a visitor, their progress appears here.')]));
}
function robotCard(robot) {
  const instant = now(), status = robotStatus(robot, instant), card = el('article', `robot-card ${status.kind}`); card.dataset.station = robot.station;
  const top = el('div', 'robot-top'), head = el('div', 'robot-head'); head.setAttribute('aria-hidden', 'true');
  const identity = el('div', 'robot-identity');
  identity.append(el('h3', '', robot.name || robot.station), el('p', 'version', robot.version ? `App ${robot.version}` : 'Version unavailable'),
    el('p', 'robot-battery', batteryLabel(robot, instant)));
  top.append(head, identity);
  const main = el('div', 'robot-main'), statusLine = el('div', 'robot-status-line');
  statusLine.append(el('span', `status ${status.kind}`, status.label));
  const color = identityColor(robot.color); if (color.value !== 'none') statusLine.append(el('span', `identity-color color-${color.value}`, color.label));
  main.append(statusLine, el('p', `service-state${robot.enabled === false || robot.paused ? ' restricted' : ''}`, serviceDescription(robot)), el('p', 'robot-detail', status.detail));
  const token = robot.activeToken || robot.assignment?.token, request = requests().find(item => item.token === token);
  if (request) { const site = el('div', 'robot-site'); site.append(el('strong', '', request.phone || 'Phone hidden'), el('span', '', displayURL(request.url))); main.append(site); }
  const methods = el('div', 'robot-options');
  if (robot.options?.phone) methods.append(el('span', 'method', 'Phone scans robot QR'));
  if (robot.options?.qr) methods.append(el('span', 'method', 'Robot camera · Scan reply QR'));
  if (!robot.options?.phone && !robot.options?.qr) methods.append(el('span', 'method', 'Staff only'));
  const personality = el('p', 'robot-personality', `Head movement ${robot.motion ? 'on' : 'off'} · Beeps ${volumeLabel(robot.beepVolume).toLowerCase()}`);
  main.append(methods, personality, el('p', 'last-seen', `Last contact: ${elapsed(robot.lastSeen, now())}`));
  if (occupied(robot, now()) && (robot.paused || robot.enabled === false)) main.append(el('p', 'pending-note', robot.enabled === false ? 'Out of service after this visitor.' : 'Pauses after this visitor.'));
  const footer = el('div', 'robot-footer');
  const pauseText = robot.paused ? 'Resume' : occupied(robot, now()) ? 'Pause after visit' : 'Pause';
  footer.append(serverButton(pauseText, 'secondary', () => update({ action: 'robot', station: robot.station, paused: !robot.paused }, { success: robot.paused ? 'Robot resumed.' : occupied(robot, now()) ? 'Robot will pause after this visitor.' : 'Robot paused.' }), robot.enabled === false),
    serverButton('Manage', 'quiet', () => openRobot(robot.station)));
  const identify = serverButton('Identify', 'quiet', () => {
    const current = robots().find(item => item.station === robot.station);
    if (!current || !available(current, now()) || state.connection !== 'ready') return announce('This robot must be free and responding before it can show its label.', true);
    update({ action: 'identify', station: robot.station }, { success: 'Robot label requested.' });
  }, !available(robot, now()) || state.connection !== 'ready');
  identify.title = 'Show name on robot for 10 seconds'; identify.setAttribute('aria-label', `Show ${robot.name || robot.station} on robot for 10 seconds`); footer.append(identify);
  card.append(top, main, footer); return card;
}
function visitorIdentity(request) { const node = el('div', 'visitor-identity'); node.append(el('span', 'phone-number', request.phone || 'Phone hidden'), el('small', '', 'Visitor phone')); return node; }
function queueRow(request) {
  const row = el('article', 'request-row'); row.dataset.token = request.token;
  const website = el('div', 'request-website'); website.append(link(request.url), el('p', 'request-meta', `Received ${elapsed(request.created, now()).toLowerCase()}`));
  const actions = el('div', 'row-actions'); actions.append(serverButton('Remove', 'quiet', () => openRemove(request.token)), serverButton('Send to robot', 'primary', () => openAssignment(request.token), !canAssign()));
  row.append(visitorIdentity(request), website, el('span', 'request-time', `Expires ${new Date(request.expires).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`), actions); return row;
}
function progressRow(request) {
  const row = el('article', 'request-row'), website = el('div', 'request-website'), robot = robots().find(item => item.station === request.station || item.assignment?.token === request.token || item.activeToken === request.token);
  website.append(link(request.url), el('p', 'request-meta', `Received ${elapsed(request.created, now()).toLowerCase()}`));
  const destination = el('div', 'destination', robot ? robotLabel(robot) : request.station || 'Robot'); destination.append(el('small', '', robot && !responding(robot, now()) ? 'Not responding · visit retained' : requestStatus(request, robots())));
  const action = el('div', 'progress-action'); action.append(el('span', 'status busy', robot ? robotStatus(robot, now()).label : 'In progress'));
  if (robot && canWithdraw(robot)) action.append(serverButton('Withdraw assignment', 'secondary', () => openWithdraw(robot.station, request.token)));
  row.append(visitorIdentity(request), website, destination, action); return row;
}
function historyRequests() {
  const query = $('history-search').value, filter = $('history-filter').value;
  return requests().filter(request => matches(request, query) && (filter === 'all' || (filter === 'text_failed' ? deliveryLabel(request.notification).startsWith('Text failed') : request.status === filter))).sort((a, b) => b.created - a.created);
}
function renderHistory() {
  if (!state.snapshot) return;
  const items = historyRequests(); $('history-count').textContent = `${items.length} request${items.length === 1 ? '' : 's'} in this list`;
  $('truncated-note').hidden = !state.snapshot.truncated; $('export').disabled = !items.length;
  if (!$('history').contains(document.activeElement)) $('history').replaceChildren(...(items.length ? items.map(historyRow) : [empty('No matching activity', 'New website texts and completed NFC cards will appear here.')]));
}
function historyRow(request) {
  const row = el('article', 'history-row'), website = el('div', 'request-website'); website.append(link(request.url), el('p', 'request-meta', new Date(request.created).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })));
  const detail = el('div', 'history-detail', requestStatus(request, robots())); detail.append(el('small', '', robots().find(robot => robot.station === request.station)?.name || request.station || 'Unassigned'));
  const label = deliveryLabel(request.notification), delivery = el('div', `history-detail delivery${label.startsWith('Text failed') ? ' failed' : ''}`, request.status === 'complete' ? label : 'Completion text'); delivery.append(el('small', '', request.status === 'complete' ? request.completed ? `Card ready ${elapsed(request.completed, now()).toLowerCase()}` : '' : 'After verified NFC write'));
  row.append(visitorIdentity(request), website, detail, delivery); return row;
}
function fillSettings() {
  const settings = state.snapshot?.settings; if (!settings) return;
  $('preferred').value = settings.preferred || 'phone'; $('default-phone').checked = Boolean(settings.options?.phone); $('default-qr').checked = Boolean(settings.options?.qr); $('message-intro').value = settings.messageIntro || ''; $('intro-count').textContent = String($('message-intro').value.length);
  $('default-motion').checked = settings.motion === true;
  $('default-beep-volume').value = String(settings.beepVolume ?? 0);
  showVolume($('default-beep-volume'), $('default-beep-volume-value'));
  $('settings-state').textContent = 'Changes affect new visitors.';
}
function openDialog(title, submitText, callback, { unavailable = false } = {}) {
  state.dialog = { callback }; $('dialog-title').textContent = title; $('dialog-content').replaceChildren(); $('dialog-error').hidden = true; $('dialog-submit').textContent = submitText; $('dialog-submit').dataset.unavailable = String(unavailable); $('dialog-submit').disabled = unavailable || state.mutating; $('action-dialog').showModal();
}
function field(label, input) { const node = el('label', 'field', label); node.append(input); return node; }
function check(label, checked, id) { const node = el('label', 'check-row'), input = el('input'); input.type = 'checkbox'; input.checked = checked; input.id = id; node.append(input, document.createTextNode(label)); return { node, input }; }
function openAssignment(token) {
  if (!canAssign()) return announce('No robot is currently available with live status. Refresh or wait for a robot to become free.', true);
  const request = requests().find(item => item.token === token); if (!request || !waiting(request, now())) return announce('This visitor is no longer waiting. Refresh to see their current status.', true);
  const choices = robots().filter(robot => available(robot, now())); let select, confirmation;
  openDialog('Send this visitor', 'Send to robot', async () => {
    if (!confirmation.checked) { $('dialog-error').textContent = 'Confirm the website and phone digits with this visitor first.'; $('dialog-error').hidden = false; return false; }
    return update({ action: 'assign', token, station: select.value }, { success: 'Visitor sent. Waiting for the robot to accept the visit.' });
  }, { unavailable: !choices.length });
  const card = el('div', 'dialog-visitor'); card.append(el('p', 'phone-number', request.phone || 'Phone hidden'), el('p', '', displayURL(request.url))); $('dialog-content').append(el('p', 'dialog-copy', 'Confirm this website and the visible phone digits with the visitor.'), card);
  select = el('select'); select.id = 'assign-robot'; select.required = true;
  for (const robot of choices) { const option = el('option', '', robotLabel(robot)); option.value = robot.station; select.append(option); }
  if (!choices.length) $('dialog-content').append(el('p', 'inline-note', 'No robots are available. Close this dialog and wait for a robot to become free.'));
  else $('dialog-content').append(field('Available robot', select));
  const confirmed = check('I confirmed this visitor’s website and phone digits.', false, 'confirm-visitor'); confirmation = confirmed.input; confirmation.required = true; $('dialog-content').append(confirmed.node, el('p', 'dialog-note', 'The robot must accept this visit before it starts. Do not move this visitor to another robot while sending.'));
}
function openRobot(station) {
  const robot = robots().find(item => item.station === station); if (!robot) return;
  let name, color, enabled, phone, qr, motion, volume, inheritVolume;
  openDialog(`Manage ${robot.name || 'robot'}`, 'Save robot', () => update({
    action: 'robot', station, name: name.value.trim(), color: color.value, enabled: enabled.checked,
    options: { phone: phone.checked, qr: qr.checked },
    motion: motion.value === 'inherit' ? null : motion.value === 'on',
    beepVolume: inheritVolume.checked ? null : volume.valueAsNumber,
  }, { success: 'Robot settings saved. A current visitor finishes before changes apply.' }));
  name = el('input'); name.type = 'text'; name.value = robot.name || robot.station; name.maxLength = 24; name.required = true; name.autocomplete = 'off'; $('dialog-content').append(field('Robot name', name), el('p', 'help', 'Use any label that helps you find it, such as Left side or By the sign. Color is optional.'));
  color = el('select'); color.id = 'robot-color';
  for (const value of ['none', 'blue', 'red', 'green', 'yellow']) { const option = el('option', '', identityColor(value).label); option.value = value; color.append(option); }
  color.value = identityColor(robot.color).value; $('dialog-content').append(field('Name color (optional)', color));
  const service = el('div', 'service-switch'), serviceCheck = check('In service for new visitors', robot.enabled !== false, 'robot-enabled'); enabled = serviceCheck.input; service.append(serviceCheck.node, el('p', 'help', 'Turn off to remove this robot from assignment and self-service after its current visitor.')); $('dialog-content').append(service);
  const group = el('fieldset'); group.append(el('legend', '', 'Visitor options')); const phoneCheck = check('Phone scans this robot’s QR', Boolean(robot.options?.phone), 'robot-phone'), qrCheck = check('Robot camera: visitor taps Scan reply QR', Boolean(robot.options?.qr), 'robot-qr'); phone = phoneCheck.input; qr = qrCheck.input;
  group.append(phoneCheck.node, qrCheck.node, el('p', 'help', 'Turn both off for staff assignment only. Staff assignment remains available when the robot is free and responding.'));

  const personality = el('fieldset');
  const defaults = state.snapshot.settings, overrides = robot.personalityOverrides || {};
  motion = el('select'); motion.id = 'robot-motion';
  for (const [value, label] of [['inherit', `Use booth setting (${defaults.motion ? 'on' : 'off'})`], ['on', 'On'], ['off', 'Off']]) {
    const option = el('option', '', label); option.value = value; motion.append(option);
  }
  motion.value = overrides.motion == null ? 'inherit' : overrides.motion ? 'on' : 'off';
  const inherit = check('Use booth beep volume', overrides.beepVolume == null, 'robot-inherit-beep-volume');
  inheritVolume = inherit.input;
  volume = el('input'); volume.type = 'range'; volume.id = 'robot-beep-volume';
  volume.min = '0'; volume.max = '100'; volume.step = '1';
  const help = el('p', 'help', 'Set beep volume to 0% to mute this robot.');
  help.id = 'robot-beep-volume-help';
  volume.setAttribute('aria-describedby', help.id);
  const volumeSetting = el('div', 'volume-setting'), title = el('div', 'volume-title');
  const label = el('label', '', 'Beep volume'); label.htmlFor = volume.id;
  const value = el('span'); value.setAttribute('aria-hidden', 'true');
  title.append(label, value);
  let chosenVolume = overrides.beepVolume ?? defaults.beepVolume ?? 0;
  const applyVolume = () => {
    volume.disabled = inheritVolume.checked;
    volume.value = String(inheritVolume.checked ? defaults.beepVolume ?? 0 : chosenVolume);
    showVolume(volume, value);
  };
  inheritVolume.addEventListener('change', applyVolume);
  volume.addEventListener('input', () => {
    chosenVolume = volume.valueAsNumber;
    showVolume(volume, value);
  });
  applyVolume();
  volumeSetting.append(title, volume);
  personality.append(el('legend', '', 'Robot personality'), field('Head movement', motion), inherit.node, volumeSetting, help);
  $('dialog-content').append(group, personality, el('p', 'dialog-note', `Last contact: ${elapsed(robot.lastSeen, now())}. Station: ${robot.station}`));
}
function openWithdraw(station, token) {
  const robot = robots().find(item => item.station === station), request = requests().find(item => item.token === token);
  if (!robot || !canWithdraw(robot) || robot.assignment.token !== token) return announce('This assignment has changed. Refresh to see its current status.', true);
  openDialog('Withdraw assignment?', 'Return to waiting list', () => update({ action: 'withdraw', station, token }, { success: 'Assignment withdrawn. Visitor returned to the waiting list.' }));
  const card = el('div', 'dialog-visitor'); card.append(el('p', '', robotLabel(robot)));
  if (request) card.append(el('p', 'phone-number', request.phone || 'Phone hidden'), el('p', '', displayURL(request.url)));
  $('dialog-content').append(card, el('p', 'dialog-copy', 'Return this visitor to the waiting list. This works only before the robot begins NFC. The server refuses if the visit is already active.'), el('p', 'dialog-note', 'Wait for confirmation here before sending this visitor to another robot.'));
}
function openRemove(token) {
  const request = requests().find(item => item.token === token); if (!request) return;
  openDialog('Remove waiting visitor?', 'Remove from queue', () => update({ action: 'cancel', token }, { success: 'Visitor removed from the waiting list.' }));
  const card = el('div', 'dialog-visitor'); card.append(el('p', 'phone-number', request.phone || 'Phone hidden'), el('p', '', displayURL(request.url))); $('dialog-content').append(card, el('p', 'dialog-copy', 'This cancels the unused request, including its personal QR. The visitor can text their website again to start a new request. An active NFC write cannot be removed here.'));
}
function closeDialog() { if (state.mutating) return; $('action-dialog').close(); state.dialog = null; }
$('dialog-close').addEventListener('click', closeDialog); $('dialog-cancel').addEventListener('click', closeDialog);
$('action-dialog').addEventListener('cancel', event => { if (state.mutating) event.preventDefault(); else state.dialog = null; });
$('dialog-form').addEventListener('submit', async event => { event.preventDefault(); if (state.mutating) return; if (await state.dialog?.callback()) closeDialog(); });
$('refresh').addEventListener('click', () => update({ action: 'snapshot' }));
$('queue-search').addEventListener('input', renderLive); $('history-search').addEventListener('input', renderHistory); $('history-filter').addEventListener('change', renderHistory);
for (const tab of document.querySelectorAll('[data-view]')) tab.addEventListener('click', () => {
  state.view = tab.dataset.view; for (const node of document.querySelectorAll('[data-view]')) node.hasAttribute('aria-current') && node.removeAttribute('aria-current'); tab.setAttribute('aria-current', 'page');
  for (const view of document.querySelectorAll('.view')) view.hidden = view.id !== `view-${state.view}`;
});
$('settings-form').addEventListener('input', () => { state.settingsDirty = true; $('settings-state').textContent = 'Unsaved changes'; $('intro-count').textContent = String($('message-intro').value.length); });
$('default-beep-volume').addEventListener('input', event => showVolume(event.target, $('default-beep-volume-value')));
$('settings-form').addEventListener('submit', event => {
  event.preventDefault();
  const preferred = $('preferred').value, options = { phone: $('default-phone').checked, qr: $('default-qr').checked };
  if ((preferred === 'phone' && !options.phone) || (preferred === 'qr' && !options.qr)) {
    announce('Enable the selected self-service option, or choose “Ask staff for a robot” as the main instruction.', true); return;
  }
  const settings = {
    preferred, options, messageIntro: $('message-intro').value,
    motion: $('default-motion').checked,
    beepVolume: $('default-beep-volume').valueAsNumber,
  };
  update({ action: 'settings', settings, applyAll: $('apply-all').checked }, { success: 'Booth settings saved.' });
});
$('export').addEventListener('click', () => {
  const blob = new Blob([exportCSV(historyRequests(), robots())], { type: 'text/csv;charset=utf-8' }), url = URL.createObjectURL(blob), anchor = el('a'); anchor.href = url; anchor.download = `twill-activity-${new Date(now()).toISOString().slice(0, 10)}.csv`; document.body.append(anchor); anchor.click(); anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
});
function updateThemeButton() { const light = document.documentElement.dataset.theme === 'light'; $('theme-toggle').textContent = light ? 'Dark theme' : 'Light theme'; $('theme-toggle').setAttribute('aria-label', `Switch to ${light ? 'dark' : 'light'} theme`); }
$('theme-toggle').addEventListener('click', () => { const theme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'; document.documentElement.dataset.theme = theme; try { localStorage.setItem('stackchan-theme', theme); } catch {} updateThemeButton(); }); updateThemeButton();
$('signout').addEventListener('click', async () => { if (state.busy) return; $('signout').disabled = true; try { const result = await fetch('/admin/logout', { method: 'POST', credentials: 'same-origin', headers: { 'X-Stackchan-Admin': '1' } }); if (!result.ok) throw new Error('Sign-out failed. Try again.'); location.assign('/admin'); } catch (error) { announce(error.message, true); $('signout').disabled = false; } });
const poll = setInterval(() => { if (!document.hidden) update({ action: 'snapshot' }, { quiet: true }); }, 5000);
const clock = setInterval(() => { if (state.snapshot && !document.hidden && !state.busy) { $('last-updated').textContent = `Updated ${elapsed(state.snapshot.now, now()).toLowerCase()}`; renderLive(); } }, 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) update({ action: 'snapshot' }, { quiet: true }); });
window.addEventListener('pagehide', () => { clearInterval(poll); clearInterval(clock); clearTimeout(noticeTimer); });
setBusy(false); update({ action: 'snapshot' });

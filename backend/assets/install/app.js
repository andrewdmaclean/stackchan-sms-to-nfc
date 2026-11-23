// The /install page's buttons: write Twill's software (the built MOD) to a StackChan over USB, or remove it.
// esptool-installer.js is StackChan's own Gallery installer (see UPSTREAM.md); this file is only the page around it.
import { createEsptoolLoader, installModToDevice, removeModFromDevice, DEVICE_OPERATION_STATUS } from './esptool-installer.js'

const $ = id => document.getElementById(id)
// The firmware build the MOD is built for, as the robot reports it (StackChan community v2.0.1 reports 10.0.2+stackchan.2).
const FIRMWARE = document.body.dataset.firmware
const say = (text, error = false) => { $('status').textContent = text; $('status').className = error ? 'error' : '' }
const log = line => { $('log').textContent += line + '\n' }
const progress = value => { $('progress').hidden = value === undefined; if (value !== undefined) $('progress').value = value }

async function run(action) {
  if (!navigator.serial) return say('This browser cannot reach USB devices. Use Google Chrome or Microsoft Edge on a computer.', true)
  for (const button of document.querySelectorAll('button')) button.disabled = true
  $('log').textContent = ''
  try { await action() } catch (error) {
    log(String(error?.stack || error))
    // Closing Chrome's device chooser without picking a port.
    if (error?.name === 'NotFoundError') say('No robot chosen. Nothing was changed.')
    else say(`That didn't work: ${error?.message || error}. Unplug Twill, plug it back in, and try again.`, true)
  } finally {
    progress(undefined)
    for (const button of document.querySelectorAll('button')) button.disabled = false
  }
}

$('install').addEventListener('click', () => run(async () => {
  say("Getting Twill's software...")
  const response = await fetch('install/mod', { cache: 'no-store' })
  if (response.status === 401) return location.reload() // the sign-in expired: show the sign-in form again
  if (!response.ok) throw new Error(await response.text())
  const archive = new Uint8Array(await response.arrayBuffer())
  say('Choose Twill in the list (usually "USB JTAG/serial debug unit").')
  const port = await navigator.serial.requestPort()
  say('Connecting to Twill...')
  const result = await installModToDevice(createEsptoolLoader, port, archive, {
    onLog: log, onPrompt: log,
    onPreflight: ({ firmware }) => firmware.version === FIRMWARE || confirm(`This robot's StackChan firmware is ${firmware.version}, ` +
      `but Twill's software is built for ${FIRMWARE} (StackChan v2.0.1), so it may not start. Install anyway?`),
    onProgress: value => { progress(value); say(`Installing... ${Math.round(value * 100)}%`) },
  })
  if (result.status === DEVICE_OPERATION_STATUS.CANCELLED) return say('Cancelled. Nothing was changed.')
  say("Done! Twill restarts with its red event face. If it doesn't, press its reset button.")
}))

$('remove').addEventListener('click', () => run(async () => {
  if (!confirm("Remove Twill's software and go back to the normal StackChan face?")) return
  say('Choose Twill in the list.')
  const port = await navigator.serial.requestPort()
  say('Removing...')
  await removeModFromDevice(createEsptoolLoader, port, { onLog: log, onPrompt: log })
  say("Removed. Twill restarts with the normal StackChan face.")
}))

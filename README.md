# StackChan SMS to NFC

Twill is a StackChan robot for a conference booth. Visitors send a link by SMS or WhatsApp, and Twill writes
that link onto an NFC card they can take home. Tapping the card on a phone opens the link.

This guide starts with a factory-stock **M5Stack StackChan / M5StackChan CoreS3**. You install the community
StackChan firmware once, then install Twill as a **MOD** (an application on that firmware). The computer is
needed for setup and updates; at the booth the robot needs only power and internet access.

- [Visitor experience and messages](#what-happens-at-the-booth)
- [Full setup from a stock StackChan](#full-setup-from-a-stock-stackchan)
- [Updating Twill or adding another robot](#updating-twill-or-adding-another-robot)
- [Event checklist](#at-the-event)
- [Troubleshooting](#if-something-goes-wrong)
- [Settings](#optional-settings)
- [Firmware recovery](#firmware-version-and-recovery)
- [Removing Twill](#take-it-all-down)

## What happens at the booth

1. Twill looks around and shows a QR code: **"Scan me to text your link!"** With WhatsApp configured, it alternates
   with **"WhatsApp me your link"** on a green background. The phone number is also shown.
2. The visitor scans either code, sends their link, and gets their own QR picture back in the same conversation.
3. They open that picture full screen and show it to Twill's camera. Twill is already looking. If it sees a QR it
   cannot read yet, it holds its head still and says **"QR spotted. Hold it still!"**, or **"Use the QR I sent you!"**
   for an unrelated code. A normal screen tap holds the head still and says **"Hold up your QR code!"**; it opens
   neither a camera preview nor the staff menu.
4. Twill says **"QR read! Getting your link"**, then **"Hold your card on my reader!"** The visitor holds a card
   flat and still until writing and verification finish. A card already on the reader is written immediately.
5. Twill says **"Hold still... writing!"**, writes the link, and reads the card back to verify it. It then shows
   **"Card written! Saving..."** while recording the result.
6. Twill celebrates with a dance, a chirp and a success message, such as **"Yay! Card #1 today!"** The visitor
   gets a thank-you on the same messaging channel, then holds the card near the top or back of their phone to
   open the link. About 3.5 seconds after success, Twill returns to looking for the next visitor.

Twill glances around and chats ("Hi, I'm Twill!", "Text me a link, get a card!") while waiting, and droops into
a nap when the booth is quiet. Showing it a QR or tapping the screen wakes it up. If something goes wrong, it says
what to do next ("QR expired. Send link again!"). Staff controls stay behind the labeled menu button.

There are **two different QR codes** in this experience: the welcome QR on the robot opens a conversation;
the personal QR sent to the visitor is the one the robot reads. Visitors never need to open a menu or a camera
preview. The instructions are displayed on screen; the sounds are short chirps.

For example, sending `https://example.com` produces this reply with the personal QR attached:

```text
Twill here! Got your link: example.com
Open the attached QR full screen (brightness up).
Show it to my camera and hold it steady. Watch my screen for the next step.
When asked, hold your card flat on my reader until I say it is ready.
```

After a verified write, the default thank-you is:

```text
Your card is ready! Hold it near the top or back of your phone to open https://example.com
Card #1 today. Thanks for visiting!
- Twill
```

SMS and WhatsApp use the same instructions. With SMS pictures disabled, the first reply contains an
**"Open your QR"** page link instead of an attachment. If cloud confirmation is temporarily unavailable, the
verified card still works; Twill keeps its receipt and retries later, so the thank-you may arrive later.

## Full setup from a stock StackChan

Follow steps 1–8 in order. Step 6 is optional if you only want SMS.

### 1. Gather the hardware and accounts

- **Robot:** the complete **M5StackChan CoreS3**, including its built-in camera and NFC reader. A bare CoreS3
  board or another StackChan kit does not provide all of this project's hardware. See the
  [M5Stack hardware guide](https://docs.m5stack.com/en/StackChan) for the robot's controls and NFC reader location.
- **USB:** a USB-C **data** cable and reliable power. A charging-only cable powers the robot but cannot install software.
- **Cards:** writable, unlocked **NTAG213, NTAG215 or NTAG216** NFC cards or stickers. Use a spare card for testing;
  writing replaces its existing NDEF content. Bank cards, hotel keys and many conference badges are unsuitable.
- **Phone:** an NFC-capable phone to test the finished card, with SMS and, if enabled, WhatsApp.
- **Computer:** Google Chrome or Microsoft Edge on a desktop/laptop for USB installation. Wi-Fi setup through
  the browser also needs Bluetooth and Web Bluetooth support; Chrome on macOS or Windows is a straightforward option.
- **Network:** a **2.4 GHz** Wi-Fi network with a password and internet access. A phone hotspot you control is
  preferable to conference Wi-Fi with a browser sign-in page. On an iPhone hotspot, enable **Maximize Compatibility**.
- **Developer tools:** [Git](https://git-scm.com/downloads), [Node.js](https://nodejs.org) **22 or newer** (includes npm),
  Bash, and the Twilio CLI. macOS already has Bash. On Windows, use WSL2 or Git Bash for the terminal steps;
  the deploy scripts require Bash. Open the USB installer in Chrome/Edge on Windows itself.
- **Twilio:** an account with funds and an SMS/MMS-capable number in that account. A public booth needs an
  upgraded account; trial accounts restrict who can receive replies. Messages, Functions and storage have usage costs.

### 2. Install the community StackChan firmware

The manufacturer's factory firmware and the community firmware are different. Twill targets community
**v2.0.1**, whose compatibility identifier is **`10.0.2+stackchan.2`**. Use the **M5StackChan CoreS3** build,
which supplies the robot's servo, power, camera and NFC configuration.

1. Record any factory settings you want to keep. Treat this first firmware replacement as a reset: you may need
   to re-enter Wi-Fi and other preferences afterward.
2. Connect the robot directly to the computer with the data cable. Close serial monitors and other tabs using it.
3. In Chrome/Edge, open the official [StackChan firmware installer](https://stack-chan.github.io/stack-chan/web/flash/).
4. Select **M5StackChan CoreS3**, including **Chan** in the name. The generic **M5Stack CoreS3** choice is a different build.
5. Choose the USB connect/write action and select the robot's serial port, usually **USB JTAG/serial debug unit**
   or a similar ESP32 USB serial name. The page may first ask for browser permission to access the port.
6. Check the board and firmware version in the confirmation. This project expects **2.0.1**. If the site now
   offers a different version, use the [pinned v2.0.1 recovery procedure](#firmware-version-and-recovery) below.
7. Confirm installation, leave the cable connected until it completes, and let the robot restart. The ordinary
   community StackChan face/startup screen is expected at this stage; Twill is installed later.

If the robot already has the correct community firmware, skip reflashing it. Once Twill is installed, normal
application updates use the MOD installer and do not require replacing the host firmware.

### 3. Save the robot's Wi-Fi settings

1. Restart the robot and choose **Settings** on its startup screen. On versions using the older startup gesture,
   hold a finger on the touch screen while starting it. Keep the robot in its Settings screen for the next steps.
2. Turn on the computer's Bluetooth, then open the official
   [StackChan preferences page](https://stack-chan.github.io/stack-chan/web/preference/) in Chrome.
3. Choose **Connect with BLE** / **Connect Stack-chan with BLE**, allow Bluetooth access, select **STK**, and connect.
   This is a browser Bluetooth connection; you do not need Wi-Fi configured to make it.
4. Enter the hotspot/network name in **SSID** (`wifi.ssid`) and its password in **Password** (`wifi.password`).
   Optionally set the device display language (`ui.language`) to **English**. Leave the board's servo driver
   on **M5StackChan Servo** (`m5stackchan`).
5. Choose **Save settings** / **Submit** and wait for the success message. Other AI, TTS and MCP token fields
   are not required by Twill's QR-to-card application.
6. Disconnect Bluetooth and restart the robot. Keep the hotspot on. If you use the on-device Wi-Fi settings,
   check that the network reports **Connected** before continuing.

The computer and robot can use different networks, provided both can reach the internet. The phone used to
send a link does not need to join the robot's hotspot. If **STK** is missing, return the robot to Settings,
disconnect other Bluetooth clients, and try again; BLE is not always advertised during normal operation.

### 4. Install the repository and Twilio tools

Open a Bash-compatible terminal. Clone this repository, then install its dependencies:

```sh
git clone https://github.com/andrewdmaclean/stackchan-sms-to-nfc.git
cd stackchan-sms-to-nfc
node --version
npm install
```

`node --version` must report **v22 or newer**. Run the remaining repository commands from this
`stackchan-sms-to-nfc` folder. No Moddable SDK, ESP-IDF installation, or firmware compilation is needed;
the MOD builder is included in this repository.

Install the Twilio CLI using **one** method. On macOS with Homebrew:

```sh
brew tap twilio/brew
brew install twilio
```

Or install it with npm in your terminal environment:

```sh
npm install -g twilio-cli
```

Then sign in and install the Serverless plugin:

```sh
twilio login
twilio plugins:install @twilio-labs/plugin-serverless
twilio profiles:list
twilio phone-numbers:list
```

Use the Account SID and Auth Token from the [Twilio Console](https://console.twilio.com/) when login prompts
for them. Confirm that the active CLI profile belongs to the account that owns your booth number. If you have
multiple profiles, select the right one with `twilio profiles:use YOUR_PROFILE_NAME`. Existing `TWILIO_*`
credential environment variables can override the active profile; use one consistent account.

If you are new to Twilio, create an account at [twilio.com/try-twilio](https://www.twilio.com/try-twilio), verify
your email and phone, upgrade for public use, and buy an SMS/MMS-capable number under **Phone Numbers → Manage →
Buy a number**. Record it in **E.164** format: `+`, country code and digits, such as `+15555550100`.

Complete the registration for your number type before expecting replies to be delivered:

| Number/channel | Required setup |
| --- | --- |
| US/Canada toll-free SMS/MMS, such as an 866 number | [Toll-free verification](https://www.twilio.com/docs/messaging/compliance/toll-free/console-onboarding). This is the registration for this booth's toll-free number. |
| US local number sending to US phones | [A2P 10DLC](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc/quickstart), including its brand/campaign and number association. |
| WhatsApp | A registered WhatsApp sender; see step 6. SMS registration does not enable WhatsApp. |

### 5. Deploy the Twilio backend

Replace the example number below with the number shown in your account. Deploying connects its incoming SMS
webhook to Twill, so use the intended booth number.

```sh
npm run deploy -- +15555550100
```

The script creates/reuses:

- A Twilio Serverless service named **stackchan-event**, containing the messaging, QR, claim, completion and installer endpoints.
- A Twilio Sync service and maps for requests, one-time tokens and daily card counts.
- A private device token and a separate staff password in `.deploy/event/.env`.
- `robot/config.js`, containing this backend's address and the robot's configuration.
- The built MOD, hosted privately with a staff install page at `https://YOUR-SERVICE.twil.io/install`.

The first run deploys twice because the backend address must exist before the MOD can be built for it. Later
runs reuse the deployment and settings. Wait for the final **Backend live** and **Set up Twill in Chrome** lines.
Save the install URL and staff password; the password is also the value after `EVENT_STAFF_PASSWORD=` in
`.deploy/event/.env`. The script updates the SMS webhook; it leaves voice-call handling as it was.

**Card writing is enabled by default on a fresh install.** An existing explicit `enableNFCWrite: false`
setting is preserved for developers who deliberately use scanning-only mode. If reusing an older checkout,
check that setting in `robot/config.js` and change it to `true` if you want cards written. Preserve the generated
file's first-line comment, host and token when editing it.

**Check routing if the number was used by another app.** In the number's Messaging configuration, incoming
messages must reach the deployed **`https://YOUR-SERVICE.twil.io/sms`** URL using **HTTP POST**. An assigned
TwiML App or a Messaging Service's inbound integration can override the number's own webhook. If the deploy
prints an SMS-app warning, update that app's messaging Request URL to this endpoint or remove its assignment.
For a Messaging Service, use **Defer to sender's webhook**, or configure the service's inbound URL to the same
`/sms` endpoint. Keep any A2P registration/number association in place.

### 6. Enable WhatsApp and its green welcome QR (optional)

If your sender already shows **ONLINE**, start at item 4. The same registered phone number can handle both
SMS and WhatsApp, or you can use a separate WhatsApp sender in the same Twilio account.

1. In Twilio Console, open **Messaging → Senders → WhatsApp Senders → Create new sender**.
2. Select your number and complete **Continue with Facebook** / Meta's signup. You need permission to manage
   the Meta Business Portfolio and WhatsApp Business Account you select/create. Enter the requested business
   profile/display name and verify the phone number by the offered SMS or voice method. Follow the migration
   instructions if the number is already registered with another WhatsApp product.
3. Complete the registration shown in Console and wait for the sender to report **ONLINE**. See
   [Twilio WhatsApp self sign-up](https://www.twilio.com/docs/whatsapp/self-sign-up) for the current screens and
   account requirements. This deployment uses registered senders, rather than the shared WhatsApp Sandbox.
4. Open the existing `.deploy/event/.env` in your editor and add or update **one** line, using your registered
   sender number. Preserve the other lines and secrets:

   ```dotenv
   EVENT_WHATSAPP_NUMBER=+15555550100
   ```

5. Run `npm run deploy -- +15555550100` again, using your **SMS booth number** as the command argument even if
   the WhatsApp sender uses a different number.
6. Confirm that deployment prints **WhatsApp to … now gets a claim QR too**. It checks the sender is ONLINE,
   sets its inbound callback to the same `/sms` endpoint using POST, and includes the green welcome QR in the MOD.

If this preflight says **Enable WhatsApp … before deploying**, finish the sender registration or temporarily
remove the `EVENT_WHATSAPP_NUMBER` line to deploy SMS alone. Changing the environment variable does not
register a WhatsApp sender. Once a registered sender is connected, deleting that line also does not restore
its previous callback; full removal below restores the saved callback.

The visitor must press **Send** in WhatsApp after opening the welcome QR. That inbound message opens the
24-hour reply window used for the personal QR and thank-you, so this visitor-initiated flow needs no outbound
message template. Delayed completion thank-yous are skipped once that window has passed.

### 7. Install Twill on the robot over USB

1. Keep the hotspot on and connect the robot to the computer with the data cable. Close the firmware flasher,
   serial terminals and any other browser tab connected to the USB port.
2. Open the **`https://YOUR-SERVICE.twil.io/install`** URL printed by deployment in Chrome/Edge on the computer.
   This computer does not need the repository or Twilio CLI.
3. Sign in with the staff password. Copy only its value, without `EVENT_STAFF_PASSWORD=`. The sign-in lasts 12 hours.
4. Choose **Install Twill's software**, then choose the robot in the USB device list.
5. The installer checks the firmware before writing. It expects **`10.0.2+stackchan.2`**. If it asks about a
   different firmware, cancel and use the [firmware instructions](#firmware-version-and-recovery) to match versions.
6. Leave USB connected until the installer reports **Done!** Twill restarts into the event face and begins looking
   for QR codes. If it does not restart automatically, press the robot's reset button.

The installer writes the MOD application; it does not provision Wi-Fi. A successful USB install alone does not
prove that the robot can reach Twilio. Use the complete test in the next step to verify that.

### 8. Verify the whole experience before using it at the booth

1. Let Twill show the **SMS welcome QR**. Scan it with your phone, send a short test URL such as
   `https://example.com`, and check that the personal QR reply arrives. You can also text the displayed number directly.
2. Open the reply's QR picture full screen, turn brightness up and hold the entire code about **10–20 cm** from
   Twill's camera. Move slowly to adjust distance and avoid glare. He scans automatically. An ordinary screen tap
   should steady his head and show **"Hold up your QR code!"**, without opening a menu or preview.
3. Check for **"QR read! Getting your link"**, then **"Hold your card on my reader!"** Keep cards off the reader
   until this prompt during the first test, so you can verify it. A suitable card already resting there skips the prompt.
4. Hold a writable test card flat against the reader area. Keep it there through **"Hold still... writing!"** until
   the success message. The head motors rest during network and NFC work.
5. Remove the card. Hold it near the phone's NFC antenna (usually the top/back) with the phone awake and NFC enabled
   where required. Confirm that the notification opens **the URL you sent**.
6. Check that a thank-you arrives in the same conversation, unless thank-yous have been disabled. Confirm that
   Twill returns to looking for the next guest and that a normal screen press still does not reveal the staff menu.
7. If WhatsApp is enabled, wait for the **green "WhatsApp me your link"** welcome screen and repeat this complete
   test in WhatsApp with a **new personal QR**. A personal QR writes one card; send the URL again for another test.

If Twill displays the URL after scanning and never asks for a card, check for an existing
`enableNFCWrite: false` in `robot/config.js`. Set it to `true`, redeploy and reinstall the MOD.

## Updating Twill or adding another robot

For code or configuration changes, run from this repository:

```sh
npm install
npm test
npm run deploy -- +15555550100
```

Then reopen the same `/install` page and choose **Install Twill's software** on **each robot**. A deployment
updates the hosted backend and MOD download; it does **not** update a robot already running the previous MOD.
Keep the host firmware version unchanged unless you are deliberately updating the firmware and MOD builder together.

To set up another stock robot, repeat the firmware and Wi-Fi steps, then install from the same hosted page.
Each robot generates its own persistent station ID, so the same MOD can be installed on multiple robots.

Keep a private backup of `.deploy/event/` and the customized `robot/config.js` on the deployment computer.
They contain the service identifiers, credentials, settings and original messaging callbacks needed to manage
or remove this deployment. Keep using the same Twilio account/profile and deployment folder for updates.

## At the event

- Plug Twill into USB power and use a hotspot you control.
- Do one full test (send link, scan QR, hold card, open link) on each enabled messaging channel after setting up.
- Bring spare NTAG cards. Cards can be rewritten.
- Keep the install page link and staff password handy, in case Twill needs reinstalling.
- Staff controls are behind the **menu** button at the top of Twill's screen (**Restart**, **Stop
  event**). Visitors never need them.
- Regular screen presses show scanning guidance. They do not open the staff menu or a camera preview.
- Every reply and thank-you is a normal outgoing message; picture messages cost more than plain texts.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| No robot appears in Chrome's USB chooser | Try a known data cable and a direct USB port. Close other flashers/serial monitors, reconnect, and check the M5Stack hardware guide for your board's USB driver or download-mode procedure. With WSL, do the browser installation in Windows Chrome/Edge. |
| **STK** is missing from the Bluetooth chooser | Restart into the robot's **Settings** screen, enable Bluetooth on the computer, disconnect other BLE clients and reopen the preferences page. Wi-Fi setup over BLE needs Web Bluetooth support. |
| No reply after sending a link | Check the number's registration and Twilio Messaging logs, trial-recipient restrictions, any `EVENT_ALLOWED_SENDERS` setting, and whether an old TwiML App/Messaging Service overrides the `/sms` webhook. |
| WhatsApp opens, but no QR reply arrives | Press **Send** with an actual URL; opening the chat alone sends nothing. Check the sender is ONLINE and its inbound callback is the deployed `/sms` URL using POST. The shared Sandbox is not configured by this deploy script. |
| **Enable WhatsApp … before deploying** | The configured sender is not ONLINE in the CLI's account. Complete registration or remove the optional environment line to deploy SMS alone. |
| Twill shows the normal StackChan face, not the red one | The software didn't install or load. Install it again from the install page (or run `npm run deploy` first if you changed anything). |
| The install page asks you to sign in again | Your staff sign-in expired (it lasts 12 hours). Sign in and choose **Install** again. |
| The install page asks about a different firmware | Cancel and match the host to `10.0.2+stackchan.2` using the firmware section below. Firmware and the MOD builder need matching versions. |
| A QR is read, then the URL appears without a card prompt | An existing `enableNFCWrite: false` selects scanning-only mode. Change it to `true`, redeploy, and reinstall. Fresh installs enable writing by default. |
| Card writing begins without asking you to hold a card | A suitable card was already on the reader. Keep cards off the reader if you want to test the prompt. |
| Twill restarts | When it comes back it shows "Reset at: ..." with the step it was on. Note it (and see the log below). |
| The QR on the phone isn't read | Watch Twill's balloon ("QR spotted. Hold it still!"). Open the QR full screen, turn brightness up, and hold the entire code in view about 10-20 cm from the camera. |
| "Waiting for camera..." | The camera has not returned an image. Use the labeled menu button to Restart; if it continues, note the serial log. |
| "Saving cards. Try again soon." | Twelve written cards are waiting for cloud confirmation. Check Wi-Fi; Twill retries and resumes writing once confirmations can be saved. Already written cards still work. |
| "Use the QR I sent you!" | Show the personal QR Twill sent back, rather than an unrelated QR or Twill's welcome QR. |
| "Hold it still and tap again!" | Writing needs the card held flat and still. The visitor doesn't need to show the QR again. |
| "That card is locked tight!" / "Hmm, that card won't work." | Use a writable NTAG213, NTAG215 or NTAG216 card. Hotel keys, badges and bank cards don't work. |
| "QR expired. Send link again!" / "That QR was already used!" | Codes last 24 hours and write one card. The visitor sends their link again for a new one. |
| "My key is wrong. Get staff!" | Twill's software is from an older deploy. Install it again from the install page. |
| "Oops! A hiccup. Try again?" | Check the hotspot and internet access, wait for Twill to return to scanning, then show the personal QR again. A screen tap only shows guidance. |
| You deployed new code, but the robot still behaves as before | Install the new MOD from `/install` over USB. Deployment alone does not update the robot. |
| You want the robot back to normal | Choose **Remove Twill's software** on the install page. |

For USB install failures, open **Details** on the install page and save the log. For messaging failures, open
**Monitor → Logs → Messaging** in Twilio Console and inspect the failed message's error code; use the service's
Function logs for webhook errors. Note the exact screen message and firmware version when reporting a robot issue.

Serial output depends on the host firmware build. On a Mac, close USB browser connections before collecting
available output with `cat /dev/cu.usbmodem* | tee twill.log` (use the specific port if several match; Ctrl-C stops
capture). Some release builds do not expose the MOD's `trace()` lines as plain serial text. For deeper diagnostics,
see the upstream [debugging instructions](https://github.com/stack-chan/stack-chan/blob/v2.0.1/firmware/docs/flashing-firmware.md#debugging).

## Optional settings

**Backend**, in `.deploy/event/.env` (run `npm run deploy -- +15555550100` again to apply):

| Setting | Default | What it does |
| --- | --- | --- |
| `EVENT_MMS` | `on` | Send the SMS QR as a picture. `off` sends a QR page link instead. WhatsApp always gets a picture. |
| `EVENT_WHATSAPP_NUMBER` | disabled | Registered WhatsApp sender in E.164 format. Adds the green welcome QR and connects the sender webhook when deploying. |
| `EVENT_THANK_YOU_SMS` | `on` | Send the visitor their link and card number on the same channel after writing. |
| `EVENT_TIMEZONE` | `America/Vancouver` | Which day a card counts toward ("card #N today"). |
| `EVENT_ALLOWED_SENDERS` | anyone | Comma-separated phone numbers allowed to use it. |
| `EVENT_STAFF_PASSWORD` | random | The sign-in for the hosted install page. Changing it signs everyone out. |

**Robot**, in the generated `robot/config.js` (then redeploy and install the MOD again):

| Setting | Default | What it does |
| --- | --- | --- |
| `enableNFCWrite` | `true` | Write and verify the card after reading the guest's QR. Set explicitly to `false` for a scanning-only test; that mode displays the link and does not ask for a card. |
| `napAfterSeconds` | `180` | Idle time before napping with servos off. Scanning continues at a slower pace. |
| `motion` | `true` | Set to `false` to keep the head servos untouched. |
| `sound` | `true` | Set to `false` to silence personality chirps. |
| `volume` | `0.3` | Chirp volume, from 0 to 1. |
| `motionSensitivity` | `0.1` | Fraction of sampled camera pixels that must change before Twill notices movement. |

Deployment preserves explicit values, including `false` and `0`. Existing scanning-only installs stay
scanning-only until you change `enableNFCWrite` to `true`. Keep the generated first-line comment and backend
credentials when editing this file; do not replace it wholesale with the example. See [robot/config.example.js](robot/config.example.js).

## How it works

There are two parts:

- **`robot/`**: the software that runs on Twill. It's a StackChan **MOD**, an add-on installed on top of the
  standard StackChan firmware (no custom firmware). It runs the camera, NFC reader, head and face. QR codes
  are read on the robot, and no camera images leave it.
- **`backend/`**: the Twilio side (Serverless Functions, with Sync as storage). It receives the texts, sends
  the QR pictures, gives Twill the link when it reads a code, numbers each card and sends the thank-you.
  The same service hosts Twill's software and the install page (`/install`).

| Step | What happens |
| --- | --- |
| Visitor texts a link | The backend saves it with a random one-time code and replies with that code as a QR picture. |
| Twill reads the QR | Twill sends the code to the backend and gets the link, reserved for this robot for 2 minutes. |
| Card written and checked | Twill tells the backend, which records the card and texts the visitor. |

The QR code holds only the one-time code, never the link or the phone number. Codes expire after 24 hours.
If a completion request fails, Twill saves a queue of verified card receipts and retries them before the next
guest. A later write cannot overwrite an earlier receipt. Recovery does not write the cards again. A delayed
receipt can finish after the short reservation ends if that reservation has not been replaced by another claim.

## Firmware version and recovery

The MOD builder is pinned to [StackChan community v2.0.1](https://github.com/stack-chan/stack-chan/releases/tag/v2.0.1)
and Moddable SDK **10.0.2**. The robot must report **`10.0.2+stackchan.2`**; this is a compatibility identifier,
so it looks different from the product release number **2.0.1**. The
[vendored builder notes](scripts/vendor/stackchan/UPSTREAM.md) identify the exact source revision.

If the official web flasher still offers **2.0.1**, use the board-selection steps above. If it has moved on,
you can install the pinned release without compiling firmware:

1. Download **`stack-chan-firmware-v2.0.1.zip`** from the v2.0.1 release's **Assets** and extract it.
2. Locate the **`m5stackchan_cores3`** binary directory, under `tech.moddable.stackchan`. Use this exact board's
   files; the generic `m5stack_cores3` directory is different.
3. Close other USB connections and open the [Espressif web flasher](https://espressif.github.io/esptool-js/)
   in desktop Chrome/Edge. Connect to the robot's USB serial port.
4. For a clean conversion/recovery, use **Erase Flash**. This clears the current firmware, saved Wi-Fi, settings
   and MODs; you will restore Wi-Fi and Twill afterward. Do not use this step for an ordinary Twill update.
5. Add these **three files from the same v2.0.1 board directory**, with the hexadecimal addresses shown:

   | File | Flash address |
   | --- | --- |
   | `bootloader.bin` | `0x0` |
   | `partition-table.bin` | `0x8000` |
   | `xs_esp32.bin` | `0x10000` |

6. Choose **Program** and wait until all three files finish writing. Disconnect the flasher and reset the robot.
7. Repeat [Wi-Fi setup](#3-save-the-robots-wi-fi-settings), then [install Twill](#7-install-twill-on-the-robot-over-usb).
   The Twill installer should now accept the firmware without a mismatch prompt.

These addresses come from the pinned release's
[M5StackChan CoreS3 manifest](https://github.com/stack-chan/stack-chan/blob/v2.0.1/web/flash/manifest_esp32_m5stackchan_cores3.json).
Changing to a different host version requires updating and validating the MOD builder and installer compatibility
check together; accepting a mismatch prompt alone does not establish compatibility.

## For developers

```sh
npm test
```

| Folder | Contents |
| --- | --- |
| `robot/` | The MOD: `mod.js` (screens, timing, faces), `controller.js` (card and QR flow), `look-around.js` (head), `text-me-screen.js`, `qr-decoder.js`, `http.js`, and `vendor/` (QR decoder, NFC driver, certificate) |
| `backend/` | `handlers.cjs` and `store.cjs` (logic and storage), `functions/` (the Twilio Functions, including `install.js` and the staff-only MOD download `install/mod.js`), `assets/install/` (the install page's USB installer, from StackChan), `deploy.sh`, `remove.sh` |
| `scripts/` | What the npm commands run. `build-robot.cjs` builds the MOD with StackChan's MOD builder in `vendor/stackchan/` |
| `tests/` | Tests |

`npm run build` builds the MOD on its own (into `.artifacts/sms-to-nfc.xsa`) without deploying.

Every message bubble on Twill's screen is limited to 28 characters: longer text makes the firmware run out of
drawing space and restart. The tests check every line Twill says.

Twill's moves are in `robot/look-around.js`: `dance()`, `wiggle()`, `stretch()` and `doze()` are lists of
`[pitch, yaw, seconds]` poses, so they are easy to tune. Negative pitch looks up. Keep routines short (about 2 s)
to spare the servos. They never run during NFC or network work, when the servos are switched off.

## Keep private

`.deploy/event/.env`, `robot/config.js` and the built file in `.artifacts/` contain the robot's access token. They are
already excluded from git. On Twilio the built file is a private asset, served only to staff signed in at
`/install`; the install page's scripts are public.

## Take it all down

**Remove only the robot application:** open `/install`, sign in, choose **Remove Twill's software**, select the
robot's USB port and wait for completion. The robot returns to the community firmware's normal face; this
does not reinstall the manufacturer's original factory firmware. For that, follow the
[M5Stack firmware instructions](https://docs.m5stack.com/en/StackChan).

**Remove the hosted backend too:** first remove the MOD from each robot while the install page still exists,
then run from the original deployment checkout and Twilio CLI account:

```sh
npm run remove
```

This restores the saved original SMS webhook and, when configured, WhatsApp sender webhook. It deletes the
Serverless and Sync services (including saved requests, card counts and the install page), then deletes local
`.deploy/event/` state. It does not release the phone number or unregister the WhatsApp sender. Restore any
TwiML App or Messaging Service routing you changed manually during setup separately.

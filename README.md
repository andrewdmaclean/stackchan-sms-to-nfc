# StackChan SMS to NFC

Twill is a StackChan robot for a conference booth. Visitors send a link by SMS or WhatsApp, and Twill writes
that link onto an NFC card they can take home. Tapping the card on a phone opens the link.

This guide starts with a factory-stock **M5Stack StackChan / M5StackChan CoreS3**. You install the community
StackChan firmware once, then install Twill as a **MOD** (an application on that firmware). The computer is
needed for setup and updates. At the booth the robot needs only power and internet access.

- [Visitor experience and messages](#what-happens-at-the-booth)
- [Full setup from a stock StackChan](#full-setup-from-a-stock-stackchan)
- [Updating Twill or adding another robot](#updating-twill-or-adding-another-robot)
- [Event checklist](#at-the-event)
- [Troubleshooting](#if-something-goes-wrong)
- [Settings](#optional-settings)
- [Firmware recovery](#firmware-version-and-recovery)
- [Removing Twill](#take-it-all-down)

## What happens at the booth

The default flow lets visitors use their own phone to send a website to a robot.

1. Choose a free robot and scan the welcome QR on its screen with your phone. The welcome page opens an SMS draft. Tap **Open text message** if your messaging app stays closed.
2. Paste or type the website address under **Paste your website link here:** and press **Send**. Sending the website address by itself also works. Invalid website input receives a correction message.
3. Tap the link in the reply that asks you to confirm your robot. On that page, find the name shown on your robot’s screen and tap **Send to [robot name]**.
4. The robot shows **Place your NFC card flat on my head**. An NFC card means a card with an NFC sticker attached. Remove any NFC card already there, then place the visitor’s card. **Back** and confirmed cancellation are available before writing.
5. Keep the card flat and still while the robot saves the website and verifies it by reading it back.
6. When the robot shows **NFC card ready!**, take your card. The robot returns home for the next visitor. Close your phone’s camera, unlock the phone and hold the card near its top or back to test it.

Staff can assign a waiting visitor to a free responding robot at `/admin`. With the reply QR option enabled, the visitor can open **Use a reply QR instead** from the confirmation page, then tap **Scan reply QR** on a free robot and show its camera the QR. If reply QR is the primary flow, the SMS reply includes the QR picture or a link to it. The camera screen has a live preview and **Back to start**. At 35 seconds it offers **More time**. Without a scan or extension it returns home at 45 seconds.

If the original robot is unavailable or the reply opens in a different browser, the confirmation page can offer other free robots by name. Before moving an active visit to another robot, cancel on the original robot and wait for confirmed release. A second request from the same sender cannot occupy another robot while their first visit is active.

### Staff admin

Open the deployed `/admin` page on desktop, tablet or mobile. Use the same staff password as `/install`, stored privately in `.deploy/event/.env`. Sessions last 12 hours. The dashboard displays masked visitor phone numbers.

- **Live booth** shows the robots that have checked in, their last contact, active visits and battery readings on supported hardware. Older values appear as **Last battery reading**. Staff can pause or resume a robot, give it a name and color, or use silent **Identify** on a free robot. Choose names that match the physical setup, such as “By the sign.”
- **Waiting visitors** lets staff confirm the website and visible phone digits before selecting an available robot. An assignment stays **Sending** until that robot accepts. Staff can use **Withdraw assignment** to return the visitor to the queue before the robot activates the visit, including when the robot disconnects.
- **Recent activity** lets staff search and filter 24 hours of retained requests, check completion-text status and export the results as CSV. The dashboard loads up to 500 recent records. Daily card sequence numbers can contain gaps.
- **Settings** controls the primary visitor flow, which options appear on each robot, the optional intro in the first reply, head movement and beep volume. Set beep volume to **0%** for silent operation. Individual robots can override movement and volume. Staff can send to any free, enabled, responding robot even when a self-service flow is active.

A robot is responding if it checked in within the last 20 seconds. An interrupted write keeps its reservation for staff review. If the robot shows **Visit interrupted**, test or set aside the NFC card before confirming **Staff: release visit**. If the card already works, remove the released request from the admin queue to avoid a second write. Verified receipts can retry after a restart without writing again.

A robot without saved Wi-Fi shows **Wi-Fi not connected**. Staff reach host Settings by briefly pressing **RST**, then tapping **Settings** within three seconds of startup. The battery/menu bar is hidden during the visitor app.

With completion texts enabled, the visitor receives this message after a verified write.

```text
Your NFC card is ready!

1. Unlock your phone.
2. Hold the NFC card near the top or back of your phone.
3. If a website notification appears, tap it.

Your website:
https://example.com

NFC card #1 (2026-01-01). Thanks for visiting!
- Twill
```

Close the phone's Camera before trying NFC. Android may require NFC to be enabled. Phone notification behavior differs by OS/version, so the instruction is conditional.

Completion messages go to the original sender of each request, independent of which robot finishes first. The backend reconciles uncertain sends before retrying. Carrier delivery is best effort.

The phone pairing flow uses SMS. With a WhatsApp sender configured, WhatsApp visitors can use a reply QR or ask staff for assignment, depending on booth settings. With SMS pictures disabled, SMS replies that include a QR use an **Open your QR** link.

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

1. Briefly press **RST** and tap **Settings** on the startup screen within **3 seconds**. Keep the robot in its
   Settings screen for the next steps. This is also the maintenance entry point after Twill is installed; its
   visitor screens hide and disable the top battery/menu bar.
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
| US/Canada toll-free SMS/MMS, such as an 866 number | [Toll-free verification](https://www.twilio.com/docs/messaging/compliance/toll-free/console-onboarding). |
| US local number sending to US phones | [A2P 10DLC](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc/quickstart), including its brand/campaign and number association. |
| WhatsApp | A registered WhatsApp sender; see step 6. SMS registration does not enable WhatsApp. |

### 5. Deploy the Twilio backend

Replace the example number below with the number shown in your account. Deploying connects its incoming SMS
webhook to Twill, so use the intended booth number.

```sh
npm run deploy -- +15555550100
```

The script creates/reuses:

- A Twilio Serverless service named **stackchan-event**, containing the messaging and robot APIs plus the welcome, pairing, admin and installer pages.
- A Twilio Sync service and maps for visitor requests, robot status, claims, daily card counts and staff sessions.
- A private device token, pairing secret and staff password in `.deploy/event/.env`.
- `robot/config.js`, containing this backend's address and the robot's configuration.
- The built MOD, hosted privately with a staff install page at `https://YOUR-SERVICE.twil.io/install`.

The first run deploys twice because the backend address must exist before the MOD can be built for it. Later
runs reuse the deployment and settings. Wait for the final **Backend live** and **Set up Twill in Chrome** lines.
Save the admin URL, install URL and staff password. The password is also the value after `EVENT_STAFF_PASSWORD=` in
`.deploy/event/.env`. The script updates the incoming SMS webhook.

The generated robot welcome QRs use this deployment’s `/start` page by default. To use a shared HTTPS link
for click tracking, set `EVENT_WELCOME_URL` to a link that forwards the `r` and `qr` query parameters to
`https://YOUR-SERVICE.twil.io/start`. Check that the redirect preserves them by scanning each robot’s on-screen
QR and confirming that the phone opens the expected welcome flow. For phone pairing, the identifier in each
robot’s current QR identifies that robot. A shared printed QR can link to `/start` for general instructions.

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

### 6. Enable WhatsApp replies (optional)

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
6. Confirm that the deployment validated your sender and set its inbound callback to the same `/sms` endpoint
   using POST. Send a test WhatsApp message that includes a website and check that the reply matches your booth’s settings.

If this preflight says **Enable WhatsApp … before deploying**, finish the sender registration or temporarily
remove the `EVENT_WHATSAPP_NUMBER` line to deploy SMS alone. Changing the environment variable does not
register a WhatsApp sender. Once a registered sender is connected, deleting that line also does not restore
its previous callback; full removal below restores the saved callback.

The visitor must press **Send** in WhatsApp after opening a WhatsApp chat link. That inbound message opens the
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
6. Leave USB connected until the installer reports **Done!** Twill restarts into the visitor welcome flow.
   If it does not restart automatically, briefly press **RST**. The welcome screens include the robot QR
   and, when enabled for that robot, **Scan reply QR**.

The installer writes the MOD application; it does not provision Wi-Fi. A successful USB install alone does not
prove that the robot can reach Twilio. Use the complete test in the next step to verify that.

### 8. Verify the whole experience before using it at the booth

1. Open `/admin`. Check that your robot appears as responding, has the right name and options, and shows a battery reading if the hardware reports one.
2. Select the phone-scan flow and scan the robot’s welcome QR with your phone. In the SMS draft, add `https://example.com` and send it. Open the reply link and tap **Send to [robot name]** for the matching robot. Send `hello` separately to check the correction message.
3. Wait for **Place your NFC card flat on my head**, then put a writable NFC card there. Keep it flat and still during **Saving and checking**. Take it when **NFC card ready!** appears and check that the robot returns home.
4. Close Camera, unlock the phone and hold the NFC card near the top or back. Enable NFC on Android if needed. If a website notification appears, tap it. Check that the phone opens the website you sent and, with completion texts enabled, that your phone receives the confirmation.
5. If using the reply QR option, open a fresh personal QR full screen. Tap **Scan reply QR** on the robot. Use the camera preview to line up the entire QR about 10–20 cm away. Check that **Back to start** exits. Start again to test **More time** at 35 seconds and the return home at 45 seconds without input. An unused, unexpired QR should still work afterward.
6. Test staff assignment by sending a new website, opening **Waiting visitors** and selecting a free robot after confirming the website and phone digits. At NFC placement, try **Back** and **Keep going**. To move a visit before writing starts, choose **Cancel visit**, wait for release and assign it again. Check that a card left on the reader has to be removed before a fresh placement.
7. With two or more phones and robots, text different websites, start visits on different robots and finish them in reverse order. Each NFC card and completion text should match its original request. Pause or power off one idle robot and check that staff can still assign to the remaining free robots.
8. Test the welcome options and sound for your booth. Disabling reply QR removes **Scan reply QR**. Setting beep volume to **0%** and clearing any robot-level volume override makes the robot silent. Check that normal taps leave the system menu hidden. For maintenance, briefly press **RST** and choose **Settings** within three seconds.

These are physical-device checks to carry out before the event. A successful build or automated test run alone
cannot confirm the actual preview colors, touch targets, hidden bar or head movement.

If Twill displays the website and never asks for a card, check for an existing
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
- Do one full test from the welcome QR to opening the written card on a phone. Test each enabled flow and messaging channel and check every robot before putting it into service.
- Bring spare NTAG cards. Cards can be rewritten.
- Keep the install page link and staff password handy, in case Twill needs reinstalling.
- For maintenance, briefly press **RST**, then tap **Settings** on the startup screen within **3 seconds**.
  The top battery/menu bar is hidden and disabled while Twill runs; there is no ordinary menu access.
- Keep **Booth Control** open to check last contact, battery readings, assignment and completion status. An idle robot can be paused or powered off while other free robots continue to accept visits.
- Every reply and thank-you is a normal outgoing message; picture messages cost more than plain texts.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| No robot appears in Chrome's USB chooser | Try a known data cable and a direct USB port. Close other flashers/serial monitors, reconnect, and check the M5Stack hardware guide for your board's USB driver or download-mode procedure. With WSL, do the browser installation in Windows Chrome/Edge. |
| **STK** is missing from the Bluetooth chooser | Restart into the robot's **Settings** screen, enable Bluetooth on the computer, disconnect other BLE clients and reopen the preferences page. Wi-Fi setup over BLE needs Web Bluetooth support. |
| No reply after sending a link | Check the number's registration and Twilio Messaging logs, trial-recipient restrictions, any `EVENT_ALLOWED_SENDERS` setting, and whether an old TwiML App/Messaging Service overrides the `/sms` webhook. |
| WhatsApp opens, but no reply arrives | Press **Send** with a website address. Check that the registered sender is ONLINE and its inbound callback is the deployed `/sms` URL using POST. |
| **Enable WhatsApp … before deploying** | The configured sender is not ONLINE in the CLI's account. Complete registration or remove the optional environment line to deploy SMS alone. |
| Twill shows the normal StackChan face instead of the welcome QR | The software didn't install or load. Install it again from the install page (or run `npm run deploy` first if you changed anything). |
| The install page asks you to sign in again | Your staff sign-in expired (it lasts 12 hours). Sign in and choose **Install** again. |
| The install page asks about a different firmware | Cancel and match the host to `10.0.2+stackchan.2` using the firmware section below. Firmware and the MOD builder need matching versions. |
| The website appears without a card prompt | An existing `enableNFCWrite: false` selects scanning-only mode. Change it to `true`, redeploy and reinstall. Fresh installs enable writing by default. |
| Card writing begins without asking you to hold a card | The current flow requires two clear reads with no NFC card before accepting fresh placement. If an old build starts writing immediately, update the MOD. |
| Twill restarts | The previous step is saved for staff logs; verified receipts retry after restart. Repeated resets need staff attention. |
| A welcome QR opens a page saying the robot is unavailable | Check that the robot has checked in recently and is free and enabled in **Booth Control**. Try a current QR from a free robot. If you already sent the website, open the reply link to pick another robot or ask staff to assign the waiting request. |
| The robot camera doesn't read the QR on the phone | Tap **Scan reply QR** and open the personal QR from the reply full screen. Use the preview to line up the entire code about 10–20 cm from the camera. Keep it steady and adjust the screen angle to reduce glare. |
| The preview returned to the welcome screen | **Back to start** and 45 seconds without a successful scan both exit. Tap **Scan reply QR** to try again. An unused, unexpired QR still works on another free robot with reply QR enabled. |
| You cannot find the menu or battery bar | They are hidden and disabled during Twill operation. For maintenance, briefly press **RST** and tap startup **Settings** within **3 seconds**. |
| "Camera is not ready" | The camera has not returned an image. Briefly press **RST** to restart; for maintenance, tap **Settings** on the startup screen within **3 seconds**. If it continues, note the serial log. |
| **Saving previous NFC cards** | Check Wi-Fi. Twill retries saved confirmations and resumes accepting visits when it can clear the queue. Already verified cards remain readable. |
| A pairing link or personal QR has expired | Pairing links are valid for 30 minutes and personal reply QRs for 24 hours. Text the website again for a fresh reply. |
| NFC writing failed | Keep the card flat and still on **top of the head**, over the NFC reader. Use a writable, unlocked NTAG213, NTAG215 or NTAG216 card or sticker. If the robot says the NFC card is too small, try a larger-capacity NTAG215/216 or a shorter URL. |
| The robot cannot reach the server | Check the hotspot and internet access. If it continues, check the robot’s last contact in **Booth Control** and use a responding robot. |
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
| `EVENT_MMS` | `on` | Attach a picture to SMS replies that include a personal QR. With `off`, those replies link to the QR page. WhatsApp can still send a QR picture. |
| `EVENT_WHATSAPP_NUMBER` | disabled | Registered WhatsApp sender in E.164 format. Connects the WhatsApp sender webhook when deploying. |
| `EVENT_WELCOME_URL` | This deployment’s `/start` | Optional HTTPS welcome link. A tracking redirect must forward `r` and `qr` to the deployment’s `/start`. |
| `EVENT_THANK_YOU_SMS` | `on` | Send the visitor their link and card number on the same channel after writing. |
| `EVENT_TIMEZONE` | `America/Vancouver` | Which day a card counts toward ("card #N today"). |
| `EVENT_ALLOWED_SENDERS` | anyone | Comma-separated phone numbers allowed to use it. |
| `EVENT_STAFF_PASSWORD` | random | The sign-in password for `/admin` and `/install`. Changing it signs everyone out. |

**Robot**, in the generated `robot/config.js` (then redeploy and install the MOD again):

| Setting | Default | What it does |
| --- | --- | --- |
| `enableNFCWrite` | `true` | Write and verify the card after a visitor claims a robot. Set explicitly to `false` to test routing and display the link without writing an NFC card. |
| `napAfterSeconds` | `180` | Retained configuration; the stable visitor flow does not use idle-camera napping. |
| `motion` | `true` | Set to `false` to keep the MOD from moving the head servos. When `true`, staff can control welcome motion in `/admin`. |
| `sound`, `volume` | `false`, `0` | Legacy host audio settings. The MOD mutes host audio and uses the booth or robot beep volume from `/admin`. |
| `motionSensitivity` | `0.1` | Retained setting; the visitor flow does not run idle motion detection. |

Deployment preserves explicit values, including `false` and `0`. Existing scanning-only installs stay
scanning-only until you change `enableNFCWrite` to `true`. Keep the generated first-line comment and backend
credentials when editing this file; do not replace it wholesale with the example. See [robot/config.example.js](robot/config.example.js).

## How it works

- **`robot/`** contains the StackChan MOD. It runs the camera, NFC reader, head and face. Reply QRs are
  decoded locally and the camera frames stay on the device.
- **`backend/`** contains the Twilio Functions and Assets. Functions handle incoming messages, request
  routing, NFC confirmations and completion texts. Sync stores visitor requests, robot availability,
  assignments and staff sessions. Assets serve the web pages and the staff-only MOD installer.

| Step | What happens |
| --- | --- |
| Visitor texts a website | Twilio sends the message to `/sms`. The backend validates the URL, saves the sender and request, and replies with the configured next step. |
| A robot takes the visit | The visitor confirms a robot on their phone, presents a personal QR to an enabled robot, or asks staff to assign the visit. Each active visit reserves one robot. Other free robots can handle independent visits in parallel. |
| Card is written and checked | The MOD verifies the website on the card and records a receipt. The backend numbers the finished card and, when enabled, sends a completion message to the original sender. |

A personal reply QR holds a single-use ticket and expires after 24 hours. Revision checks protect robot and
visitor claims during concurrent requests, assignment withdrawal and cancellation. The MOD records intent
before writing so an interrupted write can be reviewed before releasing the visit. After verification, it
keeps the receipt until the backend confirms it.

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
| `robot/` | The MOD: `mod.js` (screens, timing, faces), `controller.js` (card and QR flow), `look-around.js` (head), `text-me-screen.js` (welcome QR), `scan-screen.js` (camera preview), `qr-decoder.js`, `http.js`, and `vendor/` (QR decoder, NFC driver, certificate) |
| `backend/` | `handlers.cjs`, `store.cjs` and `booth.cjs` (logic, storage and routing), `functions/` (Twilio Functions), `assets/` (web assets for visitors, staff and the USB installer), `deploy.sh`, `remove.sh` |
| `scripts/` | What the npm commands run. `build-robot.cjs` builds the MOD with StackChan's MOD builder in `vendor/stackchan/` |
| `tests/` | Tests |

`npm run build` builds the MOD on its own (into `.artifacts/sms-to-nfc.xsa`) without deploying.

Visitor screens use reserved native labels, controls and compact bitmaps, avoiding long host balloons and the host's small drawing list. Every bitmap matches the display format from `mc/config` (RGB565BE on CoreS3). The camera preview copies or swaps incoming RGB565 frames to that target byte order; mismatched formats are silently skipped by Poco. Each one-shot runtime capture releases the host touch pause before the next frame, keeping Back and More time usable.

Movement helpers are in `robot/look-around.js`. When a robot is free, the welcome QR and animated face take turns on screen. Staff can enable head movement and set beep volume. The app centers the head before scanning and keeps it still during NFC work.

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

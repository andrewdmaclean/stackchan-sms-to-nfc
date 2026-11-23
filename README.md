# StackChan SMS to NFC

Twill is a StackChan robot for a conference booth. Visitors text a link to a phone number, and Twill writes
that link onto an NFC card they can take home. Tapping the card on a phone opens the link.

## What happens at the booth

1. Twill looks around. Every few seconds its screen shows a QR code: **"Scan me to text your link!"**
2. The visitor scans it, texts their link, and gets a picture message back with their own QR code.
3. They tap an NFC card on Twill. Twill shows what's on the card, then asks **"Show me your QR code!"**
4. They hold up their phone. Twill reads the code and writes their link to the card (tap again if asked).
5. Twill dances, and the visitor gets a thank-you text with their card number. Then Twill waits for the next person.

Twill has some personality while it waits. It glances around and chats ("Hi, I'm Twill!", "Psst! Got a
link?"), giggles and wiggles when someone pats its head, and droops into a nap when the booth is quiet. A pat or
a card tap wakes it up. If something goes wrong, it says what to do next ("That QR expired. Text again!").

## What you need

- **The robot:** an M5Stack StackChan (the CoreS3 robot with the StackChan body) and a USB-C **data** cable.
- **Cards:** writable NFC cards or stickers of type **NTAG213, NTAG215 or NTAG216**.
- **A computer:** Mac or Windows with [Node.js](https://nodejs.org) 22 or newer and Google Chrome.
- **A Twilio account** with a phone number that can send text and picture messages (SMS and MMS).
  US numbers must be registered for A2P 10DLC before they can text US phones.
- **The Twilio command-line tool**, signed in, with its Serverless plugin. In a terminal:
  ```sh
  brew tap twilio/brew && brew install twilio     # Windows and others: https://www.twilio.com/docs/twilio-cli
  twilio login
  twilio plugins:install @twilio-labs/plugin-serverless
  ```

## Get it running

Run these from this folder in a terminal.

**1. Install the tools** (once, on the computer you deploy from; downloads about 1 GB):

```sh
npm install
npm run setup
```

**2. Put it all on Twilio** (use your Twilio number):

```sh
npm run deploy -- +15555550100
```

This sets up the Twilio side and points that number's text messages at it (its voice calls are not changed). It
builds Twill's software for that backend and hosts the StackChan install tools next to it. At the end it prints
the install page and its staff password (it is also `EVENT_STAFF_PASSWORD` in `.deploy/event/.env`). Run it again
after changing anything; it rebuilds and redeploys. The first deploy takes longer: it deploys twice, because Twill's
software is built for the service's web address, which only exists after the first upload.

**3. Set up Twill** from any computer with Chrome (it doesn't need this repo). Plug Twill in with the USB-C cable, open the
`https://…twil.io/install` page from step 2, sign in with the staff password, and follow its three links:

- **Install StackChan firmware** (first time only; choose **M5StackChan CoreS3**). This erases the robot's settings.
- **Set Twill's Wi-Fi.** At an event, use your own phone hotspot: Wi-Fi with a sign-in page stops Twill reaching
  Twilio.
- **Install Twill's software** and choose **Write to device**. Do this again after each deploy (refresh the page
  first).

The same tools also run locally: `npm run build`, then `npm start`, and use `http://127.0.0.1:5173/` in place of
the hosted page (for example <http://127.0.0.1:5173/mod-gallery/?mod=local.stackchan.sms-to-nfc>).

**4. Try it:** wait for the QR on Twill's screen, scan it with your phone, text any `https://` link, then tap a
card, show the picture you get back (tap it to make it full screen, about 10-20 cm from Twill's face), and tap
the card again if asked.

## At the event

- Plug Twill into USB power and use a hotspot you control.
- Do one full test (text, tap, scan, write) after setting up.
- Bring spare NTAG cards. Cards can be rewritten.
- Keep the install page link and staff password handy, in case Twill needs reinstalling.
- Staff controls are behind the **menu** button at the top of Twill's screen (**Scan / retry**, **Stop
  event**). Visitors never need them.
- Patting Twill's head makes it giggle and wiggle (and wakes it from a nap). Two pats in a row start the QR scan,
  for a visitor who wants to show their QR before tapping a card.
- Every reply and thank-you is a normal outgoing message; picture messages cost more than plain texts.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| Twill shows the normal StackChan face, not the red one | The software didn't install or load. Install it again from the install page (or run `npm run deploy` first if you changed anything). |
| The install page says "Sign in at /install first" | Your staff sign-in expired (it lasts 12 hours). Open `/install`, sign in, then reload the Gallery. |
| Twill restarts | When it comes back it shows "Reset at: ..." with the step it was on. Note it (and see the log below). |
| The QR on the phone isn't read | Hold the phone 10-20 cm from Twill's face, screen brightness up, QR filling the screen. |
| "Hold it still and tap again!" | Writing needs the card held flat and still. The visitor doesn't need to show the QR again. |
| "That card is locked tight!" / "Hmm, that card won't work." | Use a writable NTAG213, NTAG215 or NTAG216 card. Hotel keys, badges and bank cards don't work. |
| "That QR expired. Text again!" / "That QR was already used!" | Codes last 24 hours and write one card. The visitor texts their link again for a new one. |
| "My key is wrong. Get staff!" | Twill's software is from an older deploy. Install it again from the install page. |
| "Oops! A hiccup. Try again?" | Usually Wi-Fi. Check the hotspot, then tap again. The log below has the details. |
| You want Twill back to normal | Open the **MOD editor** from the install page and choose **Remove device MOD**. |

To see what Twill is doing (Mac), close the install page first, then: `cat /dev/cu.usbmodem* | tee twill.log`

## Optional settings

**Backend**, in `.deploy/event/.env` (run `npm run deploy -- +15555550100` again to apply):

| Setting | Default | What it does |
| --- | --- | --- |
| `EVENT_MMS` | `on` | Send the QR as a picture. `off` sends a link to a QR web page instead. |
| `EVENT_THANK_YOU_SMS` | `on` | Text the visitor their link and card number after writing. |
| `EVENT_TIMEZONE` | `America/Vancouver` | Which day a card counts toward ("card #N today"). |
| `EVENT_ALLOWED_SENDERS` | anyone | Comma-separated phone numbers allowed to use it. |
| `EVENT_STAFF_PASSWORD` | random | The sign-in for the hosted install page. Changing it signs everyone out. |

**Robot**, in `robot/config.js` (then `npm run deploy -- +15555550100` and install again): `napAfterSeconds` (180),
`scanTimeoutSeconds` (30), `motion` (`false` keeps the head still), `enableNFCWrite` (`false` tests scanning
without writing cards). See `robot/config.example.js`.

## How it works

There are two parts:

- **`robot/`**: the software that runs on Twill. It's a StackChan **MOD**, an add-on installed on top of the
  standard StackChan firmware (no custom firmware). It runs the camera, NFC reader, head and face. QR codes
  are read on the robot, and no camera images leave it.
- **`backend/`**: the Twilio side (Serverless Functions, with Sync as storage). It receives the texts, sends
  the QR pictures, gives Twill the link when it reads a code, numbers each card and sends the thank-you.
  The same service hosts the StackChan install tools (`/install`), built from `upstream/stack-chan/` at deploy.

| Step | What happens |
| --- | --- |
| Visitor texts a link | The backend saves it with a random one-time code and replies with that code as a QR picture. |
| Twill reads the QR | Twill sends the code to the backend and gets the link, reserved for this robot for 2 minutes. |
| Card written and checked | Twill tells the backend, which records the card and texts the visitor. |

The QR code holds only the one-time code, never the link or the phone number. Codes expire after 24 hours.

## For developers

```sh
npm test           # tests
npm run test:xs    # Twill's QR decoder in Moddable's XS engine (needs an xst binary in .cache/qr-js/)
```

| Folder | Contents |
| --- | --- |
| `robot/` | The MOD: `mod.js` (screens, timing, faces), `controller.js` (card and QR flow), `look-around.js` (head), `text-me-screen.js`, `qr-decoder.js`, `http.js`, and `vendor/` (QR decoder, NFC driver, certificate) |
| `backend/` | `handlers.cjs` and `store.cjs` (logic and storage), `functions/` (the Twilio Functions, including `install.js` and the staff-only MOD download), `deploy.sh`, `remove.sh` |
| `scripts/` | What the npm commands run. `build-robot.cjs` builds the MOD; `build-tools.cjs` stages the StackChan tools for hosting |
| `tests/` | Tests |
| `upstream/stack-chan/` | The StackChan community tools, downloaded by `npm run setup` (not part of this repo) |

The StackChan simulator (<http://127.0.0.1:5173/simulator/>) runs the real firmware but has no NFC reader, so
set `enableNFCWrite: false` in `robot/config.js` to try a build there.

Every message bubble on Twill's screen is limited to 28 characters: longer text makes the firmware run out of
drawing space and restart. The tests check every line Twill says.

Twill's moves are in `robot/look-around.js`: `dance()`, `wiggle()`, `stretch()` and `doze()` are lists of
`[pitch, yaw, seconds]` poses, so they are easy to tune. Negative pitch looks up. Keep routines short (about 2 s)
to spare the servos. They never run during NFC or network work, when the servos are switched off.

## Keep private

`.deploy/event/.env`, `robot/config.js`, the built file in `.artifacts/` and its copy in the StackChan tools
(`upstream/stack-chan/web/mod-gallery/samples/sms-to-nfc/`) contain the robot's access token. They are already
excluded from git. On Twilio the built file is a private asset, served only to staff signed in at `/install`;
the rest of the install tools are public.

## Take it all down

```sh
npm run remove
```

This deletes the Twilio services (all saved requests and the hosted install tools) and gives the phone number back
its previous text message setting.

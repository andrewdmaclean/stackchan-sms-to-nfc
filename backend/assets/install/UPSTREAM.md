The `/install` page writes Twill's MOD to the robot over USB with StackChan's own Gallery installer, from StackChan
community v2.0.1 (https://github.com/stack-chan/stack-chan, commit 6a8f7553610e5d91770901e76fd93a0c50cfd970).

- `esptool-installer.js`: `web/editor/esptool-installer.mjs` (Apache-2.0, `stack-chan-LICENSE`). The only change:
  it is renamed to `.js` and imports `./esptool-js-0.5.7.bundle.js`, so Twilio Assets serve both as JavaScript.
- `esptool-js-0.5.7.bundle.js`: `web/editor/vendor/esptool-js-0.5.7.bundle.mjs`, unmodified apart from the name
  (esptool-js by Espressif, Apache-2.0, `esptool-js-0.5.7.LICENSE`).

`app.js` is this project's page script around them.

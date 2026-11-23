StackChan's MOD builder, unmodified, from StackChan community v2.0.1
(https://github.com/stack-chan/stack-chan, commit 6a8f7553610e5d91770901e76fd93a0c50cfd970, `web/editor/`).
Apache-2.0; see `LICENSE`. `npm run build` runs it in Node to compile Twill's MOD.

| File | Upstream path | Git blob |
| --- | --- | --- |
| `mod-builder.mjs` | `web/editor/mod-builder.mjs` | `be27b6196923ac8e3bb888baacaa1ef6914fe3f5` |
| `tools.js` | `web/editor/vendor/tools.js` | `419c75ac179a220e7fad1314df764587c2dc4d17` |
| `tools.wasm` | `web/editor/vendor/tools.wasm` | `a32740f24ac43addcb96e869105345a466e48eb6` |

`tools.js` and `tools.wasm` are the Moddable compiler (Moddable SDK 10.0.2) built for WebAssembly. Twill's MOD must
match the robot's firmware, so update these together with the firmware the robots run.

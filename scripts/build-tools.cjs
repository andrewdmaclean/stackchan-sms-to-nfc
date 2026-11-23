// Stage the StackChan web tools (Gallery, firmware installer, Wi-Fi settings, editor, simulator) as public Twilio
// Assets in .deploy/event/assets, plus the built MOD as a private asset. Run by backend/deploy.sh after npm run build.
// The MOD holds the device token: it is removed from the public Gallery copy and served by the
// mod-gallery/samples/sms-to-nfc/sms-to-nfc.xsa Function to signed-in staff.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const web = path.join(root, 'upstream/stack-chan/web');
const archive = path.join(root, '.artifacts/sms-to-nfc.xsa');
const assets = path.join(root, '.deploy/event/assets');
const PAGES = ['flash', 'preference', 'mod-gallery', 'mediapipe', 'simulator', 'editor', 'face-editor', 'tutorial'];

module.exports = function buildTools() {
  if (!fs.existsSync(path.join(web, 'node_modules'))) throw new Error('The StackChan tools are missing. Run npm run setup first.');
  if (!fs.existsSync(archive)) throw new Error('.artifacts/sms-to-nfc.xsa is missing. Run npm run build first.');
  execFileSync(process.execPath, [path.join(web, 'node_modules/vite/bin/vite.js'), 'build', '--logLevel', 'error'], { cwd: web, stdio: 'inherit' });
  fs.rmSync(assets, { recursive: true, force: true });
  fs.cpSync(path.join(web, 'dist'), assets, { recursive: true });
  // Never publish the token-bearing MOD; the Function at this path serves the private copy.
  fs.rmSync(path.join(assets, 'mod-gallery/samples/sms-to-nfc/sms-to-nfc.xsa'));
  fs.copyFileSync(archive, path.join(assets, 'sms-to-nfc.private.xsa'));
  // Asset paths cannot hold spaces (the toolkit would rename it), and this board is not a StackChan.
  fs.rmSync(path.join(assets, 'flash/manifest_esp32_m5stack fire.json'), { force: true });
  // Assets have no directory index pages, so point the tools' links at each page's index.html.
  const links = new RegExp('`((?:\\.\\./)?(?:' + PAGES.join('|') + ')/)`', 'g');
  for (const file of fs.readdirSync(path.join(assets, 'assets')).filter(name => name.endsWith('.js'))) {
    const js = path.join(assets, 'assets', file), text = fs.readFileSync(js, 'utf8');
    if (links.test(text)) fs.writeFileSync(js, text.replace(links, '`$1index.html`'));
    links.lastIndex = 0;
  }
  const files = fs.readdirSync(assets, { recursive: true }).filter(name => fs.statSync(path.join(assets, name)).isFile());
  console.log(`Staged ${files.length} StackChan tool files for hosting.`);
};
if (require.main === module) module.exports();

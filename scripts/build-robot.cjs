// Builds Twill's MOD with StackChan's own WebAssembly MOD builder (community v2.0.1, copied into
// scripts/vendor/stackchan); no firmware toolchain or StackChan checkout is needed.
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const crypto = require('node:crypto');
const QRCode = require('qrcode');
const buildCam2QR = require('./build-cam2qr.cjs');
const welcomeDestinations = require('./welcome-qr.cjs');

// Module names recorded in an XS archive: each is a size-prefixed PATH chunk.
function archiveModules(bytes) {
  const buffer = Buffer.from(bytes), names = [];
  for (let at = buffer.indexOf('PATH'); at !== -1; at = buffer.indexOf('PATH', at + 4))
    names.push(buffer.subarray(at + 4, at - 4 + buffer.readUInt32BE(at - 4)).toString('latin1').replace(/\0+$/, ''));
  return names;
}

(async () => {
  const root = path.resolve(__dirname, '..');
  const revision = '6a8f7553610e5d91770901e76fd93a0c50cfd970'; // community v2.0.1, where scripts/vendor/stackchan came from
  const builder = path.join(__dirname, 'vendor/stackchan');
  const { default: createTools } = await import(pathToFileURL(path.join(builder, 'tools.js')));
  const { buildModArchive, xsArchiveVersion } = await import(pathToFileURL(path.join(builder, 'mod-builder.mjs')));
  const dir = path.join(root, 'robot');
  buildCam2QR(path.join(dir, 'vendor'));
  if (!fs.existsSync(path.join(dir, 'config.js'))) throw new Error('robot/config.js is missing. Run npm run deploy -- +1YOURNUMBER first.');
  const eventConfig = (await import(pathToFileURL(path.join(dir, 'config.js')))).default;
  // The "text me" QR shown on the robot's screen: SMSTO opens a text to the number on iOS and Android.
  const channels = welcomeDestinations(eventConfig);
  const codes = Object.fromEntries(Object.entries(channels).filter(([, url]) => url).map(([channel, url]) => {
    const matrix = QRCode.create(url, { errorCorrectionLevel: 'M' }).modules;
    return [channel, { size: matrix.size, rows: Array.from({ length: matrix.size }, (_, y) =>
      Array.from({ length: matrix.size }, (_, x) => matrix.get(y, x) ? '1' : '0').join('')) }];
  }));
  fs.writeFileSync(path.join(dir, 'text-me-qr.js'), '// Generated from the SMS and WhatsApp numbers by scripts/build-robot.cjs. Do not edit.\n' +
    'export default ' + JSON.stringify(codes) + '\n');
  for (const [channel, url] of Object.entries(channels)) if (url) console.log(`${channel} QR: ${url} (${codes[channel].size}x${codes[channel].size})`);
  const output = path.join(root, '.artifacts');
  fs.mkdirSync(output, { recursive: true });
  const results = [];
  {
    const kind = 'sms-to-nfc';
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    delete manifest.include; // Browser mcrun supplies the MOD base; no SDK tree is needed.
    // Supply exactly the manifest's modules. mcrun silently skips a missing file, and the host then falls back
    // to its default app because the MOD cannot import it.
    const modules = Object.entries(manifest.modules).flatMap(([name, source]) =>
      name === '*' ? source.map(file => [file.replace(/^\.\//, ''), file]) : [[name, source]]);
    const names = modules.filter(([name]) => name !== 'mod').map(([, source]) => source.replace(/^\.\//, '') + '.js');
    for (const name of names) if (!fs.existsSync(path.join(dir, name))) throw new Error(`MOD source missing: ${name}`);
    const bytes = await buildModArchive(createTools, {
      modJs: fs.readFileSync(path.join(dir, 'mod.js'), 'utf8'),
      manifest, name: kind,
      files: names.map(name => ({ path: name, bytes: new Uint8Array(fs.readFileSync(path.join(dir, name))) })),
    });
    const missing = modules.map(([name]) => name).filter(name => !archiveModules(bytes).includes(name));
    if (missing.length) throw new Error(`${kind} archive is missing modules: ${missing.join(', ')}`);
    const archive = path.join(output, kind + '.xsa');
    if (bytes.length > 0x40000) throw new Error(`MOD exceeds CoreS3 application partition: ${bytes.length} > 262144 bytes`);
    fs.writeFileSync(archive, bytes, { mode: 0o600 });
    results.push({ name: kind, archive_bytes: bytes.length, xs_version: xsArchiveVersion(bytes),
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'), uses_native_extension: false,
      requires_configuration: true, hardware_tested: false });
    console.log(`${kind}: ${bytes.length} bytes, XS ${xsArchiveVersion(bytes).join('.')}`);
  }
  fs.writeFileSync(path.join(output, 'qr-mod-build.json'), JSON.stringify({
    community_commit: revision,
    builder: 'StackChan browser WebAssembly MOD builder (scripts/vendor/stackchan)', results,
  }, null, 2));
  console.log('Built .artifacts/sms-to-nfc.xsa.');
})().catch(error => { console.error(error.message); process.exitCode = 1; });

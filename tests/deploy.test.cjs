const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function fixture(t, status = 'ONLINE') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'twill-deploy-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name, data) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data);
  };
  for (const name of ['deploy.sh', 'remove.sh']) write('backend/' + name, fs.readFileSync(path.join(__dirname, '../backend', name)));
  write('.deploy/event/.env', 'EVENT_TWILIO_NUMBER=+15555550100\nEVENT_WHATSAPP_NUMBER=+15555550100\nSYNC_SERVICE_SID=IS01\nEVENT_DEVICE_TOKEN=test\nEVENT_STAFF_PASSWORD=test\nEVENT_TIMEZONE=America/Vancouver\nEVENT_MMS=on\nEVENT_THANK_YOU_SMS=on\n');
  write('.deploy/event/service.json', JSON.stringify({ serviceSid: 'ZS01', domain: 'event.twil.io', phone: '+15555550100' }));
  write('.deploy/event/.twiliodeployinfo', JSON.stringify({ event: { serviceSid: 'ZS01' } }));
  write('.deploy/event/number-before.json', JSON.stringify({ sid: 'PN01', smsUrl: 'https://old.example/sms', smsMethod: 'POST', smsApplicationSid: '' }));
  const sender = { sid: 'XE01', status, senderId: 'whatsapp:+15555550100', webhook: {
    callbackUrl: 'https://old.example/whatsapp', callbackMethod: 'POST', fallbackUrl: 'https://old.example/fallback', fallbackMethod: 'POST',
    statusCallbackUrl: 'https://old.example/status', statusCallbackMethod: 'POST',
  } };
  write('sender.json', JSON.stringify(sender));
  write('backend/functions/sms.protected.js', ''); write('backend/assets/install/app.js', '');
  write('backend/store.cjs', ''); write('backend/handlers.cjs', ''); write('backend/booth.cjs', ''); write('scripts/robot-config.cjs', '');
  write('scripts/build-robot.cjs', 'const fs=require("fs");fs.mkdirSync(".artifacts",{recursive:true});fs.writeFileSync(".artifacts/sms-to-nfc.xsa","test");');
  write('bin/twilio', String.raw`#!/usr/bin/env node
const fs=require('fs');
const args=process.argv.slice(2),command=args[0];
fs.appendFileSync('commands.jsonl',JSON.stringify(args)+'\n');
const sender=JSON.parse(fs.readFileSync('sender.json','utf8'));
if(command==='api:messaging:v2:channels:senders:list') console.log(JSON.stringify([sender]));
else if(command==='api:messaging:v2:channels:senders:update') {
  const update=JSON.parse(args[args.indexOf('--webhook')+1]);
  sender.webhook=Object.fromEntries(Object.entries(update).map(([key,value])=>[key.replace(/_([a-z])/g,(_,letter)=>letter.toUpperCase()),value]));
  fs.writeFileSync('sender.json',JSON.stringify(sender));
} else if(command==='api:core:incoming-phone-numbers:list'||command==='api:core:incoming-phone-numbers:fetch') console.log(JSON.stringify([{sid:'PN01',smsApplicationSid:''}]));
else if(command==='api:serverless:v1:services:environments:list') console.log(JSON.stringify([{domainName:'event.twil.io'}]));
else if(!['serverless:deploy','api:sync:v1:services:maps:fetch','api:core:incoming-phone-numbers:update','api:serverless:v1:services:remove','api:sync:v1:services:remove'].includes(command)) throw Error('Unexpected Twilio command: '+command);
`);
  fs.chmodSync(path.join(root, 'bin/twilio'), 0o700);
  const run = name => spawnSync('bash', [path.join(root, 'backend', name), '+15555550100'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, PATH: path.join(root, 'bin') + path.delimiter + process.env.PATH },
  });
  return { root, sender, run, readSender: () => JSON.parse(fs.readFileSync(path.join(root, 'sender.json'), 'utf8')) };
}

test('deploy connects WhatsApp while preserving callback settings; redeploy and removal retain the original webhook', t => {
  const f = fixture(t);
  for (let i = 0; i < 2; i++) {
    const result = f.run('deploy.sh');
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(f.readSender().webhook, { ...f.sender.webhook, callbackUrl: 'https://event.twil.io/sms' });
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.root, '.deploy/event/whatsapp-before.json'), 'utf8')).webhook, f.sender.webhook);
  const removed = f.run('remove.sh');
  assert.equal(removed.status, 0, removed.stderr);
  assert.deepEqual(f.readSender().webhook, f.sender.webhook);
});

test('deploy stops before changing live resources when the configured WhatsApp sender is not online', t => {
  const f = fixture(t, 'OFFLINE');
  const result = f.run('deploy.sh');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Enable WhatsApp/);
  const calls = fs.readFileSync(path.join(f.root, 'commands.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)[0]);
  assert.deepEqual(calls, ['api:messaging:v2:channels:senders:list']);
});

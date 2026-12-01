const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {MockSyncService}=require('../backend/mock-sync.cjs');
const dir=path.resolve(__dirname,'../backend'), fns=path.join(dir,'functions');
global.Runtime={getFunctions:()=>({runtime:{path:path.join(fns,'runtime.private.js')},store:{path:path.join(dir,'store.cjs')},event:{path:path.join(dir,'handlers.cjs')},booth:{path:path.join(dir,'booth.cjs')},'staff-auth':{path:path.join(fns,'staff-auth.private.js')},'pair-auth':{path:path.join(fns,'pair-auth.private.js')}}),getAssets:()=>({'/admin/index.html':{path:path.join(__dirname,'../backend/assets/admin/index.private.html')}})};
global.Twilio={Response:class{constructor(){this.headers={};this.statusCode=200}setStatusCode(s){this.statusCode=s}appendHeader(k,v){this.headers[k]=v}setBody(b){this.body=b}setCookie(k,v,attrs){this.cookie=[`${k}=${v}`,...attrs].join('; ')}}};
const make=()=>{const sync=new MockSyncService(); return {sync,context:{DOMAIN_NAME:'demo.twil.io',SYNC_SERVICE_SID:'IS00',EVENT_DEVICE_TOKEN:'device-secret',EVENT_STAFF_PASSWORD:'staff-pass',EVENT_TWILIO_NUMBER:'+15555550100',getTwilioClient:()=>({sync:{v1:{services:()=>sync}}})}}};
const call=(name,context,event={})=>new Promise((resolve,reject)=>require(path.join(fns,name)).handler(context,event,(e,r)=>e?reject(e):resolve(r)));
const headers={origin:'https://demo.twil.io','content-type':'application/json','x-stackchan-admin':'1'};
function cookie(context){const r=new Twilio.Response(); require(path.join(fns,'runtime.private.js')).startStaffSession(context,r); return Object.fromEntries([r.cookie.split(';')[0].split('=')]);}
test('admin shell requires session, accepts same-origin sign-in and protects private shell',async()=>{const {context}=make();const anon=await call('admin.js',context);assert.equal(anon.statusCode,200);assert.equal(anon.headers['Referrer-Policy'],'same-origin');assert.match(anon.body,/Staff password/);assert.ok(!anon.body.includes(context.EVENT_DEVICE_TOKEN));assert.equal((await call('admin.js',context,{password:'staff-pass'})).statusCode,403);assert.equal((await call('admin.js',context,{password:'wrong',request:{headers}})).statusCode,401);const r=await call('admin.js',context,{password:'staff-pass',request:{headers}});assert.equal(r.statusCode,303);assert.equal(r.headers.Location,'https://demo.twil.io/admin');assert.match(r.cookie,/HttpOnly; Secure; SameSite=Strict/);});
test('every admin API requires session, exact origin, JSON and custom header',async()=>{const {context}=make();assert.equal((await call('admin/api.js',context,{action:'snapshot',request:{headers}})).statusCode,401);const cookies=cookie(context);for(const bad of [{},{...headers,origin:'https://evil.example'},{...headers,origin:'null'},{...headers,'x-stackchan-admin':''},{...headers,'content-type':'text/plain'}])assert.equal((await call('admin/api.js',context,{action:'robot',station:'r1',enabled:false,request:{headers:bad,cookies}})).statusCode,403);});
test('staff logout requires same-origin JSON and clears browser session cookie',async()=>{const {context}=make(),cookies=cookie(context);assert.equal((await call('admin/logout.js',context,{request:{cookies,headers:{...headers,origin:'https://evil.example'}}})).statusCode,403);const r=await call('admin/logout.js',context,{request:{cookies,headers}});assert.equal(r.statusCode,200);assert.match(r.cookie,/Max-Age=0/);});
test('shared sign-in rate limit persists across Function instances and resets next window',async()=>{const {context}=make();const {loginBudget}=require(path.join(fns,'staff-auth.private.js'));const now=Date.now();for(let n=0;n<30;n++)await loginBudget(context,now);await assert.rejects(loginBudget(context,now),e=>e.status===429);await loginBudget(context,now+900000);});
test('device routes reject admin cookie and invalid bearer before backend access',async()=>{const {context}=make();for(const route of ['api/heartbeat.js','api/claim.js','api/complete.js','api/release.js']){assert.equal((await call(route,context,{request:{headers:{},cookies:cookie(context)}})).statusCode,401);assert.equal((await call(route,context,{request:{headers:{authorization:'Bearer wrong'}}})).statusCode,401);}});
test('staff personality settings reach the robot through the authenticated heartbeat', async () => {
  const { context } = make();
  const station = 'test-personality';
  const heartbeat = async () => {
    const result = await call('api/heartbeat.js', context, { station, version: '0.12.2', state: 'idle',
      request: { headers: { authorization: 'Bearer device-secret' } } });
    assert.equal(result.statusCode, 200);
    return result.body;
  };
  const update = event => call('admin/api.js', context, { ...event, request: { headers, cookies: cookie(context) } });
  assert.equal((await heartbeat()).beepVolume, 20);
  const set = await update({ action: 'settings', settings: { preferred: 'phone', options: { phone: true, qr: true },
    messageIntro: '', motion: false, beepVolume: 64 } });
  assert.equal(set.statusCode, 200);
  assert.equal((await heartbeat()).motion, false);
  assert.equal((await heartbeat()).beepVolume, 64);

  const override = await update({ action: 'robot', station, motion: true, beepVolume: 0 });
  assert.equal(override.statusCode, 200);
  assert.equal((await heartbeat()).motion, true);
  assert.equal((await heartbeat()).beepVolume, 0);
  const inherit = await update({ action: 'robot', station, motion: null, beepVolume: null });
  assert.equal(inherit.statusCode, 200);
  assert.equal((await heartbeat()).motion, false);
  assert.equal((await heartbeat()).beepVolume, 64);
});
test('battery readings from a device heartbeat are available only from the authenticated staff snapshot', async () => {
  const { context } = make();
  const station = 'test-battery';
  const event = { station, version: '0.12.7', state: 'idle', battery_percent: 0, batteryUpdatedAt: 1 };
  assert.equal((await call('api/heartbeat.js', context, event)).statusCode, 401);
  const heartbeat = await call('api/heartbeat.js', context, {
    ...event, request: { headers: { authorization: 'Bearer device-secret' } },
  });
  assert.equal(heartbeat.statusCode, 200);
  for (const field of ['battery_percent', 'batteryPercent', 'batteryUpdatedAt'])
    assert.equal(Object.hasOwn(heartbeat.body, field), false);

  const snapshot = await call('admin/api.js', context, { action: 'snapshot', request: { headers, cookies: cookie(context) } });
  assert.equal(snapshot.statusCode, 200);
  const robot = snapshot.body.robots.find(robot => robot.station === station);
  assert.equal(robot.batteryPercent, 0);
  assert.ok(robot.batteryUpdatedAt > 1);
  assert.equal(robot.batteryUpdatedAt, robot.lastSeen);

  const anonymous = await call('admin/api.js', context, { action: 'snapshot', request: { headers } });
  assert.equal(anonymous.statusCode, 401);
  assert.doesNotMatch(JSON.stringify(anonymous.body), /batteryPercent|batteryUpdatedAt/);
});
test('heartbeat packs the configured welcome link or the deployment start page into a robot-specific QR', async () => {
  const start = 'https://demo.twil.io/start?qr=1&r=';
  const cases = [
    [undefined, start],
    ['https://links.example.com/event?campaign=booth&qr=0&r=stale', 'https://links.example.com/event?campaign=booth&qr=1&r='],
    ['bad URL', start],
    ['http://links.example.com/event', start],
    ['https://guest:password@links.example.com/event', start],
    ['https://links.example.com/event?campaign=' + 'a'.repeat(300), start],
    ['https://links.example.com/event?campaign=' + 'a'.repeat(5000), start],
  ];
  for (const [configured, expected] of cases) {
    const { context } = make();
    context.EVENT_WELCOME_URL = configured;
    const response = await call('api/heartbeat.js', context, {
      station: 'robot-1', version: '0.12.0', state: 'idle', request: { headers: { authorization: 'Bearer device-secret' } },
    });
    assert.equal(response.statusCode, 200);
    const body = response.body;
    assert.equal(body.preferred, 'phone');
    assert.ok(body.routing_token);
    const qr = require('qrcode').create(expected + body.routing_token, { errorCorrectionLevel: 'M' }).modules;
    assert.equal(body.welcome_qr.size, qr.size);
    assert.ok(qr.size <= 41);
    for (let y = 0; y < qr.size; y++) {
      for (let x = 0; x < qr.size; x++) {
        const nibble = parseInt(body.welcome_qr.rows[y][x >> 2], 16);
        assert.equal(Boolean(nibble & (1 << (3 - (x % 4)))), Boolean(qr.get(y, x)));
      }
    }
    assert.ok(Buffer.byteLength(JSON.stringify(body)) < 2048);
  }
});
test('phone landing escapes the robot name and does not create requests or send messages', async () => {
  const {context, sync} = make();
  context.EVENT_PAIR_SECRET = 'test-pair-auth-secret-long-enough';
  const {store} = require(path.join(fns, 'runtime.private.js')).appFor(context);
  const heartbeat = await store.heartbeat({station: 'r1', version: '0.12.0', state: 'idle'});
  await store.admin({action: 'robot', station: 'r1', name: '<script>test</script>'});
  const response = await call('start.js', context, {r: heartbeat.routing_token});
  assert.equal(response.statusCode, 200);
  assert.match(response.body, /&lt;script&gt;/);
  assert.doesNotMatch(response.body, /<script>test|\[Twill:/);
  assert.match(response.body, /data-draft="Paste your website link here:\n"/);
  assert.ok(response.cookie.startsWith(`twill_robot=${heartbeat.routing_token};`));
  assert.equal(Object.keys(sync.snapshot().maps.event_requests.items).length, 0);
  const stale = await call('start.js', context, {r: 'invalid'});
  assert.match(stale.body, /This robot is unavailable/);
  assert.doesNotMatch(stale.body, /id="sms-launcher"/);
  const generic = await call('start.js', context, {});
  assert.match(generic.body, /Choose a robot/);
  assert.doesNotMatch(generic.body, /staff/i);
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../backend/store.cjs');
const { MockSyncService } = require('../backend/mock-sync.cjs');
const { createFunctions } = require('../backend/handlers.cjs');
const message = i => ({ sid: `SM_booth_${i}`, from: `+1604555${String(i).padStart(4,'0')}`, body: `https://example.com/${i}` });
const beat = (store, station, extra = {}) => store.heartbeat({ station, state: 'idle', version: 'test', ...extra });
const setup = () => { let time = 1000000; const now = () => time; const sync = new MockSyncService({ now });
  return { store: new Store({ sync, now }), peer: new Store({ sync, now }), sync, advance: ms => { time += ms; } }; };

test('legacy booths and robots inherit motion and quiet beeps, and overrides stay independent', async () => {
  const { store, peer, sync } = setup();
  await beat(store, 'a');
  await beat(store, 'b');
  const item = sync.syncMaps('event_booth').syncMapItems('booth');
  const legacy = await item.fetch();
  delete legacy.data.settings.motion;
  delete legacy.data.settings.beepVolume;
  await item.update({ data: legacy.data, ifMatch: legacy.revision });
  const personality = ({ motion, beepVolume }) => ({ motion, beepVolume });
  assert.deepEqual(personality(await beat(peer, 'a')), { motion: true, beepVolume: 20 });
  assert.deepEqual(personality((await store.snapshot()).settings), { motion: true, beepVolume: 20 });

  const settings = { preferred: 'phone', options: { phone: true, qr: true }, messageIntro: '' };
  await store.admin({ action: 'robot', station: 'a', beepVolume: 0 });
  assert.deepEqual(personality(await beat(peer, 'a')), { motion: true, beepVolume: 0 });
  assert.deepEqual(personality(await beat(peer, 'b')), { motion: true, beepVolume: 20 });
  await store.admin({ action: 'settings', settings: { ...settings, motion: false, beepVolume: 38 } });
  await store.admin({ action: 'settings', settings: { ...settings, messageIntro: 'Welcome' } });
  await store.admin({ action: 'robot', station: 'a', motion: true });
  await store.admin({ action: 'robot', station: 'a', color: 'red' });
  assert.deepEqual(personality(await beat(peer, 'a')), { motion: true, beepVolume: 0 });
  assert.deepEqual(personality(await beat(peer, 'b')), { motion: false, beepVolume: 38 });
  const robot = (await store.snapshot()).robots.find(robot => robot.station === 'a');
  assert.deepEqual(robot.personalityOverrides, { motion: true, beepVolume: 0 });
  await store.admin({ action: 'robot', station: 'a', motion: null, beepVolume: null });
  assert.deepEqual(personality(await beat(peer, 'a')), { motion: false, beepVolume: 38 });
  assert.deepEqual((await store.snapshot()).robots.find(robot => robot.station === 'a').personalityOverrides,
    { motion: null, beepVolume: null });
});

test('battery telemetry records each robot’s last valid reading and observation time for staff', async () => {
  const { store, peer, advance } = setup();
  const [heartbeat] = await Promise.all([
    beat(store, 'current', { battery_percent: 78 }),
    beat(peer, 'legacy'),
  ]);
  const staffRobot = async station => (await peer.admin({ action: 'snapshot' })).robots.find(robot => robot.station === station);
  const reading = ({ batteryPercent, batteryUpdatedAt }) => ({ batteryPercent, batteryUpdatedAt });
  assert.deepEqual(reading(await staffRobot('current')), { batteryPercent: 78, batteryUpdatedAt: 1000000 });
  assert.equal(Object.hasOwn(await staffRobot('legacy'), 'batteryPercent'), false);

  advance(1000);
  await beat(peer, 'current', { battery_percent: 0 });
  for (const battery_percent of [undefined, null, '51', -1, 101, 8.5, NaN, Infinity, true, [70]]) {
    advance(1000);
    await beat(store, 'current', { battery_percent });
  }
  assert.deepEqual(reading(await staffRobot('current')), { batteryPercent: 0, batteryUpdatedAt: 1001000 });
  assert.equal((await staffRobot('current')).lastSeen, 1011000);

  const start = await store.startInfo(heartbeat.routing_token);
  assert.equal(start.available, true);
  for (const response of [heartbeat, start]) {
    for (const field of ['battery_percent', 'batteryPercent', 'batteryUpdatedAt'])
      assert.equal(Object.hasOwn(response, field), false);
  }
});

test('booth and robot personality writes reject invalid types and volume limits atomically', async () => {
  const { store } = setup();
  await beat(store, 'a');
  const options = { phone: true, qr: true };
  const settings = { preferred: 'phone', options, messageIntro: '' };
  for (const fields of [{ motion: 'false' }, { beepVolume: -1 }, { beepVolume: 101 }, { beepVolume: 1.5 }, { beepVolume: '20' }]) {
    await assert.rejects(store.admin({ action: 'settings', settings: { ...settings, ...fields } }), { status: 400 });
    await assert.rejects(store.admin({ action: 'robot', station: 'a', ...fields }), { status: 400 });
  }
  await assert.rejects(store.admin({ action: 'settings', settings: { ...settings, beepVolume: null } }), { status: 400 });
  const snapshot = await store.snapshot();
  assert.deepEqual(snapshot.robots[0].personalityOverrides, { motion: null, beepVolume: null });
  assert.equal(snapshot.settings.motion, true);
  assert.equal(snapshot.settings.beepVolume, 20);
});

test('one shared CAS excludes two requests on one robot and one request on two robots', async () => {
  const { store, peer } = setup();
  const [one,two] = await Promise.all([store.create(message(1)), store.create(message(2))]);
  const results = await Promise.allSettled([store.claim(one.token,'r1'),peer.claim(two.token,'r1')]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length,1);
  const winner = results[0].status === 'fulfilled' ? one : two;
  await assert.rejects(peer.claim(winner.token,'r2'), /another station/);
});

test('staff assignment routes to actual 1, 2, or 4 responding robots only', async () => {
  for (const count of [1,2,4]) {
    const { store } = setup();
    const requests = await Promise.all(Array.from({length:count+1},(_,i)=>store.create(message(i+1))));
    for (let i=0;i<count;i++) await beat(store,`r${i}`);
    const assigned = await Promise.all(requests.slice(0,count).map((item,i)=>store.admin({action:'assign',station:`r${i}`,token:item.token})));
    assert.equal(assigned.length,count);
    await assert.rejects(store.admin({action:'assign',station:'missing',token:requests[count].token}), /not available/);
    assert.equal((await store.get(requests[count].token)).status,'pending');
  }
});

test('offline, paused, disabled, and busy robots never receive a new staff visit', async () => {
  const { store, advance } = setup();
  for (const kind of ['offline','paused','disabled','busy']) {
    await beat(store,kind);
    if(kind==='paused') await store.admin({action:'robot',station:kind,paused:true});
    if(kind==='disabled') await store.admin({action:'robot',station:kind,enabled:false});
    if(kind==='busy') await store.claim((await store.create(message(11))).token,kind);
  }
  advance(20001);
  await beat(store,'paused'); await beat(store,'disabled'); await beat(store,'busy');
  for(const kind of ['offline','paused','disabled','busy']) {
    const item = await store.create(message(20+['offline','paused','disabled','busy'].indexOf(kind)));
    await assert.rejects(store.admin({action:'assign',station:kind,token:item.token}), {status:409});
    assert.equal((await store.get(item.token)).status,'pending');
  }
});

test('staff offer and lost claim reply are recoverable until explicit device activation', async () => {
  const { store, peer } = setup();
  await beat(store,'r1');
  const item = await store.create(message(30));
  await store.admin({action:'assign',station:'r1',token:item.token});
  const offer = (await beat(store,'r1')).assignment;
  assert.equal(offer.token,item.token);
  const claim = await peer.claim(item.token,'r1');
  assert.deepEqual((await beat(store,'r1')).assignment,offer,'lost claim reply repeats original offer');
  assert.equal((await peer.claim(item.token,'r1')).leaseId,claim.leaseId);
  await assert.rejects(beat(store,'r1',{state:'awaiting_card',token:item.token,lease_id:'wrong'}),{status:409});
  await assert.rejects(beat(store,'r1',{state:'awaiting_card'}),{status:409});
  await beat(store,'r1',{state:'awaiting_card',token:item.token,lease_id:claim.leaseId});
  assert.equal((await beat(store,'r1')).assignment,null,'reboot does not replay an uncertain active write');
  await assert.rejects(peer.claim(item.token,'r1'), /already active/);
  assert.equal((await peer.claim(item.token,'r1',{leaseId:claim.leaseId})).leaseId,claim.leaseId);
});

test('disconnect and lease expiry retain uncertain ownership instead of failing over', async () => {
  const { store, advance } = setup();
  await beat(store,'r1'); await beat(store,'r2');
  const item = await store.create(message(40)), claim = await store.claim(item.token,'r1');
  await beat(store,'r1',{state:'awaiting_card',token:item.token,lease_id:claim.leaseId});
  advance(600000);
  await assert.rejects(store.claim(item.token,'r2'), /another station/);
  await assert.rejects(store.claim((await store.create(message(41))).token,'r1'), /another visitor/);
  assert.equal((await store.finish(item.token,{station:'r1',leaseId:claim.leaseId,verified:true,uid:'04AABBCC'})).status,'complete');
  await store.mutate(item.token, current => ({...current,notification:{status:'skipped'}}));
  await beat(store,'r1');
  assert.equal((await store.snapshot()).robots.find(r=>r.station==='r1').activeToken,undefined);
});

test('pause/disable during a visit permits its handoff/finish and blocks subsequent visitors', async () => {
  const { store } = setup();
  await beat(store,'r1'); const item=await store.create(message(50));
  await store.admin({action:'assign',station:'r1',token:item.token});
  await store.admin({action:'robot',station:'r1',enabled:false,paused:true});
  assert.equal((await beat(store,'r1')).assignment.token,item.token);
  const lease = await store.claim(item.token,'r1');
  await beat(store,'r1',{state:'awaiting_card',token:item.token,lease_id:lease.leaseId});
  await store.finish(item.token,{station:'r1',leaseId:lease.leaseId,verified:true,uid:'04AABBCC'});
  await store.mutate(item.token, current => ({...current,notification:{status:'skipped'}}));
  await beat(store,'r1');
  await assert.rejects(store.claim((await store.create(message(51))).token,'r1'), /paused/);
});

test('idle session routing token is stable, single session and consumed atomically', async () => {
  const { store, peer } = setup();
  const first=await beat(store,'r1');
  assert.match(first.routing_token,/^[A-Za-z0-9_-]{10}$/);
  assert.equal((await beat(store,'r1')).routing_token,first.routing_token);
  assert.deepEqual(await store.routeInfo(first.routing_token),{name:'Robot 1',available:true});
  const [one,two]=await Promise.all([store.create(message(60)),store.create(message(61))]);
  const routed=await Promise.all([store.route(one,first.routing_token),peer.route(two,first.routing_token)]);
  assert.equal(routed.filter(r=>r.status==='sent').length,1);
  assert.equal(routed.filter(r=>r.status==='waiting').length,1);
  assert.equal((await store.routeInfo(first.routing_token)).available,false);
  const win = routed[0].status==='sent'?one:two;
  assert.equal((await store.route(win,first.routing_token)).status,'sent','webhook retry recovers same result');
  assert.equal((await beat(store,'r1')).assignment.token,win.token);
});

test('a welcome QR remains valid across five minutes of healthy idle heartbeats', async () => {
  const { store, advance } = setup();
  const { routing_token: captured } = await beat(store, 'r1');
  for (let i = 0; i < 60; i++) {
    advance(5000);
    await beat(store, 'r1');
  }
  advance(5001);
  assert.equal((await store.startInfo(captured)).routing_token, captured);
  assert.equal((await beat(store, 'r1')).routing_token, captured);
  const visitor = await store.create(message(625));
  assert.equal((await store.route(visitor, captured)).station, 'r1');
  assert.equal((await store.startInfo(captured)).available, false);
});

test('a closed idle session cannot be selected after the robot becomes available again', async () => {
  for (const interruptedBy of ['camera', 'offline', 'pause', 'disable', 'phone disabled', 'booth phone disabled']) {
    const { store, advance } = setup();
    const { routing_token: old } = await beat(store, 'r1');
    if (interruptedBy === 'camera') {
      assert.equal((await beat(store, 'r1', { state: 'looking' })).routing_token, null);
    } else if (interruptedBy === 'offline') {
      advance(20001);
      assert.equal((await store.startInfo(old)).available, false);
    } else if (interruptedBy === 'pause' || interruptedBy === 'disable') {
      const change = interruptedBy === 'pause' ? { paused: true } : { enabled: false };
      const undo = interruptedBy === 'pause' ? { paused: false } : { enabled: true };
      await store.admin({ action: 'robot', station: 'r1', ...change });
      await store.admin({ action: 'robot', station: 'r1', ...undo });
    } else {
      const option = phone => ({ phone, qr: true });
      const set = phone => interruptedBy === 'phone disabled'
        ? store.admin({ action: 'robot', station: 'r1', options: option(phone) })
        : store.admin({ action: 'settings', applyAll: true, settings: { preferred: 'phone', options: option(phone), messageIntro: '' } });
      await set(false);
      await set(true);
    }
    const { routing_token: current } = await beat(store, 'r1');
    assert.ok(current && current !== old, interruptedBy);
    assert.equal((await store.startInfo(old)).available, false, interruptedBy);
    assert.equal((await store.startInfo(current)).available, true, interruptedBy);
    const visitor = await store.create(message(626));
    assert.equal((await store.route(visitor, old)).status, 'waiting', interruptedBy);
  }
});

test('stale, disabled, expired, or fabricated robot links stay in the staff queue', async () => {
  for(const kind of ['offline','disabled','expired','fake']) {
    const {store,advance}=setup();
    const home=await beat(store,'r1');
    if(kind==='offline') advance(20001);
    if(kind==='expired') advance(300001);
    if(kind==='disabled') await store.admin({action:'robot',station:'r1',enabled:false});
    const item=await store.create(message(70));
    assert.equal((await store.route(item,kind==='fake'?'FAKEFAKE00':home.routing_token)).status,'waiting');
    assert.equal((await store.get(item.token)).status,'pending');
  }
});

test('cancel races never grant an NFC claim for a canceled visitor', async () => {
  for(let i=0;i<12;i++) {
    const {store,peer}=setup(),item=await store.create(message(80+i));
    const [claim,cancel]=await Promise.allSettled([store.claim(item.token,'r1'),peer.admin({action:'cancel',token:item.token})]);
    assert.equal([claim,cancel].filter(r=>r.status==='fulfilled').length,1);
    assert.equal((await store.get(item.token)).status,claim.status==='fulfilled'?'reserved':'canceled');
  }
});

test('settings and snapshot show actual retained records with masked phone and no lease secrets', async () => {
  const {store}=setup(); await beat(store,'r1');
  const item=await store.create(message(100));
  const settings={preferred:'phone',options:{phone:true,qr:false},messageIntro:'Welcome to the booth!',sound:true};
  await store.admin({action:'settings',settings,applyAll:true});
  const snapshot=await store.snapshot();
  assert.equal(snapshot.settings.sound,false);
  assert.deepEqual(snapshot.robots[0].options,{phone:true,qr:false});
  assert.equal(snapshot.requests[0].phone,'••• ••• 0100');
  assert.equal(JSON.stringify(snapshot).includes(message(100).from),false);
  assert.equal(JSON.stringify(snapshot).includes('leaseId'),false);
  await store.admin({action:'cancel',token:item.token});
  assert.equal((await store.snapshot()).requests[0].status,'canceled');
  await assert.rejects(store.admin({action:'settings',settings:{...settings,messageIntro:'x'.repeat(161)}}),{status:400});
});

test('routed SMS stays with original sender and website; stale QR reply clearly directs staff', async () => {
  const {store}=setup(),home=await beat(store,'r1');
  const functions=createFunctions({store,baseURL:'https://event.example',qrImageURL:t=>'https://event.example/qr?t='+t});
  const reply=await functions.sms({MessageSid:'SMS_ROUTE',From:'+16045550100',Body:`[Twill:${home.routing_token}] https://example.com/original`});
  assert.match(reply.body,/going to Robot 1/);
  const item=(await store.snapshot()).requests[0];
  assert.equal((await store.get(item.token)).from,'+16045550100');
  assert.equal((await store.get(item.token)).url,'https://example.com/original');
  const other=await functions.sms({MessageSid:'SMS_STALE',From:'+16045550200',Body:`[Twill:${home.routing_token}] https://other.example/`});
  assert.match(other.body,/no longer available/);assert.match(other.body,/show this text to staff/i);
});

test('different texts from one sender cannot occupy two robots, even when raced', async () => {
  const {store,peer}=setup();await beat(store,'a');await beat(store,'b');
  const from='+16045550100';
  const [one,two]=await Promise.all([store.create({...message(200),from}),peer.create({...message(201),from})]);
  const result=await Promise.allSettled([store.claim(one.token,'a'),peer.claim(two.token,'b')]);
  assert.equal(result.filter(r=>r.status==='fulfilled').length,1);
  assert.match(result.find(r=>r.status==='rejected').reason.message,/Robot [12] is already helping you/);
  const winner=result[0].status==='fulfilled'?one:two,loser=winner===one?two:one;
  const station=winner===one?'a':'b',other=station==='a'?'b':'a';
  const lease=result.find(r=>r.status==='fulfilled').value;
  await store.release(winner.token,{station,leaseId:lease.leaseId});
  assert.equal((await store.claim(loser.token,other)).status,'reserved');
});

test('same sender moving from phone robot A to B stays pending with clear cancellation instructions', async () => {
  const {store}=setup();const a=await beat(store,'a'),b=await beat(store,'b');
  const from='+16045550100';const functions=createFunctions({store,baseURL:'https://event.example',qrImageURL:t=>'https://event.example/qr?t='+t});
  await functions.sms({MessageSid:'MOVE_A',From:from,Body:`[Twill:${a.routing_token}] https://a.example/`});
  const reply=await functions.sms({MessageSid:'MOVE_B',From:from,Body:`[Twill:${b.routing_token}] https://b.example/`});
  assert.match(reply.body,/Robot 1 is already helping you/);
  assert.match(reply.body,/confirm cancellation/);assert.match(reply.body,/If it is writing, wait/);
  const requests=(await store.snapshot()).requests;
  assert.equal(requests.find(r=>r.url==='https://b.example/').status,'pending');
  assert.equal((await beat(store,'b')).assignment,null);
});

test('verified card with unresolved completion text still blocks a second visit from that sender', async () => {
  const {store}=setup();await beat(store,'a');await beat(store,'b');
  const one=await store.create(message(210)),lease=await store.claim(one.token,'a');
  await store.finish(one.token,{station:'a',leaseId:lease.leaseId,verified:true,uid:'04AABBCC'});
  await beat(store,'a');
  const two=await store.create({...message(211),from:one.from});
  await assert.rejects(store.claim(two.token,'b'), /already helping you/);
  await store.mutate(one.token,current=>({...current,notification:{status:'skipped'}}));await beat(store,'a');
  assert.equal((await store.claim(two.token,'b')).status,'reserved');
});

test('lost booth reservation reply never frees an uncertain slot and retry recovers same lease', async () => {
  const {store,sync}=setup();const item=await store.create(message(220));
  const original=store.booth.items;let once=true;
  const wrapped=key=>{const resource=original(key);return{...resource,update:async input=>{
    const result=await resource.update(input);if(once){once=false;throw new Error('response lost after commit');}return result;
  }}};
  wrapped.create=original.create;store.booth.items=wrapped;
  await assert.rejects(store.claim(item.token,'r1'),/response lost/);
  const slot=sync.snapshot().maps.event_booth.items.booth.data.robots.r1.slot;
  const recovered=await store.claim(item.token,'r1');
  assert.equal(recovered.leaseId,slot.leaseId);
  await assert.rejects(store.claim((await store.create(message(221))).token,'r1'),/another visitor/);
});

test('lost request publication reply retains canonical ownership and safe retry repairs feed', async () => {
  const {store}=setup();const item=await store.create(message(230));
  const original=store.publish.bind(store);let once=true;
  store.publish=async current=>{if(once){once=false;throw new Error('feed temporarily unavailable');}return original(current)};
  await assert.rejects(store.claim(item.token,'r1'),/feed temporarily unavailable/);
  const lease=(await store.get(item.token)).leaseId;
  assert.equal((await store.claim(item.token,'r1')).leaseId,lease);
  assert.equal((await store.snapshot()).requests[0].status,'reserved');
});

test('history has explicit truncation, expiry filtering, and bounded private-free robot record', async () => {
  const {store,sync}=setup();
  for(let i=0;i<16;i++) await beat(store,'r'+i);
  await assert.rejects(beat(store,'overflow'),{status:503});
  const booth=sync.snapshot().maps.event_booth.items.booth.data;
  assert.ok(Buffer.byteLength(JSON.stringify(booth))<15000);
  for(let i=0;i<501;i++) await store.feed.create({key:String(i).padStart(16,'0'),data:{token:'abcdefghij',created:i,expires:2000000,status:'pending',url:'https://example.com/'}});
  const snapshot=await store.snapshot();assert.equal(snapshot.truncated,true);assert.equal(snapshot.requests.length,500);
});

test('text-only QR fallback includes its usable link, and canceled webhook retry sends no stale QR', async () => {
  const {store}=setup();const functions=createFunctions({store,baseURL:'https://event.example'});
  const event={MessageSid:'TEXT_ONLY',From:'+16045550100',Body:'https://example.com/'};
  const reply=await functions.sms(event);assert.match(reply.body,/https:\/\/event.example\/ticket\?t=/);assert.equal(reply.body.includes('attached QR'),false);
  await store.admin({action:'cancel',token:reply.ticket.token});
  assert.equal((await functions.sms(event)).body,'<Response/>');
});

test('invalid website in a robot-prefilled draft gives a route-preserving recovery instruction', async () => {
  const {store}=setup(),home=await beat(store,'r1');const functions=createFunctions({store,baseURL:'https://event.example'});
  const reply=await functions.sms({MessageSid:'BAD_LINK',From:'+16045550100',Body:`[Twill:${home.routing_token}]\nKeep the first line so your link reaches this robot.\n\nEnter your website URL: not a website`});
  assert.match(reply.body,/doesn&apos;t look like a website address/);assert.match(reply.body,/same robot, scan its QR again/);
  assert.equal(reply.ticket,undefined);
  assert.equal((await store.snapshot()).requests.length,0);
  assert.equal((await store.routeInfo(home.routing_token)).available,true);
});

test('the website prompt routes pasted URLs with or without a space or line break', async () => {
  for (const paste of [' https://example.com/path?x=1', 'https://example.com/path?x=1', '\r\nexample.com/path?x=1']) {
    const {store}=setup(),home=await beat(store,'r1');
    const functions=createFunctions({store,baseURL:'https://event.example'});
    const reply=await functions.sms({MessageSid:'FILLED_DRAFT',From:'+16045550100',Body:`[Twill:${home.routing_token}]\r\nKeep the first line so your link reaches this robot.\r\n\r\nEnter your website URL:${paste}`});
    const request=await store.get(reply.ticket.token);
    assert.equal(request.url,'https://example.com/path?x=1');
    assert.equal(request.station,'r1');
    assert.equal(request.from,'+16045550100');
  }
});

const barrier = () => {let open,reached;const gate=new Promise(r=>open=r),ready=new Promise(r=>reached=r);return{gate,ready,open:()=>open(),reached:()=>reached()}};
test('a late release cannot delete a Keep-going re-acquisition generation', async () => {
  const {store}=setup(),item=await store.create(message(300)),claim=await store.claim(item.token,'a');
  await beat(store,'a',{state:'awaiting_card',token:item.token,lease_id:claim.leaseId});
  const pause=barrier(),clear=store.booth.clear.bind(store.booth);let once=true;
  store.booth.clear=async(...args)=>{if(once){once=false;pause.reached();await pause.gate;}return clear(...args)};
  const releasing=store.release(item.token,{station:'a',leaseId:claim.leaseId});await pause.ready;
  await assert.rejects(store.claim(item.token,'a',{leaseId:claim.leaseId}),/being canceled/);
  await assert.rejects(beat(store,'a',{state:'awaiting_card',token:item.token,lease_id:claim.leaseId}),/being canceled/);
  pause.open();await releasing;
  const next=await store.claim(item.token,'a');assert.notEqual(next.leaseId,claim.leaseId);
  await store.release(item.token,{station:'a',leaseId:claim.leaseId});
  assert.equal((await store.booth.read()).data.robots.a.slot.leaseId,next.leaseId,'old release retry cannot clear fresh lease');
  await beat(store,'a',{state:'awaiting_card',token:item.token,lease_id:next.leaseId});
});

test('a claim paused between booth reservation and request mutation cannot resurrect released lease', async () => {
  const {store}=setup(),item=await store.create(message(301)),claim=await store.claim(item.token,'a');
  const pause=barrier(),mutate=store.mutate.bind(store);let once=true;
  store.mutate=async(...args)=>{if(once){once=false;pause.reached();await pause.gate;}return mutate(...args)};
  const reclaim=store.claim(item.token,'a',{leaseId:claim.leaseId});await pause.ready;
  await store.release(item.token,{station:'a',leaseId:claim.leaseId});pause.open();
  await assert.rejects(reclaim,/reservation was canceled/);
  assert.equal((await store.get(item.token)).status,'pending');
  const next=await store.claim(item.token,'b');assert.notEqual(next.leaseId,claim.leaseId);
});

test('original SMS retries after release, transfer or activation never direct the old robot', async () => {
  for(const next of ['release','transfer','activate']) {
    const {store}=setup(),a=await beat(store,'a');await beat(store,'b');
    const f=createFunctions({store,baseURL:'https://demo.example'}),event={MessageSid:'RETRY_MOVE',From:'+16045550100',Body:`[Twill:${a.routing_token}] https://example.com/`};
    const first=await f.sms(event),item=await store.get(first.ticket.token);
    if(next==='activate') await beat(store,'a',{state:'awaiting_card',token:item.token,lease_id:item.leaseId});
    else {await store.release(item.token,{station:'a',leaseId:item.leaseId});if(next==='transfer')await store.claim(item.token,'b');}
    assert.equal((await f.sms(event)).body,'<Response/>',next);
  }
});

test('completion between original handler read and reply suppresses stale initial QR', async () => {
  const {store}=setup(),home=await beat(store,'a');const f=createFunctions({store,baseURL:'https://demo.example'});
  const settings=store.booth.settings.bind(store.booth);
  store.booth.settings=async()=>{const current=(await store.snapshot()).requests[0],item=await store.get(current.token);
    await store.finish(item.token,{station:'a',leaseId:item.leaseId,verified:true,uid:'04AABBCC'});return settings();};
  assert.equal((await f.sms({MessageSid:'DONE_DURING_REPLY',From:'+16045550100',Body:`[Twill:${home.routing_token}] https://example.com/`})).body,'<Response/>');
});

test('retained active hold is truthful after reboot; explicit matching physical recovery can clear expired request', async () => {
  const {store,advance}=setup(),item=await store.create(message(302)),claim=await store.claim(item.token,'a');
  await beat(store,'a',{state:'awaiting_card',token:item.token,lease_id:claim.leaseId});
  assert.equal((await beat(store,'a')).retained,true);
  advance(86400001);
  await assert.rejects(store.release(item.token,{station:'a',leaseId:claim.leaseId}),{status:404});
  await assert.rejects(store.release(item.token,{station:'a',leaseId:'f'.repeat(32),recovery:true}),{status:409});
  assert.equal((await store.release(item.token,{station:'a',leaseId:claim.leaseId,recovery:true})).status,'canceled');
  assert.equal((await store.release(item.token,{station:'a',leaseId:claim.leaseId,recovery:true})).status,'pending','lost recovery reply can retry');
  assert.equal((await beat(store,'a')).retained,false);
  await store.claim((await store.create(message(303))).token,'a');
});

test('staff withdrawal and activation race: one wins and active visits cannot be withdrawn', async () => {
  for(let i=0;i<12;i++) {
    const {store,peer}=setup();await beat(store,'a');const item=await store.create(message(310+i));
    await store.admin({action:'assign',station:'a',token:item.token});const claim=await store.claim(item.token,'a');
    const [withdraw,activate]=await Promise.allSettled([store.admin({action:'withdraw',station:'a',token:item.token}),
      beat(peer,'a',{state:'awaiting_card',token:item.token,lease_id:claim.leaseId})]);
    assert.equal([withdraw,activate].filter(r=>r.status==='fulfilled').length,1);
    if(activate.status==='fulfilled') {
      await assert.rejects(store.admin({action:'withdraw',station:'a',token:item.token}),/already started/);
      assert.equal((await store.get(item.token)).status,'reserved');
    } else {
      assert.equal((await store.get(item.token)).status,'pending');
      await store.admin({action:'withdraw',station:'a',token:item.token});
      await beat(store,'b');await store.admin({action:'assign',station:'b',token:item.token});
    }
  }
});

test('robot colors are editable and identify invalidates route and blocks all entry methods', async () => {
  const {store,advance}=setup(),home=await beat(store,'a');
  await beat(store,'b');await beat(store,'c');await beat(store,'d');
  assert.deepEqual((await store.snapshot()).robots.map(r=>r.color),['none','none','none','none']);
  await store.admin({action:'robot',station:'a',name:'Twill West',color:'green'});
  await store.admin({action:'identify',station:'a'});
  const command=await beat(store,'a');assert.equal(command.routing_token,null);
  assert.equal(command.identify.name,'Twill West');assert.equal(command.identify.color,'green');
  assert.equal((await store.routeInfo(home.routing_token)).available,false);
  const item=await store.create(message(350));
  await assert.rejects(store.claim(item.token,'a'),/identifying/);
  await assert.rejects(store.admin({action:'assign',station:'a',token:item.token}),/identifying/);
  await beat(store,'a',{state:'identifying'});advance(10001);
  await assert.rejects(store.admin({action:'assign',station:'a',token:item.token}),/identifying/);
  const ended=await beat(store,'a');assert.equal(ended.identify,null);assert.ok(ended.routing_token);
  await store.admin({action:'assign',station:'a',token:item.token});
  await assert.rejects(store.admin({action:'identify',station:'a'}),/free robot/);
  await assert.rejects(store.admin({action:'robot',station:'b',color:'orange'}),{status:400});
});

test('identify versus assignment is fenced atomically and cannot interrupt a winning visit', async () => {
  for(let i=0;i<12;i++){
    const {store,peer}=setup();await beat(store,'a');const item=await store.create(message(360+i));
    const result=await Promise.allSettled([store.admin({action:'identify',station:'a'}),peer.admin({action:'assign',station:'a',token:item.token})]);
    assert.equal(result.filter(r=>r.status==='fulfilled').length,1);
    const robot=(await store.booth.read()).data.robots.a;
    assert.equal(Boolean(robot.slot),result[1].status==='fulfilled');
  }
});

test('public start info chooses configured generic flow with option fallbacks and no private data', async () => {
  const {store}=setup();
  const cases=[
    ['phone',{phone:true,qr:true},'phone'],['qr',{phone:true,qr:true},'qr'],['staff',{phone:true,qr:true},'staff'],
    ['qr',{phone:true,qr:false},'staff'],['phone',{phone:false,qr:true},'qr'],['qr',{phone:false,qr:false},'staff'],
    ['phone',{phone:true,qr:false},'phone'],['staff',{phone:false,qr:true},'staff']
  ];
  for(const [preferred,options,flow] of cases){
    await store.admin({action:'settings',settings:{preferred,options,messageIntro:'Internal welcome'}});
    assert.deepEqual(await store.startInfo(),{flow,selected:false,name:'this robot',available:true});
  }
  for(const value of ['',null,123,'bad','abcdefghijk']){
    const info=await store.startInfo(value);assert.equal(info.selected,true);assert.equal(info.available,false);
    assert.equal(info.routing_token,undefined);assert.deepEqual(Object.keys(info).sort(),['available','flow','name','selected']);
  }
});

test('public start info identifies only a free current phone-enabled robot session', async () => {
  for(const condition of ['free','paused','busy','disabled','offline','expired','phoneoff','identifying']){
    const {store,advance}=setup(),home=await beat(store,'a');
    await store.admin({action:'robot',station:'a',name:'Front desk'});
    if(condition==='paused')await store.admin({action:'robot',station:'a',paused:true});
    if(condition==='disabled')await store.admin({action:'robot',station:'a',enabled:false});
    if(condition==='busy')await store.claim((await store.create(message(500))).token,'a');
    if(condition==='offline')advance(20001);
    if(condition==='expired')advance(300001);
    if(condition==='phoneoff')await store.admin({action:'robot',station:'a',options:{phone:false,qr:true}});
    if(condition==='identifying')await store.admin({action:'identify',station:'a'});
    const info=await store.startInfo(home.routing_token);assert.equal(info.selected,true,condition);
    assert.equal(info.available,condition==='free',condition);
    if(condition==='free')assert.deepEqual(info,{flow:'phone',selected:true,name:'Front desk',available:true,routing_token:home.routing_token});
    else assert.equal(info.routing_token,undefined,condition);
  }
});

test('normal SMS instructions and media follow QR, phone fallback, or staff mode without mixing', async () => {
  for(const [preferred,options,qrExpected] of [
    ['phone',{phone:true,qr:true},true],['qr',{phone:true,qr:true},true],
    ['staff',{phone:true,qr:true},false],['phone',{phone:true,qr:false},false],['staff',{phone:false,qr:false},false]
  ]){
    const {store}=setup();await store.admin({action:'settings',settings:{preferred,options,messageIntro:''}});
    const f=createFunctions({store,baseURL:'https://event.example',qrImageURL:t=>'https://event.example/qr?t='+t});
    const reply=await f.sms({MessageSid:'MODE_SMS',From:'+16045550100',Body:'https://example.com/'});
    assert.equal(reply.body.includes('<Media>'),qrExpected,preferred+JSON.stringify(options));
    assert.equal(reply.body.includes('Scan reply QR'),qrExpected);
    assert.equal(/staff/i.test(reply.body),!qrExpected);
    if(qrExpected)assert.match(reply.body,/1\. Tap the QR code attached to this text/);
    if(preferred==='staff'||qrExpected)assert.doesNotMatch(reply.body,/without a robot code/);
  }
});

test('phone-mode SMS without a robot code explains how to retry and leaves the website ready for staff', async () => {
  const {store}=setup();
  await store.admin({action:'settings',settings:{preferred:'phone',options:{phone:true,qr:false},messageIntro:''}});
  const home=await beat(store,'a');
  const f=createFunctions({store,baseURL:'https://event.example',qrImageURL:t=>'https://event.example/qr?t='+t});
  const From='+16045550100';
  const first=await f.sms({MessageSid:'MISSING_ROBOT_CODE',From,Body:'https://example.com/'});
  assert.match(first.body,/Your website: example\.com/);
  assert.match(first.body,/Your text arrived without a robot code\./);
  assert.match(first.body,/Scan the welcome QR on your robot\./);
  assert.match(first.body,/Open the new draft\. Keep its first line, add your website, and tap Send\./);
  assert.match(first.body,/Show this text to staff if you need help\./);
  assert.doesNotMatch(first.body,/<Media>|Scan reply QR|going to Robot/);
  assert.equal((await store.get(first.ticket.token)).status,'pending');
  assert.equal((await store.routeInfo(home.routing_token)).available,true);

  const retry=await f.sms({MessageSid:'RETRY_WITH_ROBOT_CODE',From,Body:`[Twill:${home.routing_token}]\n\nEnter your website URL: https://example.com/`});
  assert.match(retry.body,/going to Robot 1/);
  assert.equal((await store.get(retry.ticket.token)).station,'a');
});

test('automatic routed success has only robot instructions and no unused QR picture', async () => {
  const {store}=setup(),home=await beat(store,'a');
  const f=createFunctions({store,baseURL:'https://event.example',qrImageURL:t=>'https://event.example/qr?t='+t});
  const reply=await f.sms({MessageSid:'AUTO_CLEAN',From:'+16045550100',Body:`[Twill:${home.routing_token}] https://example.com/`});
  assert.match(reply.body,/going to Robot 1/);assert.equal(/staff/i.test(reply.body),false);
  assert.equal(reply.body.includes('<Media>'),false);assert.equal(reply.body.includes('Scan reply QR'),false);
});

test('failed automatic route uses a QR fallback only when enabled; blocked sender never gets a second-robot invitation', async () => {
  for(const qr of [true,false]){
    const {store,advance}=setup(),home=await beat(store,'a');
    await store.admin({action:'settings',settings:{preferred:'phone',options:{phone:true,qr},messageIntro:''}});
    advance(20001);const f=createFunctions({store,baseURL:'https://event.example',qrImageURL:t=>'https://event.example/qr?t='+t});
    const reply=await f.sms({MessageSid:'AUTO_STALE',From:'+16045550100',Body:`[Twill:${home.routing_token}] https://example.com/`});
    assert.match(reply.body,/no longer available/);assert.equal(reply.body.includes('<Media>'),qr);
    assert.doesNotMatch(reply.body,/without a robot code/);
    assert.equal(reply.body.includes('Scan reply QR'),qr);
  }
  const {store}=setup(),a=await beat(store,'a'),b=await beat(store,'b');
  const f=createFunctions({store,baseURL:'https://event.example',qrImageURL:t=>'https://event.example/qr?t='+t});
  await f.sms({MessageSid:'BLOCK_A',From:'+16045550100',Body:`[Twill:${a.routing_token}] https://example.com/`});
  const reply=await f.sms({MessageSid:'BLOCK_B',From:'+16045550100',Body:`[Twill:${b.routing_token}] https://other.example/`});
  assert.match(reply.body,/already helping you/);assert.equal(reply.body.includes('<Media>'),false);
  assert.equal(reply.body.includes('Scan reply QR'),false);
});

test('a valid selected robot follows the configured visitor flow and never leaks a routing marker into QR or staff flows', async () => {
  const {store}=setup(),home=await beat(store,'a');
  for(const preferred of ['phone','qr','staff']){
    await store.admin({action:'settings',settings:{preferred,options:{phone:true,qr:true},messageIntro:''}});
    const info=await store.startInfo(home.routing_token);
    assert.equal(info.flow,preferred);assert.equal(info.selected,true);assert.equal(info.available,true);
    assert.equal(info.routing_token,preferred==='phone'?home.routing_token:undefined);
  }
  await store.admin({action:'settings',settings:{preferred:'phone',options:{phone:true,qr:true},messageIntro:''}});
  await store.admin({action:'robot',station:'a',options:{phone:true,qr:false}});
  assert.equal((await store.startInfo(home.routing_token)).flow,'phone');
  await store.admin({action:'settings',settings:{preferred:'qr',options:{phone:true,qr:true},messageIntro:''}});
  const fallback=await store.startInfo(home.routing_token);
  assert.equal(fallback.flow,'staff');assert.equal(fallback.routing_token,undefined);
});

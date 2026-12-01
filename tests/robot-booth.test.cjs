const {test}=require('node:test');const assert=require('node:assert/strict');
async function fixture(){const {BoothSession}=await import('../robot/booth-session.js');let clock=0,resolve,fail=false,calls=0,closed=false,status={state:'idle'},applied=[],assignments=[];const timers=[];
 const reply={name:'Robot 1',enabled:true,paused:false,preferred:'phone',options:{qr:true,phone:true},assignment:null};
 const booth=new BoothSession({station:'r1',version:'0.12.0',now:()=>clock,post:async()=>{calls++;if(fail)throw new Error('offline');if(resolve===true)await new Promise(r=>resolve=r);return {...reply}},status:()=>status,canAccept:()=>status.state==='idle',apply:value=>applied.push(value),onAssignment:async value=>assignments.push(value),schedule:fn=>{timers.push(fn);return timers.length},cancel(){}});
 return {booth,reply,applied,assignments,timers,get calls(){return calls},setStatus:v=>status=v,advance:ms=>clock+=ms,fail:()=>fail=true,block:()=>resolve=true,release:()=>resolve?.()};}
test('heartbeat serializes requests, gates stale data, and never accepts while busy',async()=>{const f=await fixture();assert.equal(f.booth.available(),false);await f.booth.refresh();assert.equal(f.booth.available(),true);f.advance(20001);assert.equal(f.booth.available(),false);f.block();const a=f.booth.refresh(),b=f.booth.refresh();assert.equal(f.calls,2);f.release();await Promise.all([a,b]);f.setStatus({state:'writing'});f.reply.assignment={id:'one',token:'abcdefghij'};await f.booth.refresh();assert.deepEqual(f.assignments,[]);});
test('desired disabled/pause/options apply only at idle and unresponsive server blocks new work',async()=>{const f=await fixture();await f.booth.refresh();f.setStatus({state:'writing'});f.reply.enabled=false;await f.booth.refresh();assert.equal(f.applied.at(-1).enabled,true);f.setStatus({state:'idle'});await f.booth.refresh();assert.equal(f.applied.at(-1).enabled,false);assert.equal(f.booth.available(),false);f.reply.enabled=true;await f.booth.refresh();f.fail();await f.booth.refresh();assert.equal(f.booth.available(),false);});
test('offered assignments only enter an idle enabled robot; closing ignores late replies',async()=>{const f=await fixture();f.reply.assignment={id:'one',token:'abcdefghij'};await f.booth.refresh();assert.equal(f.assignments.length,1);f.block();const pending=f.booth.refresh();f.booth.close();f.release();await pending;assert.equal(f.assignments.length,1);});

test('assignment activation waits for the poll to finish and cannot deadlock on its own heartbeat',async()=>{
 const {BoothSession}=await import('../robot/booth-session.js');let state='idle',activated=false,calls=0,session;
 session=new BoothSession({station:'r1',version:'test',status:()=>({state}),canAccept:()=>state==='idle',apply(){},schedule(){},cancel(){},
 post:async(path,data)=>{calls++;return {name:'Robot 1',enabled:true,paused:false,options:{phone:true,qr:true},assignment:state==='idle'?{id:'a',token:'abcdefghij'}:null}},
 onAssignment:async()=>{state='claiming';await session.activate({token:'abcdefghij',lease_id:'lease'});activated=true}});
 await session.refresh();for(let i=0;i<10;i++)await new Promise(setImmediate);
 assert.equal(activated,true);assert.equal(calls,2);session.close();
});

test('personality settings are read from each heartbeat and legacy replies stay quiet', async () => {
  const f = await fixture();
  await f.booth.refresh();
  assert.equal(f.booth.desired.beepVolume, 0);
  assert.equal(f.booth.desired.motion, undefined);
  f.setStatus({ state: 'writing' });
  Object.assign(f.reply, { motion: false, beepVolume: 35 });
  await f.booth.refresh();
  assert.equal(f.booth.desired.motion, false);
  assert.equal(f.booth.desired.beepVolume, 35);
  f.reply.beepVolume = 101;
  await f.booth.refresh();
  assert.equal(f.booth.desired.beepVolume, 0);
});

const {test}=require('node:test');
const assert=require('node:assert/strict');
async function fixture({failConfirm=false,waitClaim=false,failRelease=false}={}) {
 const {EventController}=await import('../robot/controller.js');
 const events=[],timers=new Map();let id=0,release,reading=false;
 const controller=new EventController({station:'robot-1',camera:{stop:async()=>events.push('camera.stop')},decode:()=>{},
  post:async(route,data)=>{events.push({route,data});if(failRelease&&route==='/api/release')throw new Error('offline');if(waitClaim&&route!=='/api/release')await new Promise(r=>release=r);return {token:'abcdefghij',url:'https://example.com',lease_id:'a'.repeat(32),lease_until:Date.now()+120000}},
  confirmClaim:async claim=>{events.push('confirmed');if(failConfirm)throw new Error('connection lost')},
  makeReader:()=>{reading=true;events.push('reader');return {configure(){},inspect(){},close(){reading=false}}},report:(state,text)=>events.push({state,text}),
  schedule:fn=>{timers.set(++id,fn);return id},cancel:key=>timers.delete(key),receipt:{load(){},save(){},clear(){}}});
 return {controller,events,get reading(){return reading},release:()=>release?.()};
}
test('staff handoff shares confirmed reservation and fresh NFC placement',async()=>{
 for(const route of ['staff']) {
  const f=await fixture();await f.controller.startToken('abcdefghij');
  assert.equal(f.controller.state,'awaiting_card');assert.equal(f.controller.claim.token,'abcdefghij');
  assert.ok(f.events.indexOf('confirmed')<f.events.indexOf('reader'));
  assert.equal(f.events.find(x=>x.route).route,'/api/claim');
  assert.equal(f.controller.confirmCancel(),true);await f.controller.cancelClaim();
  assert.equal(f.controller.state,'ready');assert.equal(f.reading,false);
 }
});
test('a second handoff cannot start a second visit while a robot is occupied',async()=>{
 const f=await fixture();await f.controller.startToken('abcdefghij');const count=f.events.length;
 assert.equal(await f.controller.startToken('abcdefghij'),false);assert.equal(await f.controller.startToken('klmnopqrst'),false);
 assert.equal(f.events.length,count);
});
test('malformed token is rejected locally and failed activation never opens the NFC field',async()=>{
 const f=await fixture({failConfirm:true});await f.controller.startToken('123');assert.equal(f.events.some(x=>x.route),false);
 await f.controller.startToken('abcdefghij');assert.equal(f.reading,false);assert.equal(f.controller.state,'error');
});
test('a claim reply arriving after stop is released and cannot open NFC',async()=>{
 const f=await fixture({waitClaim:true});const pending=f.controller.startToken('abcdefghij');await new Promise(setImmediate);
 await f.controller.stop();f.release();await pending;
 assert.equal(f.reading,false);assert.ok(f.events.some(x=>x.route==='/api/release'));
});

test('a canceled late claim with a failed release stays held instead of silently restarting',async()=>{
 const f=await fixture({waitClaim:true,failRelease:true});const pending=f.controller.startToken('abcdefghij');await new Promise(setImmediate);
 await f.controller.stop();f.release();await pending;
 assert.equal(f.reading,false);assert.equal(f.controller.state,'interrupted');assert.equal(f.controller.claim.token,'abcdefghij');
 assert.equal(await f.controller.startToken('klmnopqrst'),false);
});

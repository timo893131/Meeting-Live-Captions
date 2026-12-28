import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import WebSocket from 'ws';
const base=process.env.CAPTION_TEST_URL||'http://127.0.0.1:8787';
function inbox(ws){const queue=[],waiters=[];ws.on('message',raw=>{const m=JSON.parse(raw);if(waiters.length)waiters.shift()(m);else queue.push(m);});return async type=>{for(;;){const m=queue.length?queue.shift():await new Promise(resolve=>waiters.push(resolve));if(m.type===type)return m;}};}
test('Cloudflare assets, password/invite auth, broadcast, QR and room deletion',{timeout:20000},async t=>{
 const sockets=[];let room;
 t.after(async()=>{if(room)await fetch(base+'/api/rooms/'+room.id,{method:'DELETE',headers:{Authorization:'Bearer '+room.hostToken}}).catch(()=>{});for(const ws of sockets)ws.terminate();});
 const health=await (await fetch(base+'/api/health')).json();assert.equal(health.ok,true);assert.equal(health.runtime,'cloudflare');
 assert.match(await (await fetch(base)).text(),/聚會字幕/);assert.match(await (await fetch(base+'/glossary.js')).text(),/correctText/);
 const response=await fetch(base+'/api/rooms',{method:'POST'});assert.equal(response.status,201);room=await response.json();
 const open=async credentials=>{const ws=new WebSocket(base.replace(/^http/,'ws')+'/ws?room='+room.id);sockets.push(ws);const next=inbox(ws);await once(ws,'open');ws.send(JSON.stringify({type:'join',room:room.id,...credentials}));return {ws,next};};
 const bad=await open({password:'wrong'});assert.equal((await once(bad.ws,'close'))[0],1008);
 const host=await open({role:'host',token:room.hostToken});await host.next('ready');
 const viewer=await open({password:room.password});assert.equal((await viewer.next('ready')).hostOnline,true);
 const invited=await open({invite:room.viewerToken});await invited.next('ready');
 host.ws.send(JSON.stringify({type:'caption',text:'平安',final:false}));assert.equal((await viewer.next('interim')).text,'平安');
 viewer.ws.send(JSON.stringify({type:'caption',text:'unauthorized',final:true}));
 host.ws.send(JSON.stringify({type:'caption',text:'耶穌基督的恩典',final:true}));assert.equal((await viewer.next('final')).entry.text,'耶穌基督的恩典');assert.equal((await invited.next('final')).entry.text,'耶穌基督的恩典');
 const fixed=(await host.next('final')).entry;
 viewer.ws.send(JSON.stringify({type:'edit',id:fixed.id,text:'unauthorized'}));
 host.ws.send(JSON.stringify({type:'edit',id:'missing',text:'無此字幕'}));host.ws.send(JSON.stringify({type:'edit',id:fixed.id,text:'  '}));
 host.ws.send(JSON.stringify({type:'edit',id:fixed.id,text:'耶穌基督的恩典。'}));
 assert.deepEqual((await viewer.next('edit')).entry,{...fixed,text:'耶穌基督的恩典。'});
 const late=await open({password:room.password});assert.deepEqual((await late.next('ready')).history.map(e=>e.text),['耶穌基督的恩典。']);
 assert.equal((await fetch(base+'/api/qr?room='+room.id)).status,403);
 const qr=await fetch(base+'/api/qr?room='+room.id,{headers:{Authorization:'Bearer '+room.hostToken}});assert.match(qr.headers.get('content-type'),/image\/svg\+xml/);assert.match(await qr.text(),/<svg/);
 assert.equal((await fetch(base+'/api/rooms/'+room.id,{method:'DELETE'})).status,403);
 assert.equal((await fetch(base+'/api/rooms/'+room.id,{method:'DELETE',headers:{Authorization:'Bearer '+room.hostToken}})).status,200);
 await viewer.next('closed');assert.equal((await fetch(base+'/api/qr?room='+room.id)).status,404);
 const unavailable=await fetch(base+'/api/rooms/invalid',{method:'DELETE'});assert.equal(unavailable.status,404);
});

// CAPTION_TEST_KEEP=file leaves the room open and writes it there; CAPTION_TEST_ROOM=file checks such a room again
// (after a restart: the captions must come back from storage).
test('the whole meeting is kept: newest captions on joining, earlier ones in pages',{timeout:40000},async t=>{
 const fs=await import('node:fs'),again=process.env.CAPTION_TEST_ROOM,keep=process.env.CAPTION_TEST_KEEP,sockets=[];
 const room=again?JSON.parse(fs.readFileSync(again,'utf8')):await (await fetch(base+'/api/rooms',{method:'POST'})).json();
 t.after(async()=>{if(!keep)await fetch(base+'/api/rooms/'+room.id,{method:'DELETE',headers:{Authorization:'Bearer '+room.hostToken}}).catch(()=>{});for(const ws of sockets)ws.terminate();});
 const open=async credentials=>{const ws=new WebSocket(base.replace(/^http/,'ws')+'/ws?room='+room.id);sockets.push(ws);const next=inbox(ws);await once(ws,'open');ws.send(JSON.stringify({type:'join',room:room.id,...credentials}));return {ws,next};};
 const texts=Array.from({length:430},(_,i)=>'第'+i+'句');
 const host=await open({role:'host',token:room.hostToken});await host.next('ready');
 if(!again){
  for(const text of texts)host.ws.send(JSON.stringify({type:'caption',text,final:true}));
  const sent=[];for(const _ of texts)sent.push((await host.next('final')).entry);
  host.ws.send(JSON.stringify({type:'edit',id:sent[70].id,text:'改過'}));await host.next('edit');
 }
 texts[70]='改過';
 const viewer=await open({password:room.password});let page=await viewer.next('ready'),all=page.history;assert.equal(all.length,200);
 while(page.more){viewer.ws.send(JSON.stringify({type:'history',before:all[0].id}));page=await viewer.next('history');all=[...page.entries,...all];}
 assert.deepEqual(all.map(e=>e.text),texts);
 if(again){host.ws.send(JSON.stringify({type:'caption',text:'重啟後',final:true}));assert.equal((await viewer.next('final')).entry.text,'重啟後');}
 if(keep)fs.writeFileSync(keep,JSON.stringify(room));
});

// Verse text (M2): host only, through the room; never cached. CAPTION_TEST_VERSE='弗1:23' also checks a verse is there
// (after scripts/upload_scripture.py has filled the bucket).
test('verses: only the host of an open room may read them',{timeout:20000},async t=>{
 const health=await (await fetch(base+'/api/health')).json();
 if(!health.verses){t.skip('SCRIPTURE bucket not bound');return;}
 const room=await (await fetch(base+'/api/rooms',{method:'POST'})).json();
 t.after(()=>fetch(base+'/api/rooms/'+room.id,{method:'DELETE',headers:{Authorization:'Bearer '+room.hostToken}}).catch(()=>{}));
 const ask=(query,token)=>fetch(base+'/api/verses?'+query,token?{headers:{Authorization:'Bearer '+token}}:{});
 assert.equal((await ask('refs=弗1:23')).status,403);  // no room
 assert.equal((await ask('room='+room.id+'&refs=弗1:23')).status,403);  // no token
 assert.equal((await ask('room='+room.id+'&refs=弗1:23',room.viewerToken)).status,403);  // a viewer's invite is not enough
 assert.equal((await ask('room='+room.id+'&refs=弗7:1',room.hostToken)).status,400);
 const ok=await ask('room='+room.id+'&refs='+encodeURIComponent(process.env.CAPTION_TEST_VERSE||'弗1:23'),room.hostToken);
 assert.equal(ok.status,200);assert.equal(ok.headers.get('cache-control'),'no-store');
 const body=await ok.json();assert.ok(Array.isArray(body.verses)&&Array.isArray(body.missing));
 if(process.env.CAPTION_TEST_VERSE)assert.equal(body.verses.length,1,'verse found in the bucket');
 assert.equal((await fetch(base+'/api/rooms/'+room.id,{method:'DELETE',headers:{Authorization:'Bearer '+room.hostToken}})).status,200);
 assert.equal((await ask('room='+room.id+'&refs=弗1:23',room.hostToken)).status,403);  // closed room
});


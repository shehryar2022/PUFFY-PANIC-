const assert=require('node:assert/strict')
const fs=require('node:fs')
const {spawnSync}=require('node:child_process')
const vm=require('node:vm')
const test=require('node:test')
const html=fs.readFileSync('index.html','utf8')
const app=html.split('<script type="module">')[1].split('</script>')[0]
const version=require('../version.json')
const rules=require('../database.rules.json').rules
function section(start,end){
 const a=app.indexOf(start),b=app.indexOf(end,a)
 assert(a>=0&&b>a)
 return app.slice(a,b)
}
test('release metadata and JavaScript parse',()=>{
 const result=spawnSync(process.execPath,['--input-type=module','--check'],{input:app})
 assert.equal(result.status,0,result.stderr.toString())
 assert(app.includes("APP_VERSION='"+version.currentVersion+"'"))
 assert(fs.readFileSync('sw.js','utf8').includes("SW_VERSION='"+version.currentVersion+"'"))
 assert.equal(version.currentVersion,require('../package.json').version)
 assert.equal(version.latestVersion,version.currentVersion)
})
test('rank projection includes indexed scores and no private fields',()=>{
 const c={}
 vm.runInNewContext(section('const categories=','async function publishRank')+';this.fields=Object.keys(categories)',c)
 const row=c.rankRow({displayName:'Puff',equippedItems:{color:3,species:4},email:'private',history:{},provider:'private',uid:'private'})
 assert.deepEqual([...c.fields],rules.ppRanks['.indexOn'])
 assert.deepEqual(Object.keys(row),['displayName','species','color',...c.fields])
 assert.equal(rules.ppRanks.$uid.$other['.validate'],false)
})
test('one finished match grants a single award after retry, concurrent callbacks and reload',async()=>{
 for(const [role,winner,xp,won,tasks] of [['Citizen','Crew',65,true,1],['Jester','Crew',60,true,0],['Imposter','Imposter',60,true,0],['Doctor','Imposter',25,false,1]]){
  let writes=0
  const raw={xp:90,level:1,wins:0,losses:0,totalMatches:0,tasksCompleted:0,imposterWins:0,goodTeamWins:0}
  const c={room:'id',user:{uid:'abc'},rt:{},ref:(_,path)=>path,$:()=>null,serverTimestamp:()=>1,
   savedMatchIds:new Set(),maps:[[0,0,0,0,['station']]],publishRank:async()=>{},
   rtdbDiag:(_a,_b,e)=>{throw e},get:async()=>({val:()=>raw}),
   update:async(path,changes)=>{
    assert.equal(path,'ppProfiles/abc')
    writes++
    Object.assign(raw,changes,{history:{id:changes['history/id']}})
   }}
  vm.runInNewContext(section('const rtdbCrew=', 'const rtdbClean=')+section('async function recordResult','async function commitMeeting'),c)
  const st={winner,map:0,roles:{abc:role},doneKeys:{abc_0:true}}
  await Promise.all([c.recordResult('id',st),c.recordResult('id',st)])
  c.savedMatchIds.clear()
  await c.recordResult('id',st)
  assert.equal(writes,1)
  assert.equal(raw.xp,90+xp)
  assert.equal(raw.level,2)
  assert.equal(raw.totalMatches,1)
  assert.equal(raw.wins,+won)
  assert.equal(raw.tasksCompleted,tasks)
 }
})
test('Firebase-direct start writes one Imposter and the complete roster atomically',async()=>{
 for(const n of [2,3,4,5,6]){
  const players=Object.fromEntries(Array.from({length:n},(_,i)=>['p'+i,{ready:true,connected:true}]))
  const writes=[]
  const c={auth:null,user:{uid:'p0'},rtdbProviderOf:()=> 'anonymous',clock:()=>10,s:{players,map:0,host:'p0',phase:'lobby',jester:true},room:'id',rt:{},ref:(_,p)=>p,update:async(p,obj)=>writes.push(obj),maps:[[0,0,0,0,[1,2,3,4,5]]],rtdbRoster:s=>Object.keys(s.players),rtdbDiag:(_a,_b,e)=>e.message}
  vm.runInNewContext(section('const rtdbCrew=','const rtdbClean=')+section('function rtdbSpawn','async function rtdbFinishMatch')+section('async function rtdbApi','async function ensureFirebaseAuth'),c)
  if(n<3||n>5){await assert.rejects(c.rtdbApi('start'),/Everyone/);continue}
  await c.rtdbApi('start')
  assert.equal(writes.length,1)
  assert.equal(writes[0]['live/phase'],'play')
  const roles=Object.keys(players).map(uid=>writes[0]['secrets/'+uid].role)
  assert.equal(roles.filter(x=>x==='Imposter').length,1)
  assert.equal(roles.includes('Jester'),n===5)
 }
})

const server=fs.readFileSync('server.cjs','utf8')
test('all 60 missions are reachable from spawn, with identical maps and ballots on both transports',()=>{
 const shared=section('function voteTarget','const colors=')
 assert(server.includes(shared))
 const c={}
 vm.runInNewContext(shared+section('const mapNav=','function clearLine')+';this.maps=maps',c)
 for(const [m,[name,,w,h,spots,walls]] of c.maps.entries()){
  assert.equal(spots.length,12)
  const queue=[[0,0]],visited=new Set(),available=new Set()
  for(const [x,z] of queue){
   if(Math.abs(x)>w||Math.abs(z)>h||visited.has(x+','+z)||c.solid(m,x,z))continue
   visited.add(x+','+z)
   queue.push([x+.5,z],[x-.5,z],[x,z+.5],[x,z-.5])
   const i=spots.findIndex(([,a,b])=>Math.hypot(x-a,z-b)<3.1)
   if(i>=0)available.add(i)
  }
  spots.forEach(([label,x,z],i)=>{
   assert(available.has(i),name+' inaccessible: '+label)
   assert(walls.every(([a,b,u,v])=>Math.abs(x-a)>=u/2+1||Math.abs(z-b)>=v/2+1),name+' wall collision: '+label)
  })
 }
})
test('living votes only, unique leader wins, ties and skip spare everyone',()=>{
 const c={}
 vm.runInNewContext(section('function voteTarget','const maps='),c)
 const alive=['a','b','c']
 assert.equal(c.voteTarget(alive,{a:'b',b:'c',c:'b',dead:'c'}),'b')
 assert.equal(c.voteTarget(alive,{a:'b',b:'a'}),null)
 assert.equal(c.voteTarget(alive,{a:'skip',b:'skip',c:'a'}),null)
 assert.equal(c.voteTarget(alive,{a:'b',b:'dead'}),'b')
 assert.equal(c.voteTarget(alive,{}),null)
})
test('both engines keep 1v1 going and end on final kill, ejection or completed tasks',async()=>{
 for(const [living,progress,winner] of [['ia',1,null],['i',1,'Imposter'],['ab',1,'Crew'],['ia',12,'Crew'],['iab',24,'Crew']]){
  const players={},a={}
  for(const uid of 'iab'){players[uid]={dead:!living.includes(uid)};a[uid]={role:uid==='i'?'Imposter':'Citizen'}}
  const s={phase:'play',players,map:0,host:'host',round:1,total:24,progress,doneKeys:{}}
  for(const v in a){
   a[v].done=Array.from({length:progress===24||progress===12&&v==='a'?12:v==='a'?1:0},(_,i)=>i)
   for(const i of a[v].done)s.doneKeys[v+'_'+i]=true
  }
  const c={s,room:'id',user:{uid:'host'},maps:[[0,0,0,0,Array(12)]],crew:a=>a.role!=='Imposter',update:async()=>{},rt:{},ref:(_,path)=>path,get:async path=>({exists:()=>true,val:()=>a[path.at(-1)]}),
   rtdbFinishMatch:async(_,s,w)=>c.direct=w,finish:(_,w)=>c.local=w,direct:null,local:null}
  vm.runInNewContext(section('const rtdbCrew=','const rtdbClean=')+section('const rtdbRoster=','const rtdbAlive=')+section('const rtdbAlive=','\nfunction ' ).split('\n')[0]+'\n'+section('async function rtdbVictory','async function recordResult')+server.slice(server.indexOf('const roster='),server.indexOf('function publish('))+server.slice(server.indexOf('function victory('),server.indexOf('function finish(')),c)
  await c.rtdbVictory('id',s)
  c.victory({a,s})
  assert.equal(c.direct,winner)
  assert.equal(c.local,winner)
 }
})

test('direct host commits one child-level write per action and preserves rejected events',async()=>{
 const players={a:{x:0,z:0},b:{x:1,z:1},c:{x:2,z:1}}
 const s={map:0,host:'a',phase:'play',round:1,players,alarm:10,total:24,progress:0}
 const state={live:s,votes:{a:'b'},chat:{msg:'Hello'},'secrets/a':{role:'Imposter',next:0},'secrets/b':{role:'Citizen',shield:0}}
 const writes=[],errors=[]
 const c={rt:{},room:'id',user:{uid:'a'},s,updateBlocked:false,clock:()=>50000,
  ref:(_,path)=>path,clearLine:()=>true,dist:(p,q)=>Math.hypot(p.x-q.x,p.z-q.z),
  rtdbEventsSeen:new Set(),rtdbEventsCache:new Map(),rtdbAlive:st=>Object.keys(players).filter(k=>!st.players[k].dead),
  get:async path=>{
   const data=state[path.slice('ppLive/id/'.length)]
   return {val:()=>data,forEach:fn=>Object.keys(data).forEach(key=>fn({key}))}
  },
  update:async(path,patch)=>{
   assert.equal(path,'ppLive/id')
   if('events/rejected' in patch)throw Error('PERMISSION_DENIED')
   writes.push(patch)
  },
  toast:()=>{},rtdbDiag:(op,path,error)=>errors.push([op,path,error.message])}
 vm.runInNewContext(section('function voteTarget','const colors=')+section('async function commitMeeting','async function resolveRtdbMeeting')+section('const eventExpired','async function rtdbHousekeep'),c)
 const send=(id,op,u,target)=>c.processRtdbEvent('id',id,{op,u,target,round:1,ts:50000})
 await Promise.all([send('one','kill','a','b'),send('one','kill','a','b')])
 assert.equal(writes.length,1)
 assert.equal(writes[0]['live/players/b/dead'],true)
 assert.equal(writes[0]['secrets/a/next'],73000)
 assert.equal(writes[0]['events/one'],null)
 players.b.dead=true
 s.bodies={b:{x:1,z:1}}
 await send('two','report','c','b')
 assert.equal(writes[1]['live/phase'],'meeting')
 assert.equal(writes[1]['chat/msg'],null)
 assert.equal(writes[1]['votes/a'],null)
 assert(!('chat' in writes[1]||'votes' in writes[1]))
 await send('three','alarm','b')
 assert.deepEqual(Object.keys(writes[2]),['events/three'])
 await send('rejected','alarm','c')
 assert.equal(writes.length,3)
 assert.equal(errors.length,1)
 assert.match(errors[0][1],/meeting/)
 assert.equal(errors[0][2],'PERMISSION_DENIED')
})

function deckContext(){
 const c={}
 vm.runInNewContext(section('function voteTarget','const colors=')+section('const mapNav=',"import * as T")+';this.maps=maps',c)
 return c
}
test('portals only reach adjacent rooms with distinct landings and a shared cooldown',()=>{
 const c=deckContext()
 for(const [m,map] of c.maps.entries()){
  const {pads}=map[6]
  assert.equal(pads.length,13)
  assert.deepEqual([...pads.map(p=>p.number)].sort((a,b)=>a-b),Array.from({length:13},(_,i)=>i))
  for(const source of pads){
   assert.equal(c.padAt(m,source).id,source.id)
   assert.equal(c.portalTrip(m,source,source.id,5000),null)
   for(const pad of pads){
    if(!pad.number||Math.abs(pad.number-source.number)!==1){
     assert.equal(c.portalTrip(m,source,pad.id,5000),null)
     continue
    }
    if(source.number)assert.equal(Math.hypot(pad.cx-source.cx,pad.cz-source.cz),11)
    const slots=new Set()
    for(let seat=0;seat<5;seat++){
     const trip=c.portalTrip(m,source,pad.id,5000,seat,8)
     assert(trip)
     slots.add([trip.x,trip.z].join())
     assert.equal(c.zoneAt(m,trip),pad.id)
     assert.equal(c.padAt(m,trip).id,pad.id)
     assert.equal(c.solid(m,trip.x,trip.z),false)
     const next=source.number?source:pads.find(p=>p.number===2)
     assert.equal(c.portalTrip(m,trip,next.id,8999,0,8),null)
     assert(c.portalTrip(m,trip,next.id,9000,0,8))
    }
    assert.equal(slots.size,5)
   }
  }
  assert.equal(c.portalTrip(m,{x:3,z:3},0,5000),null)
  assert.equal(c.portalTrip(m,pads[0],99,5000),null)
 }
})
test('walls and even open door thresholds prevent cross-room sightings',()=>{
 const c=deckContext()
 for(const [m,map] of c.maps.entries()){
  for(const [x,z,vertical] of map[6].doors){
   const dx=vertical?1:0,dz=vertical?0:1
   const a={x:x-dx,z:z-dz},b={x:x+dx,z:z+dz}
   assert(c.clearLine(m,a,b,.57))
   assert(!c.inSight(m,a,b,4))
   assert(c.inSight(m,a,{x:x-1.25*dx,z:z-1.25*dz},4))
  }
  for(const [x,z,w,d] of map[5]){
   const dx=w<d?1:0,dz=w<d?0:1
   assert(!c.inSight(m,{x:x-dx,z:z-dz},{x:x+dx,z:z+dz},4))
  }
 }
})
test('each stage allows exactly the unlocked rooms by walking and portal, even with a single worker',()=>{
 const c=deckContext()
 for(const [m,map] of c.maps.entries()){
  const {pads,gates,screens}=map[6]
  assert(gates.length>0)
  for(const [x,z] of screens)assert(!c.inSight(m,{x:x-1.9,z},{x:x+1.9,z},5))
  for(const progress of [0,2,4,6,8]){
   const limit=progress+4
   assert.equal(c.openRooms(progress+1),limit)
   const available=new Set(),queue=[[0,0]],visited=new Set()
   for(const [x,z] of queue){
    const key=x+','+z
    if(visited.has(key))continue
    visited.add(key)
    if(c.solid(m,x,z,.57,progress))continue
    const id=c.zoneAt(m,{x,z})
    if(id<12){
     const [,sx,sz]=map[4][id]
     assert(pads[id].number<=limit,map[0]+' entered locked room '+pads[id].number)
     if(Math.hypot(x-sx,z-sz)<3)available.add(id)
    }
    queue.push([x+.5,z],[x-.5,z],[x,z+.5],[x,z-.5])
   }
   for(const pad of pads.filter(p=>p.number)){
    const src=pads.find(p=>p.number===pad.number-1)
    assert.equal(available.has(pad.id),pad.number<=limit,map[0]+' mission '+pad.number+' at '+progress)
    assert.equal(!!c.portalTrip(m,src,pad.id,5000,0,progress),pad.number<=limit)
   }
  }
 }
})
test('real task handlers unlock room 5 for everyone after two living crew completions',async()=>{
 let time=100000
 const local={publish(){},randomInt:()=>1,now:()=>time,crew:a=>!['Imposter','Jester'].includes(a.role)}
 const slice=(a,b)=>server.slice(server.indexOf(a),server.indexOf(b,server.indexOf(a)))
 vm.runInNewContext(slice('function voteTarget','const rooms=')+slice('const check=','const clean=')+
  slice('const roster=','function publish')+slice('function secret(','function finish(')+slice('function game(','async function api(')+';this.maps=maps',local)
 const direct=deckContext()
 Object.assign(direct,{Date:{now:()=>time},auth:null,room:'test',rt:{},rtdbProviderOf:()=> 'anonymous',clock:()=>time,
  dist:(a,b)=>Math.hypot(a.x-b.x,a.z-b.z),ref:(_,path)=>path,increment:x=>x,serverTimestamp:()=>time,
  update:async(path,patch)=>{if(patch['live/progress'])direct.s.progress+=patch['live/progress']}})
 vm.runInNewContext(section('const rtdbCrew=','const rtdbClean=')+';let localChallenge;'+section('async function rtdbApi','async function ensureFirebaseAuth'),direct)
 for(const [ctx,isLocal] of [[local,true],[direct,false]]){
  const players={},a={},s={map:0,progress:0,players,phase:'play',round:1}
  const room={s,a}
  ctx.s=s
  const pad=n=>ctx.maps[0][6].pads.find(p=>p.number===n)
  const i=pad(1).id,[,x,z]=ctx.maps[0][4][i]
  for(const role of ['Imposter','Jester','Ghost','Doctor','Citizen']){
   a[role]={role:role==='Ghost'?'Citizen':role,done:[]}
   players[role]={x:x+2,z,dead:role==='Ghost'}
  }
  async function action(uid,op,fields={}){
   const data={op,round:1,...fields}
   if(isLocal)return ctx.game(room,uid,data)
   ctx.user={uid};ctx.me=a[uid]
   return ctx.rtdbApi(op,data)
  }
  for(const uid of Object.keys(a)){
   const {sequence}=await action(uid,'begin',{i})
   time+=2000
   await action(uid,'task',{i,answer:sequence})
   assert.equal(s.progress,uid==='Doctor'?1:uid==='Citizen'?2:0)
   players[uid]={...pad(4)}
   if(s.progress<2)await assert.rejects(action(uid,'portal',{to:pad(5).id}))
  }
  for(const uid of Object.keys(a)){
   const landing=await action(uid,'portal',{to:pad(5).id})
   assert.equal(ctx.zoneAt(0,landing),pad(5).id)
  }
 }
})
test('gameplay cues honor mute and reduced motion independently and remove particles',()=>{
 let notes=0,stars=0,quiet=true
 const c={document:{hidden:false,body:{animate(){},append(){stars++}},
  createElement:()=>({style:{},remove(){stars--},animate:()=>({set onfinish(fn){fn()}})})},
  matchMedia:()=>({matches:quiet}),tau:2*Math.PI,opt:{sound:false,particles:'low'},
  AudioContext:class {
   currentTime=0
   resume(){}
   createOscillator(){return {frequency:{exponentialRampToValueAtTime(){}},connect(){},start(){notes++},stop(){}}}
   createGain(){return {gain:{setValueAtTime(){},linearRampToValueAtTime(){},exponentialRampToValueAtTime(){}},connect(){}}}
  }}
 vm.runInNewContext('let audio;'+section('const motifs=','const paths=')+';this.kinds=Object.keys(motifs)',c)
 for(const k of c.kinds)c.cue(k)
 assert.equal(notes,0)
 assert.equal(stars,0)
 c.opt.sound=true
 for(const k of c.kinds){const n=notes;c.cue(k);assert(notes>n)}
 quiet=false;c.opt.sound=false
 const n=notes
 for(const k of c.kinds)c.cue(k)
 assert.equal(n,notes)
 assert.equal(stars,0)
})

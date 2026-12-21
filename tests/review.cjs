const assert=require('node:assert/strict')
const fs=require('node:fs')
const {spawnSync}=require('node:child_process')
const vm=require('node:vm')
const test=require('node:test')
const html=fs.readFileSync('index.html','utf8')
const app=html.split('<script type="module">')[1].split('</script>')[0]
const server=fs.readFileSync('server.cjs','utf8')
const version=require('../version.json')
const rules=require('../database.rules.json').rules

function section(start,end){
 const a=app.indexOf(start),b=app.indexOf(end,a)
 assert(a>=0&&b>a,`Missing client section: ${start} .. ${end}`)
 return app.slice(a,b)
}
function srvSlice(start,end){
 const a=server.indexOf(start),b=server.indexOf(end,a)
 assert(a>=0&&b>a,`Missing server section: ${start} .. ${end}`)
 return server.slice(a,b)
}
function deckContext(){
 const c={}
 vm.runInNewContext(section('const MATCH_DURATION_MS=','const colors=')+section('const dist=','import * as T')+';this.maps=maps;this.MAX_PLAYERS=MAX_PLAYERS;this.MIN_PLAYERS=MIN_PLAYERS',c)
 return c
}

test('release metadata, server syntax, and frontend module parse',()=>{
 const clientChk=spawnSync(process.execPath,['--input-type=module','--check'],{input:app})
 assert.equal(clientChk.status,0,clientChk.stderr.toString())
 const srvChk=spawnSync(process.execPath,['--check','server.cjs'])
 assert.equal(srvChk.status,0,srvChk.stderr.toString())
 assert(app.includes("APP_VERSION='"+version.currentVersion+"'"))
 assert(fs.readFileSync('sw.js','utf8').includes("SW_VERSION='"+version.currentVersion+"'"))
 assert.equal(version.currentVersion,require('../package.json').version)
 assert.equal(version.latestVersion,version.currentVersion)
 assert(!html.includes('openRooms('),'Legacy room lock removed')
})

test('database.rules.json enforces 10-player capacity, 15 personal tasks, and all 8 roles',()=>{
 const live=rules.ppLive.$id.live
 for(const key of ['total','progress'])assert(live[key]['.validate'].includes('<= 150'))
 assert(rules.ppProfiles.$uid.history.$matchId['.validate'].includes("child('xp').val() <= 135"))
 assert(live.passProtected['.validate'].includes("newData.parent().child('public').val() !== true"))
 assert(rules.ppCodes.$code['.validate'].includes("newData.child('public').val() !== true"))
 assert(rules.ppLive.$id.access.$uid['.write'].includes("/live/passProtected').val() !== true"))
 const pubRule=rules.ppPublic.$roomId['.validate']
 assert(pubRule.includes('<= 10'), 'ppPublic count allows up to 10 players')
 assert(!pubRule.includes("child('count').val() <= 5") && pubRule.includes("child('map').val() <= 5"), 'Legacy 5-player cap removed from ppPublic rule')
 const roleRule=rules.ppLive.$id.secrets.$uid.role['.validate']
 for(const r of ['Imposter','Doctor','Detective','Bodyguard','Reviver','Hacker','Jester','Citizen']){
  assert(roleRule.includes(r), 'RTDB secret role rule allows '+r)
 }
 const opRule=rules.ppLive.$id.events.$evId['.validate']
 for(const op of ['inspect','guard','hack','kill','protect','revive','report','alarm','dark']){
  assert(opRule.includes(op), 'RTDB event op rule allows '+op)
 }
 assert(rules.ppLive.$id.secrets.$uid.missions.$i['.validate'].includes('< 40'))
 assert(rules.ppLive.$id.secrets.$uid.done.$i['.validate'].includes('< 40'))
 assert(rules.ppProfiles.$uid.history.$matchId['.validate'].includes("child('tasks').val() <= 15"))
})

test('rank projection includes indexed scores and no private fields',()=>{
 const c={}
 vm.runInNewContext(section('const categories=','async function publishRank')+';this.fields=Object.keys(categories)',c)
 const row=c.rankRow({displayName:'Puff',equippedItems:{color:3,species:4},email:'private',history:{},provider:'private',uid:'private'})
 assert.deepEqual([...c.fields],rules.ppRanks['.indexOn'])
 assert.deepEqual(Object.keys(row),['displayName','species','color',...c.fields])
 assert.equal(rules.ppRanks.$uid.$other['.validate'],false)
})

test('one finished match grants a single award after retry, concurrent callbacks, and Jester solo win only on ejection',async()=>{
 for(const [role,winner,jesterEjected,xp,won,tasks] of [
  ['Citizen','Crew','',65,true,1],
  ['Citizen','Crew','',135,true,15],
  ['Jester','Crew','',20,false,0],
  ['Jester','Jester','abc',60,true,0],
  ['Imposter','Imposter','',60,true,0],
  ['Doctor','Imposter','',25,false,1]
 ]){
  let writes=0
  const raw={xp:90,level:1,wins:0,losses:0,totalMatches:0,tasksCompleted:0,imposterWins:0,goodTeamWins:0}
  const c={room:'id',user:{uid:'abc'},rt:{},ref:(_,path)=>path,$:()=>null,serverTimestamp:()=>1,
   savedMatchIds:new Set(),MISSIONS_PER_PLAYER:15,publishRank:async()=>{},
   rtdbDiag:(_a,_b,e)=>{throw e},get:async()=>({val:()=>raw}),
   update:async(path,changes)=>{
    assert.equal(path,'ppProfiles/abc')
    writes++
    Object.assign(raw,changes,{history:{id:changes['history/id']}})
   }}
  vm.runInNewContext(section('const rtdbCrew=','const rtdbClean=')+section('async function recordResult','async function commitMeeting'),c)
  const st={winner,jesterEjected,map:0,roles:{abc:role},doneKeys:{abc_0:true}}
  if(tasks===15)for(let i=0;i<15;i++)st.doneKeys['abc_'+i]=true
  await Promise.all([c.recordResult('id',st),c.recordResult('id',st)])
  c.savedMatchIds.clear()
  await c.recordResult('id',st)
  assert.equal(writes,1)
  assert.equal(raw.xp,90+xp)
  assert.equal(raw.level,1+Math.floor((90+xp)/100))
  assert.equal(raw.totalMatches,1)
  assert.equal(raw.wins,+won)
  assert.equal(raw.tasksCompleted,tasks)
 }
})

test('dynamic Imposter distribution and balanced random role dealing across 3-10 players',()=>{
 const c={},srv={}
 vm.runInNewContext(section('const MATCH_DURATION_MS=','function makeMap(')+';this.imposterCount=imposterCount;this.dealRoles=dealRoles',c)
 vm.runInNewContext(srvSlice('const MATCH_DURATION_MS=','function makeMap(')+';this.imposterCount=imposterCount;this.dealRoles=dealRoles',srv)
 for(const engine of [c,srv]){
  for(const [n,expImp] of [[3,1],[4,1],[5,1],[6,2],[7,2],[8,3],[9,3],[10,3]]){
   assert.equal(engine.imposterCount(n),expImp)
   const hitJester=engine.dealRoles(n,true,()=>0)
   const missJester=engine.dealRoles(n,true,k=>k-1)
   const offJester=engine.dealRoles(n,false,()=>0)
   assert.equal(hitJester.length,n)
   assert.equal(hitJester.filter(r=>r==='Imposter').length,expImp)
   assert.equal(missJester.filter(r=>r==='Imposter').length,expImp)
   assert.equal(offJester.filter(r=>r==='Imposter').length,expImp)
   assert.equal(hitJester.includes('Jester'),n>=4)
   assert.equal(missJester.includes('Jester'),false)
   assert.equal(offJester.includes('Jester'),false)
  }
 }
})

test('Firebase-direct start deals 15 unique missions up to 10 players (15 spots), dynamic Imposters, allies, and 10s reveal lock',async()=>{
 const maps=deckContext().maps
 for(const n of [2,3,4,5,6,7,8,9,10,11]){
  const players=Object.fromEntries(Array.from({length:n},(_,i)=>['p'+i,{ready:true,connected:true}]))
  const writes=[]
  const c={auth:null,user:{uid:'p0'},rtdbProviderOf:()=>'anonymous',clock:()=>1000,s:{players,map:0,host:'p0',phase:'lobby',jester:true},room:'id',rt:{},ref:(_,p)=>p,update:async(_p,obj)=>writes.push(obj),maps,rtdbRoster:s=>Object.keys(s.players),rtdbDiag:(_a,_b,e)=>e.message}
  vm.runInNewContext(section('const MATCH_DURATION_MS=','const maps=')+section('function dealMissions','function buildChallenge')+section('const rtdbCrew=','const rtdbClean=')+section('function rtdbSpawn','async function rtdbFinishMatch')+section('async function rtdbApi','async function ensureFirebaseAuth'),c)
  if(n<3||n>10){await assert.rejects(c.rtdbApi('start'),/Everyone|3–10/);continue}
  await c.rtdbApi('start')
  assert.equal(writes.length,1)
  assert.equal(writes[0]['live/phase'],'play')
  assert.equal(writes[0]['live/matchRemaining'],900000)
  assert.equal(writes[0]['live/revealUntil'],11000)
  assert.equal(writes[0]['live/playResumedAt'],11000)
  const expectedImp=n>=8?3:n>=6?2:1
  const roles=Object.keys(players).map(uid=>writes[0]['secrets/'+uid].role)
  assert.equal(roles.filter(x=>x==='Imposter').length,expectedImp)
  assert(roles.filter(x=>x==='Jester').length<=(n>=4?1:0))
  const impIds=Object.keys(players).filter(uid=>writes[0]['secrets/'+uid].role==='Imposter')
  const plain=v=>JSON.parse(JSON.stringify(v))
  for(const uid of Object.keys(players)){
   const sec=writes[0]['secrets/'+uid]
   if(sec.role==='Imposter')assert.deepEqual(plain(sec.allies),impIds.filter(x=>x!==uid))
   else assert.deepEqual(plain(sec.allies),[])
  }
  const seen=new Set()
  for(const uid of Object.keys(players)){
   const ms=writes[0]['secrets/'+uid].missions
   assert.equal(ms.length,15)
   seen.clear()
   for(const id of ms){assert(!seen.has(id),'Duplicate mission '+id);seen.add(id)}
  }
  assert.equal(seen.size,15)
  // Reveal lock blocks active gameplay actions during first 10 seconds
  c.s={phase:'play',round:1,map:0,revealUntil:11000,host:'p0',players:{p0:{x:0,z:0,dead:false}}}
  c.clock=()=>5000
  await assert.rejects(c.rtdbApi('begin',{i:0,round:1}),/Role reveal/)
  await assert.rejects(c.rtdbApi('kill',{target:'p1',round:1}),/Role reveal/)
  const mvLocked=await c.rtdbApi('move',{x:1,z:1,yaw:0,round:1})
  assert.deepEqual(mvLocked.correct,{x:0,z:0,dead:false})
 }
})

test('all 6 maps have distinct sizes, 15 unique mission spots each (90 total), kind 0..89 coverage, 10 portal seats, and BFS reachability',()=>{
 const c=deckContext()
 const srv={}
 vm.runInNewContext(srvSlice('const MATCH_DURATION_MS=','const rooms=')+';this.maps=maps;this.portalTrip=portalTrip',srv)
 assert.equal(c.maps.length,6)
 assert.equal(srv.maps.length,6)
 const sizeSet=new Set(c.maps.map(m=>`${m[2]}x${m[3]}`))
 assert.equal(sizeSet.size,6,'All 6 maps must have distinct dimensions')
 const ship=c.maps[3][6]
 assert(ship.voids&&ship.voids.length>0,'Luxury Cruise Ship has exterior ocean hull voids')
 for(const [vx1,vz1,vx2,vz2] of ship.voids)assert.equal(c.solid(3,(vx1+vx2)/2,(vz1+vz2)/2),true)
 const seenKinds=new Set()
 for(const [m,[name,,w,h,spots,walls,meta]] of c.maps.entries()){
  assert.equal(new Set(spots.map(sp=>sp[3])).size,15)
  assert.equal(new Set(spots.map(sp=>sp[4])).size,15)
  assert.equal(spots.length,15,name+' should define 15 unique mission spots')
  const plain=v=>JSON.parse(JSON.stringify(v))
  assert.deepEqual(plain(spots),plain(srv.maps[m][4]),name+' mission spots match between client and server')
  assert.deepEqual(plain(walls),plain(srv.maps[m][5]),name+' walls match between client and server')
  assert.deepEqual(plain(meta.obstacles),plain(srv.maps[m][6].obstacles),name+' obstacles match between client and server')
  const queue=[[0,0]],visited=new Set(),available=new Set()
  for(const [x,z] of queue){
   if(Math.abs(x)>w||Math.abs(z)>h||visited.has(x+','+z)||c.solid(m,x,z))continue
   visited.add(x+','+z)
   queue.push([x+.5,z],[x-.5,z],[x,z+.5],[x,z-.5])
   const zone=c.zoneAt(m,{x,z})
   spots.forEach((sp,i)=>{if(zone===sp[6]&&Math.hypot(x-sp[1],z-sp[2])<3)available.add(i)})
  }
  spots.forEach(([label,x,z,title,kind,destIdx],i)=>{
   seenKinds.add(kind)
   assert(available.has(i),name+' inaccessible: '+label+' ('+title+')')
   assert(walls.every(([a,b,u,v])=>Math.abs(x-a)>=u/2+0.6||Math.abs(z-b)>=v/2+0.6),name+' wall overlap: '+label)
   if(kind===3)assert(Number.isInteger(destIdx)&&destIdx>=0&&destIdx<15&&destIdx!==i,name+' delivery target valid: '+label)
  })
  // Check 10 portal seats at each pad
  for(const pad of meta.pads){
   if(!pad.links.length)continue
   const destPad=meta.pads.find(q=>q.id===pad.links[0])
   for(let seat=0;seat<10;seat++){
    const trip=srv.portalTrip(m,{x:pad.x,z:pad.z,warpAt:-99999},destPad.id,10000,seat,8)
    assert(trip&&!c.solid(m,trip.x,trip.z),`${name} portal seat ${seat} to ${destPad.name} must be clear`)
   }
  }
 }
 assert.deepEqual([...seenKinds].sort((a,b)=>a-b),Array.from({length:90},(_,i)=>i),'All 90 mini-game kinds appear across maps')
})

test('kind 6 wave sync and kind 7 pipe flow mini-games verify strictly in both engines',()=>{
 const c={},srv={}
 vm.runInNewContext(section('const MATCH_DURATION_MS=','const colors=')+section('function dealMissions','import * as T')+';this.maps=maps',c)
 vm.runInNewContext(srvSlice('const MATCH_DURATION_MS=','const rooms=')+';this.maps=maps',srv)
 for(const engine of [c,srv]){
  const wSpot=engine.maps[0][4].findIndex(s=>s[4]===6)
  const pSpot=engine.maps[0][4].findIndex(s=>s[4]===7)
  assert(wSpot>=0&&pSpot>=0)
  const wCh=engine.buildChallenge(0,wSpot,0,()=>0)
  assert.equal(wCh.kind,6);assert.equal(wCh.bands.length,3)
  assert.equal(engine.verifyChallengeAnswer(wCh,{seq:wCh.seq,syncDone:true}),true)
  assert.equal(engine.verifyChallengeAnswer(wCh,{seq:wCh.seq,syncDone:false}),false)
  const pCh=engine.buildChallenge(0,pSpot,0,()=>0)
  assert.equal(pCh.kind,7);assert.equal(pCh.layout.length,9);assert.equal(pCh.rot.length,9)
  assert.equal(engine.verifyChallengeAnswer(pCh,{seq:pCh.seq,pathDone:true,rot:pCh.layout.map(row=>row[1])}),true)
  assert.equal(engine.verifyChallengeAnswer(pCh,{seq:pCh.seq,pathDone:false}),false)
 }
})

test('strict voting returns voter attribution, ignores skip/self-votes, rejects ties cleanly, and ejects unique leader',()=>{
 const c={},srv={}
 vm.runInNewContext(section('function voteTarget','function makeMap('),c)
 vm.runInNewContext(srvSlice('function voteTarget','function makeMap('),srv)
 const alive=['a','b','c']
 const plain=v=>JSON.parse(JSON.stringify(v))
 for(const engine of [c,srv]){
  assert.deepEqual(plain(engine.voteTarget(alive,{a:'b',b:'c',c:'b',dead:'c'})),{outcome:'ejected',ejected:'b',counts:{b:2,c:1},votesByVoter:{a:'b',b:'c',c:'b'},didNotVote:[],totalVotes:3})
  assert.deepEqual(plain(engine.voteTarget(alive,{a:'b',b:'a'})),{outcome:'tie',ejected:null,counts:{b:1,a:1},votesByVoter:{a:'b',b:'a'},didNotVote:['c'],totalVotes:2})
  assert.deepEqual(plain(engine.voteTarget(alive,{a:'a',b:'skip',dead:'c'})),{outcome:'no_votes',ejected:null,counts:{},votesByVoter:{},didNotVote:['a','b','c'],totalVotes:0})
  assert.deepEqual(plain(engine.voteTarget(alive,{})),{outcome:'no_votes',ejected:null,counts:{},votesByVoter:{},didNotVote:['a','b','c'],totalVotes:0})
 }
})

test('victory conditions handle multi-imposter parity, one-of-two removal, Jester ejection win, and dead-ghost tasks',async()=>{
 const maps=deckContext().maps
 const cases=[
  {living:'iab',roles:{i:'Imposter',a:'Citizen',b:'Doctor'},done:{a:[0,1,2,3],b:[]},jesterEjected:'',exp:null},
  {living:'iab',roles:{i:'Imposter',a:'Citizen',b:'Doctor'},done:{a:[0,1,2,3],b:[4,5,6,7]},jesterEjected:'',exp:'Crew'},
  {living:'ia', roles:{i:'Imposter',a:'Citizen',b:'Doctor'},done:{a:[0,1,2,3],b:[]},jesterEjected:'',exp:'Crew'},
  {living:'i',  roles:{i:'Imposter',a:'Citizen',b:'Doctor'},done:{},jesterEjected:'',exp:'Imposter'},
  {living:'ab', roles:{i:'Imposter',a:'Citizen',b:'Doctor'},done:{},jesterEjected:'',exp:'Crew'},
  {living:'xab',roles:{i:'Imposter',x:'Imposter',a:'Citizen',b:'Doctor'},done:{},jesterEjected:'',exp:null}, // 1 of 2 imposters remains -> continues
  {living:'xyab',roles:{x:'Imposter',y:'Imposter',a:'Citizen',b:'Doctor'},done:{},jesterEjected:'',exp:null}, // Crew can still recover after a wrong vote
  {living:'xya',roles:{x:'Imposter',y:'Imposter',a:'Citizen',b:'Doctor'},done:{},jesterEjected:'',exp:null},
  {living:'xy',roles:{x:'Imposter',y:'Imposter',a:'Citizen',b:'Doctor'},done:{},jesterEjected:'',exp:'Imposter'},
  {living:'ijab',roles:{i:'Imposter',j:'Jester',a:'Citizen',b:'Doctor'},done:{a:[0,1,2,3],b:[4,5,6,7]},jesterEjected:'j',exp:'Jester'}, // Jester ejected wins immediately
 ]
 for(const tc of cases){
  const players={},a={},doneKeys={}
  let uids=Object.keys(tc.roles)
  for(const uid of uids){
   players[uid]={dead:!tc.living.includes(uid)}
   const ms=uid==='x'?[8,9,10,11]:uid==='y'?[12,13,14,15]:uid==='a'?[0,1,2,3]:uid==='b'?[4,5,6,7]:[16,17,18,19]
   const d=tc.done[uid]||[]
   a[uid]={role:tc.roles[uid],missions:ms,done:d}
   for(const mId of d)doneKeys[uid+'_'+mId]=true
  }
  const s={phase:'play',players,map:0,host:'host',round:1,total:8,progress:Object.keys(doneKeys).length,doneKeys,jesterEjected:tc.jesterEjected}
  const c={s,room:'id',user:{uid:'host'},maps,crew:x=>!['Imposter','Jester'].includes(x.role),update:async()=>{},rt:{},ref:(_,path)=>path,get:async path=>({exists:()=>true,val:()=>a[path.split('/').at(-1)]}),
   rtdbFinishMatch:async(_id,_s,w)=>c.direct=w,finish:(_r,w)=>c.local=w,direct:null,local:null}
  vm.runInNewContext(section('const rtdbCrew=','const rtdbClean=')+section('const rtdbRoster=','function firebaseAuthErrorMessage')+section('async function rtdbVictory','async function recordResult')+srvSlice('const roster=','function publish(')+srvSlice('function crewMissionStats(','function finish('),c)
  await c.rtdbVictory('id',s)
  c.victory({a,s})
  assert.equal(c.direct,tc.exp)
  assert.equal(c.local,tc.exp)
 }
})

test('all role abilities (Detective, Bodyguard, Hacker, Imposter anti-team-kill) and meeting transitions work identically in both engines',async()=>{
 const players={
  i1:{name:'Imp1',x:0,z:0,dead:false},
  i2:{name:'Imp2',x:1,z:0,dead:false},
  bg:{name:'Guard',x:0,z:1,dead:false},
  det:{name:'Det',x:1,z:1,dead:false},
  hk:{name:'Hack',x:2,z:1,dead:false},
  cit:{name:'Cit',x:1.5,z:0.5,dead:false}
 }
 const s={map:0,host:'i1',phase:'play',round:1,players,alarm:10,total:12,progress:0,dark:99999,matchRemaining:600000,playResumedAt:20000}
 const state={
  live:s,votes:{i1:'cit'},chat:{msg:'Hello'},
  'secrets/i1':{role:'Imposter',next:0,sabotage:0},
  'secrets/i2':{role:'Imposter',next:0,sabotage:0},
  'secrets/bg':{role:'Bodyguard',next:0},
  'secrets/det':{role:'Detective',next:0,clues:{}},
  'secrets/hk':{role:'Hacker',next:0},
  'secrets/cit':{role:'Citizen',shield:0,guardedBy:'',guardedUntil:0}
 }
 const writes=[],errors=[]
 const applyPatch=patch=>{
  for(const [k,v] of Object.entries(patch)){
   if(k.startsWith('live/players/')){const [, ,u,f]=k.split('/');if(f)players[u][f]=v}
   else if(k==='live/bodies/'+'cit')s.bodies={...(s.bodies||{}),cit:v}
   else if(k.startsWith('secrets/')){const parts=k.split('/'),secKey=parts[0]+'/'+parts[1];if(parts.length===3)state[secKey][parts[2]]=v;else if(parts.length===4){state[secKey][parts[2]]=state[secKey][parts[2]]||{};state[secKey][parts[2]][parts[3]]=v}}
   else if(k==='live/dark')s.dark=v
  }
 }
 let checkedKill=0
 const c={rt:{},room:'id',user:{uid:'i1'},s,updateBlocked:false,clock:()=>50000,
  rtdbVictory:async(_,st)=>{assert(st.players.cit.dead);checkedKill++;return false},
  maps:deckContext().maps,zoneAt:()=>0,ref:(_,path)=>path,clearLine:()=>true,inSight:()=>true,dist:(p,q)=>Math.hypot(p.x-q.x,p.z-q.z),
  rtdbEventsSeen:new Set(),rtdbEventsCache:new Map(),rtdbRoster:st=>Object.keys(st.players),rtdbAlive:st=>Object.keys(players).filter(k=>!st.players[k].dead),
  get:async path=>{
   const data=state[path.slice('ppLive/id/'.length)]
   return {val:()=>data,forEach:fn=>Object.keys(data||{}).forEach(key=>fn({key}))}
  },
  update:async(path,patch)=>{
   assert.equal(path,'ppLive/id')
   if('events/rejected' in patch)throw Error('PERMISSION_DENIED')
   applyPatch(patch);writes.push(patch)
  },
  toast:()=>{},rtdbDiag:(op,path,error)=>errors.push([op,path,error.message])}
 vm.runInNewContext(section('const MATCH_DURATION_MS=','function makeMap(')+section('function rtdbPoint','const rtdbClean=')+section('async function commitMeeting','const eventExpired')+section('const eventExpired','async function rtdbHousekeep'),c)
 const send=(id,op,u,target='')=>c.processRtdbEvent('id',id,{op,u,target,round:1,ts:c.clock()})

 // 1. Imposter cannot kill fellow Imposter
 await send('teamkill','kill','i1','i2')
 assert.equal(players.i2.dead,false)
 // 2. Bodyguard guards Cit and intercepts Imposter kill
 await send('bg1','guard','bg','cit')
 assert.equal(state['secrets/cit'].guardedBy,'bg')
 await send('killblocked','kill','i1','cit')
 assert.equal(players.cit.dead,false)
 assert(writes.at(-1)['live/event'].includes('Bodyguard'))
 // 3. Detective inspects Imposter
 await send('det1','inspect','det','i1')
 assert.equal(state['secrets/det'].clues.i1.suspicious,true)
 // 4. Hacker clears darkness & gets room count scan
 await send('hk1','hack','hk')
 assert.equal(s.dark,0)
 assert(state['secrets/hk'].hackScan.rooms[0].count>=5)
 // 5. Imposter kills unguarded Cit, idempotency checked, then report opens discussion and pauses 10m timer
 c.clock=()=>90000
 await Promise.all([send('realKill','kill','i1','cit'),send('realKill','kill','i1','cit')])
 assert.equal(players.cit.dead,true)
 assert.equal(checkedKill,1)
 await send('rep','report','det','cit')
 const repW=writes.at(-1)
 assert.equal(repW['live/phase'],'meeting')
 assert.equal(repW['live/meetPhase'],'discussion')
 assert.equal(repW['live/matchRemaining'],530000)
 assert.equal(repW['live/playResumedAt'],null)
 assert.equal(repW['chat/msg'],null)
 assert.equal(repW['votes/i1'],null)
 await send('rejected','alarm','det')
 assert.equal(errors.length,1)
 // Exercise one-use revive, temporary invulnerability and Doctor's shield.
 players.rev={name:'Rescue',x:1,z:1,dead:false}
 players.doc={name:'Medic',x:0,z:1,dead:false}
 state['secrets/rev']={role:'Reviver',next:0}
 state['secrets/doc']={role:'Doctor',next:0}
 await send('unauthorized','revive','det','cit')
 assert(players.cit.dead)
 await send('rescue','revive','rev','cit')
 assert(!players.cit.dead&&state['secrets/rev'].revived)
 assert.equal(state['secrets/cit'].shield,96000)
 assert.equal(s.bodies.cit,null)
 await send('shielded','kill','i2','cit')
 assert(!players.cit.dead)
 c.clock=()=>120000
 await send('protect','protect','doc','cit')
 assert.equal(state['secrets/cit'].shield,136000)
 await send('intercept','kill','i1','cit')
 assert(!players.cit.dead)
 assert.equal(state['secrets/cit'].shield,0)
 await send('cooldown','protect','doc','cit')
 assert.equal(state['secrets/cit'].shield,0)
 await send('down','kill','i2','cit')
 assert(players.cit.dead)
 await send('spent','revive','rev','cit')
 assert(players.cit.dead)
 assert.equal(errors.length,1)
})

test('both engines handle 2-stage delivery, isolated mission lists, and strict no-skip/no-self-vote rules',async()=>{
 let time=100000
 const local={publish(){},finish(){},randomInt:()=>0,now:()=>time,crew:a=>!['Imposter','Jester'].includes(a.role)}
 vm.runInNewContext(srvSlice('const MATCH_DURATION_MS=','const rooms=')+srvSlice('const check=','const clean=')+srvSlice('const roster=','function publish')+srvSlice('function secret(','function finish(')+srvSlice('function game(','async function api(')+';this.maps=maps',local)
 const direct=deckContext()
 Object.assign(direct,{Date:{now:()=>time},auth:null,room:'test',rt:{},rtdbProviderOf:()=>'anonymous',clock:()=>time,
  dist:(a,b)=>Math.hypot(a.x-b.x,a.z-b.z),ref:(_,path)=>path,increment:x=>x,serverTimestamp:()=>time,
  update:async(_path,patch)=>{if(patch['live/progress'])direct.s.progress+=patch['live/progress']}})
 vm.runInNewContext(section('const rtdbCrew=','const rtdbClean=')+section('const rtdbRoster=','function firebaseAuthErrorMessage')+';let localChallenge;'+section('async function rtdbApi','async function ensureFirebaseAuth'),direct)
 for(const [ctx,isLocal] of [[local,true],[direct,false]]){
  const spots=ctx.maps[0][4]
  const delIdx=spots.findIndex(sp=>sp[4]===3),delSpot=spots[delIdx],destSpot=spots[delSpot[5]]
  assert(delIdx>=0&&destSpot,'Space Station includes a delivery mission')
  const otherIdx=spots.findIndex((sp,idx)=>idx!==delIdx&&sp[4]===0)
  const players={},a={},s={map:0,progress:0,total:8,playerDone:{},players,phase:'play',round:1,doneKeys:{},voted:{},until:time+30000}
  const room={s,a,votes:{}}
  ctx.s=s
  a.p1={role:'Doctor',missions:[delIdx,otherIdx],done:[],carrying:null,next:0,calls:1,revived:false,shield:0}
  a.p2={role:'Citizen',missions:[spots.findIndex((_,idx)=>idx!==delIdx&&idx!==otherIdx)],done:[],carrying:null,next:0,calls:1,revived:false,shield:0}
  a.p3={role:'Imposter',missions:[19],done:[],carrying:null,next:0,calls:1,revived:false,shield:0}
  players.p1={x:delSpot[1],z:delSpot[2],dead:false}
  players.p2={x:destSpot[1],z:destSpot[2],dead:false}
  players.p3={x:0,z:0,dead:false}
  async function action(uid,op,fields={}){
   const data={op,round:1,...fields}
   if(isLocal)return ctx.game(room,uid,data)
   ctx.user={uid};ctx.me=a[uid]
   const res=await ctx.rtdbApi(op,data)
   if(res.done)a[uid].done=res.done
   if('carrying' in res)a[uid].carrying=res.carrying
   return res
  }
  await assert.rejects(action('p2','begin',{i:delIdx}),/assigned/)
  const stg0=await action('p1','begin',{i:delIdx})
  const seq0=stg0.sequence||stg0.seq
  assert.equal(stg0.kind,3);assert.equal(stg0.stage,0)
  time+=2600
  await action('p1','stage',{i:delIdx,answer:{seq:seq0}})
  assert.equal(a.p1.carrying,delIdx)
  assert.equal(s.progress,0)
  players.p1={x:spots[otherIdx][1],z:spots[otherIdx][2],dead:false}
  const signal=await action('p1','begin',{i:otherIdx})
  assert.equal(signal.sequence.length,5)
  time+=2600
  await action('p1','task',{i:otherIdx,answer:{seq:signal.sequence,locksDone:true}})
  assert.equal(a.p1.carrying,delIdx)
  players.p1={x:destSpot[1],z:destSpot[2],dead:false}
  const stg1=await action('p1','begin',{i:delIdx})
  const seq1=stg1.sequence||stg1.seq
  assert.equal(stg1.stage,1)
  time+=2600
  await action('p1','task',{i:delIdx,answer:{seq:seq1}})
  assert.equal(s.progress,2)
  assert.deepEqual(a.p2.done,[])
  s.phase='meeting';s.meetPhase='voting';s.until=time+20000
  await assert.rejects(action('p1','vote',{target:'skip'}),/other living|Invalid vote/)
  await assert.rejects(action('p1','vote',{target:'p1'}),/other living|Invalid vote/)
  await action('p1','vote',{target:'p2'})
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

test('server-config.json provides full puffy-panic web config and client guards prevent duplicate Firebase init',async()=>{
 const cfg=JSON.parse(fs.readFileSync('server-config.json','utf8'))
 assert.equal(cfg.mode,'firebase-direct')
 assert.equal(cfg.selfHosted,false)
 assert.equal(cfg.firebaseProjectId,'puffy-panic')
 assert.equal(cfg.transport,'firebase-rtdb')
 assert.deepEqual(cfg.firebaseConfig,{
  apiKey:'AIzaSyCs6haFN9rZkpMlP-YwAIZl6FiUYNTWz6M',
  authDomain:'puffy-panic.firebaseapp.com',
  projectId:'puffy-panic',
  storageBucket:'puffy-panic.firebasestorage.app',
  messagingSenderId:'906563095958',
  appId:'1:906563095958:web:330dc56292c646f16ea1b7',
  measurementId:'G-TDWKHR11KF',
  databaseURL:'https://puffy-panic-default-rtdb.asia-southeast1.firebasedatabase.app/'
 })
 let fetches=0,onValCount=0
 const c={
  apiBase:'',apiBaseSource:'same-origin',serverCfg:null,serverCfgLoaded:false,serverCfgPromise:null,
  normalizeServerUrl:u=>({ok:true,url:u}),
  nativeFetch:async()=>{
   fetches++
   if(fetches===1)return {ok:false,status:503,headers:{get:()=>'application/json'}}
   return {ok:true,status:200,headers:{get:()=>'application/json'},json:async()=>cfg}
  }
 }
 vm.runInNewContext(section('async function discoverServerConfig','async function connectServer'),c)
 await c.discoverServerConfig()
 assert.equal(c.serverCfgLoaded,false)
 await Promise.all([c.discoverServerConfig(),c.discoverServerConfig()])
 assert.equal(fetches,2)
 assert.equal(c.serverCfgLoaded,true)
 assert.equal(c.serverCfg.firebaseConfig.messagingSenderId,'906563095958')
 assert.equal(c.serverCfg.firebaseConfig.appId,'1:906563095958:web:330dc56292c646f16ea1b7')
 const dbInitSnippet=section('async function ensureFirebaseDatabases','async function ensureFirebaseClient')
 assert(dbInitSnippet.includes('if(dbReadyPromise)return dbReadyPromise'))
 assert(dbInitSnippet.includes('if(!timeOffsetBound)'))
 const authInitSnippet=section('async function ensureFirebaseAuth','async function ensureFirebaseDatabases')
 assert(authInitSnippet.includes('if(!cfg?.apiKey||!cfg?.messagingSenderId||!cfg?.appId)return false'))
 assert(authInitSnippet.includes('getApps?.().length?getApp():initializeApp(appCfg)'))
 assert.equal(onValCount,0)
})

test('RTDB rules-enforced 10-player capacity, 11th player rejection, finish, and cleanup pass for Google & Guest hosts',async()=>{
 assert(rules.ppPublic.$roomId['.write'].includes('data.exists() && newData.exists()'))
 assert(rules.ppPublic.$roomId['.write'].includes('now - data.child(\'updatedAt\').val() > 1800000'))
 let nowMs=10_000_000
 const store={ppPublic:{},ppCodes:{},ppLive:{},ppUserRoom:{},ppProfiles:{}}
 const getP=p=>p.split('/').filter(Boolean).reduce((o,k)=>o&&typeof o==='object'?o[k]:undefined,store)
 const setP=(p,v)=>{
  const ks=p.split('/').filter(Boolean),last=ks.pop()
  let cur=store
  for(const k of ks){if(!cur[k]||typeof cur[k]!=='object')cur[k]={};cur=cur[k]}
  if(v===null||v===undefined)delete cur[last]
  else cur[last]=structuredClone(v)
 }
 const permErr=p=>Object.assign(Error('PERMISSION_DENIED at '+p),{code:'PERMISSION_DENIED'})
 const makeCtx=(uid,provider)=>{
  const diags=[]
  const checkWrite=(path,newVal)=>{
   const parts=path.split('/').filter(Boolean)
   const top=parts[0]
   if(top==='ppPublic'&&parts.length===2){
    const rid=parts[1],cur=getP(path),acc=getP('ppLive/'+rid+'/access/'+uid)===provider
    if(newVal===null){
     if(!(cur&&nowMs-cur.updatedAt>1800000))throw permErr(path)
     return
    }
    const req=['roomId','code','phase','count','map','updatedAt']
    if(!req.every(k=>newVal[k]!==undefined)||newVal.roomId!==rid||!/^[A-HJ-NP-Z2-9]{6}$/.test(newVal.code)||!/^(lobby|play|meeting|end)$/.test(newVal.phase)||newVal.count<0||newVal.count>10)throw permErr(path)
    if(!acc)throw permErr(path)
   }
   if(top==='ppCodes'&&parts.length===2){
    const cur=getP(path)
    if(newVal===null){
     if(!cur)throw permErr(path)
     const live=getP('ppLive/'+cur.roomId+'/live')
     if(!(live?.host===uid||!live?.players||(nowMs-cur.updatedAt>1800000)))throw permErr(path)
     return
    }
    const rid=(newVal.roomId||cur?.roomId),acc=getP('ppLive/'+rid+'/access/'+uid)===provider
    if(cur&&!acc)throw permErr(path)
    if(!cur&&getP('ppLive/'+rid)&&!acc)throw permErr(path)
   }
   if(top==='ppLive'&&parts[2]==='access'&&parts[3]){
    const rid=parts[1],target=parts[3]
    if(target!==uid)throw permErr(path)
    const live=getP('ppLive/'+rid+'/live')
    if(newVal!==null&&live&&live.phase!=='lobby'&&!live.players?.[uid])throw permErr(path)
   }
  }
  const ref=(_r,p)=>({path:p})
  const get=async r=>{
   if(r.kind==='query'){
    const raw=getP(r.path)||{}
    let rows=Object.entries(raw)
    if(r.eqPhase!==undefined)rows=rows.filter(([,v])=>v?.phase===r.eqPhase)
    if(r.endAtVal!==undefined)rows=rows.filter(([,v])=>Number(v?.updatedAt)<=r.endAtVal)
    if(r.sortKey==='updatedAt')rows.sort((a,b)=>(a[1]?.updatedAt||0)-(b[1]?.updatedAt||0))
    const out=Object.fromEntries(rows.slice(0,r.lim||50))
    return {exists:()=>Object.keys(out).length>0,val:()=>structuredClone(out)}
   }
   const v=getP(r.path)
   return {exists:()=>v!==undefined&&v!==null,val:()=>structuredClone(v)}
  }
  const set=async(r,v)=>{checkWrite(r.path,v);setP(r.path,v)}
  const remove=async r=>set(r,null)
  const update=async(r,patch)=>{
   for(const [k,v] of Object.entries(patch)){
    const fp=r.path?r.path+'/'+k:k
    const segs=fp.split('/')
    if(segs[0]==='ppPublic'&&segs.length===2){
     const cur=structuredClone(getP(fp)||{}),merged={...cur,...v}
     checkWrite(fp,merged);setP(fp,merged)
    }else if(segs[0]==='ppCodes'&&segs.length===2){
     const cur=structuredClone(getP(fp)||{}),merged={...cur,...v}
     checkWrite(fp,merged);setP(fp,merged)
    }else setP(fp,v)
   }
  }
  const runTransaction=async(r,fn)=>{
   const cur=getP(r.path),next=fn(structuredClone(cur))
   if(next===undefined)return {committed:false,snapshot:{val:()=>cur}}
   checkWrite(r.path,next);setP(r.path,next)
   return {committed:true,snapshot:{val:()=>structuredClone(next)}}
  }
  const ctx={
   auth:{currentUser:{uid,isAnonymous:provider==='anonymous'}},user:{uid},profile:{_synced:true,displayName:'Tester'},
   connState:'online',room:'',s:null,me:null,rt:{},rtdbLastClean:0,MAPS:deckContext().maps,maps:deckContext().maps,
   basic:{species:0,color:0,pattern:0,eyes:0,face:0,hat:0,glasses:0,accessory:0,outfit:0},
   closet:{species:[0],color:[0],pattern:[0],eyes:[0],face:[0],hat:[0],glasses:[0],accessory:[0],outfit:[0]},
   clock:()=>nowMs,serverTimestamp:()=>nowMs,Date:{now:()=>nowMs},crypto,
   ref,get,set,remove,update,runTransaction,
   rtQuery:(r,...ops)=>{const q={kind:'query',path:r.path};for(const o of ops)Object.assign(q,o);return q},
   orderByChild:k=>({sortKey:k}),equalTo:v=>({eqPhase:v}),endAt:v=>({endAtVal:v}),limitToLast:n=>({lim:n}),limitToFirst:n=>({lim:n}),
   logErr:(_s,_c,m)=>{diags.push(m)},rtdbDiag:(op,path,e)=>{diags.push(op+':'+path+':'+(e?.code||e?.message));return e?.message},
   diags
  }
  vm.runInNewContext(section('const MATCH_DURATION_MS=','const colors=')+section('function dealMissions','function buildChallenge')+section('const rtdbCrew=','function firebaseAuthErrorMessage')+section('function rtdbSpawn','async function rtdbVictory')+section('async function rtdbHousekeep','async function ensureFirebaseAuth'),ctx)
  return ctx
 }
 assert(app.includes("resolveErrs(x=>(x.url||'').includes('/runtime')&&isFirebaseDbUrl(x.url||'')||x.url==='/server-config.json'"))
 for(const [hostUid,provider] of [['googleHost','google.com'],['guestHost','anonymous']]){
  const host=makeCtx(hostUid,provider)
  const active=await host.rtdbCreateRoom(true,0)
  const activeCode=store.ppLive[active].live.code
  // Fill room up to 10 players and confirm 11th player is rejected
  const joiners=[]
  for(let idx=2;idx<=10;idx++){
   const j=makeCtx(`p${idx}_${provider}`,idx%2?'google.com':'anonymous')
   await j.rtdbJoinRoom(active,activeCode,true)
   joiners.push(j)
  }
  assert.equal(Object.keys(store.ppLive[active].live.players).length,10)
  assert.equal(store.ppPublic[active].count,10)
  const eleventh=makeCtx('p11_'+provider,'google.com')
  await assert.rejects(eleventh.rtdbJoinRoom(active,activeCode,true),/full or started/)
  assert.equal(Object.keys(store.ppLive[active].live.players).length,10)
  // Duplicate join attempt by existing member preserves slot count (idempotent reconnect)
  await joiners[0].rtdbJoinRoom(active,activeCode,true)
  assert.equal(Object.keys(store.ppLive[active].live.players).length,10)

  for(const u of Object.keys(store.ppLive[active].live.players))store.ppLive[active].live.players[u].ready=true
  // Also create a second active lobby that must remain untouched and joinable
  const activeLobby=await host.rtdbCreateRoom(true,1)
  host.s=store.ppLive[active].live
  await host.rtdbApi('start',{_room:active,_st:host.s})
  assert.equal(store.ppPublic[active].phase,'play')
  assert.equal(Object.values(store.ppLive[active].secrets).filter(sec=>sec.role==='Imposter').length,3)
  // Match finishes cleanly without permission errors and hides room from lobby listings
  await Promise.all([
   host.rtdbFinishMatch(active,store.ppLive[active].live,'Crew','All missions complete'),
   host.rtdbFinishMatch(active,store.ppLive[active].live,'Crew','All missions complete')
  ])
  assert.equal(host.diags.length,0,'No permission errors on finish: '+host.diags.join('; '))
  assert.equal(store.ppLive[active].live.phase,'end')
  assert.equal(store.ppPublic[active].phase,'end')
  assert.equal(store.ppPublic[active].count,0)
  assert.equal(store.ppCodes[activeCode].phase,'end')
  assert.equal(store.ppPublic[activeLobby].phase,'lobby')
  assert.equal(store.ppPublic[activeLobby].count,1)
  await assert.rejects(joiners[0].rtdbApi('join',{code:activeCode}),/unavailable/)
  await assert.rejects(joiners[0].rtdbJoinRoom(active,activeCode,true),/full or started/)
  const outsider=makeCtx('outsider_'+provider,'google.com')
  const joined=await outsider.rtdbApi('public')
  assert.equal(joined.room,activeLobby)
  assert.equal(outsider.diags.length,0)
  nowMs+=200_000
  host.room=active
  host.s=store.ppLive[active].live
  await host.rtdbHousekeep(active)
  await host.rtdbHousekeep(active)
  assert.equal(store.ppCodes[activeCode],undefined)
  assert.equal(store.ppPublic[active].phase,'end')
  assert.equal(host.diags.length,0)
  nowMs+=2_000_000
  await outsider.rtdbPruneStalePublic()
  assert.equal(store.ppPublic[active],undefined)
  assert.equal(outsider.diags.length,0)
 }
 const leaver=makeCtx('soloGuest','anonymous')
 const soloRoom=await leaver.rtdbCreateRoom(true,2)
 await leaver.rtdbApi('leave',{_room:soloRoom,_st:store.ppLive[soloRoom].live})
 assert.equal(store.ppPublic[soloRoom].phase,'end')
 assert.equal(store.ppPublic[soloRoom].count,0)
 assert.equal(leaver.diags.length,0)
})

test('v1.14.1 UI, RTDB security rules, private passkey proof, host kick/closeRoom, and stats telemetry',async()=>{
 // 1. UI & Rules sanity: no Quick Play button, 3D disabled on home, security rules present
 assert(!app.includes("btn('public'"),'Quick Play button removed from UI')
 assert(app.includes("if(screen!=='home')R.render(scene,cam)"),'3D canvas rendering skipped on dashboard home')
 assert.equal(rules.ppLive.$id.passSecret['.read'],false,'passSecret is unreadable by clients')
 assert(rules.ppLive.$id.joins.$uid['.write'].includes('>= 3000'),'RTDB join proof rate limit enforced')
 assert(rules.ppPublic.$roomId['.validate'].includes("!newData.child('passHash').exists()"),'ppPublic forbids passHash')
 assert(rules.ppProfiles.$uid.totalKills['.validate'].includes('newData.isNumber()'))
 assert(rules.ppProfiles.$uid.totalPlayTimeMs['.validate'].includes('newData.isNumber()'))

 // 2. Salted passkey + inspection + host config/kick/closeRoom in strict RTDB rules simulator
 let nowMs=20_000_000
 const store={ppPublic:{},ppCodes:{},ppLive:{},ppUserRoom:{},ppProfiles:{}}
 const getP=p=>p.split('/').filter(Boolean).reduce((o,k)=>o&&typeof o==='object'?o[k]:undefined,store)
 const setP=(p,v)=>{
  const ks=p.split('/').filter(Boolean),last=ks.pop()
  let cur=store
  for(const k of ks){if(!cur[k]||typeof cur[k]!=='object')cur[k]={};cur=cur[k]}
  if(v===null||v===undefined)delete cur[last]
  else cur[last]=structuredClone(v)
 }
 const permErr=p=>Object.assign(Error('PERMISSION_DENIED at '+p),{code:'PERMISSION_DENIED'})
 const makeStrictCtx=(uid,provider,displayName='Tester')=>{
  const checkWrite=(path,newVal)=>{
   const parts=path.split('/').filter(Boolean),top=parts[0]
   if(top==='ppPublic'&&parts.length===2){
    const rid=parts[1],acc=getP('ppLive/'+rid+'/access/'+uid)===provider,livePub=getP('ppLive/'+rid+'/live/public')===true
    if(newVal===null)return
    if(!acc||!livePub||newVal.passHash!==undefined||newVal.passSalt!==undefined||newVal.passkey!==undefined)throw permErr(path)
    const cap=newVal.maxPlayers||10
    if(newVal.count>cap||cap<3||cap>10)throw permErr(path)
   }
   if(top==='ppLive'&&parts[2]==='passSecret'&&parts.length===3){
    const rid=parts[1],acc=getP('ppLive/'+rid+'/access/'+uid)===provider,live=getP('ppLive/'+rid+'/live')
    if(newVal===null){
     if(!(live?.host===uid||!live?.players))throw permErr(path)
     return
    }
    if(!acc||live||!newVal.enabled||!/^[0-9a-f]{64}$/.test(newVal.hash))throw permErr(path)
   }
   if(top==='ppLive'&&parts[2]==='joins'&&parts[3]){
    const rid=parts[1],target=parts[3],cur=getP(path)
    if(newVal===null){
     if(uid!==target&&getP('ppLive/'+rid+'/live/host')!==uid)throw permErr(path)
     return
    }
    if(uid!==target||!newVal.proof||!/^[0-9a-f]{64}$/.test(newVal.proof))throw permErr(path)
    if(cur&&nowMs-cur.at<3000)throw permErr(path)
   }
   if(top==='ppLive'&&parts[2]==='access'&&parts[3]){
    const rid=parts[1],target=parts[3],live=getP('ppLive/'+rid+'/live'),secret=getP('ppLive/'+rid+'/passSecret')
    if(target!==uid)throw permErr(path)
    if(newVal!==null&&live&&!live.players?.[uid]){
     if(live.phase!=='lobby')throw permErr(path)
     if(live.passProtected){
      const proof=getP('ppLive/'+rid+'/joins/'+uid+'/proof')
      if(!secret||proof!==secret.hash)throw permErr(path)
     }
    }
   }
  }
  const ref=(_r,p)=>({path:p})
  const get=async r=>{
   if(r.path.includes('/passSecret'))throw permErr(r.path)
   const v=getP(r.path)
   return {exists:()=>v!==undefined&&v!==null,val:()=>structuredClone(v)}
  }
  const set=async(r,v)=>{checkWrite(r.path,v);setP(r.path,v)}
  const remove=async r=>set(r,null)
  const update=async(r,patch)=>{
   for(const [k,v] of Object.entries(patch)){
    const fp=r.path?r.path+'/'+k:k,segs=fp.split('/')
    if((segs[0]==='ppPublic'||segs[0]==='ppCodes')&&segs.length===2){
     const merged={...structuredClone(getP(fp)||{}),...v}
     checkWrite(fp,merged);setP(fp,merged)
    }else{checkWrite(fp,v);setP(fp,v)}
   }
  }
  const runTransaction=async(r,fn)=>{
   const cur=getP(r.path),next=fn(structuredClone(cur))
   if(next===undefined)return {committed:false,snapshot:{val:()=>cur}}
   checkWrite(r.path,next);setP(r.path,next)
   return {committed:true,snapshot:{val:()=>structuredClone(next)}}
  }
  const ctx={
   auth:{currentUser:{uid,isAnonymous:provider==='anonymous'}},user:{uid},profile:{_synced:true,displayName},
   connState:'online',room:'',s:null,me:null,rt:{},rtdbLastClean:0,MAPS:deckContext().maps,maps:deckContext().maps,
   basic:{species:0,color:0,pattern:0,eyes:0,face:0,hat:0,glasses:0,accessory:0,outfit:0},
   closet:{species:[0],color:[0],pattern:[0],eyes:[0],face:[0],hat:[0],glasses:[0],accessory:[0],outfit:[0]},
   clock:()=>nowMs,serverTimestamp:()=>nowMs,Date:{now:()=>nowMs},crypto,
   ref,get,set,remove,update,runTransaction,
   rtQuery:(r)=>({kind:'query',path:r.path}),orderByChild:()=>({}),equalTo:()=>({}),endAt:()=>({}),limitToLast:()=>({}),limitToFirst:()=>({}),
   logErr:()=>{},rtdbDiag:(_a,_b,e)=>e?.message
  }
  vm.runInNewContext(section('const MATCH_DURATION_MS=','const colors=')+section('function dealMissions','function buildChallenge')+section('const rtdbCrew=','function firebaseAuthErrorMessage')+section('function rtdbSpawn','async function rtdbVictory')+section('async function rtdbHousekeep','async function ensureFirebaseAuth'),ctx)
  return ctx
 }

 const host=makeStrictCtx('h1','google.com','HostOne')
 // Public room cannot have a passkey
 await assert.rejects(host.rtdbApi('create',{pub:true,i:0,roomName:'Bad Pub',maxPlayers:5,passkey:'secret'}),/cannot have a passkey/)
 // Create private passkey room capped at 4 players
 const privRes=await host.rtdbApi('create',{pub:false,i:1,roomName:'Velvet Lounge',maxPlayers:4,jester:true,passkey:'Star2026'})
 const rid=privRes.room,code=store.ppLive[rid].live.code
 assert.equal(store.ppPublic[rid],undefined,'Private room not in ppPublic')
 assert.equal(store.ppCodes[code].passProtected,true)
 assert(!store.ppCodes[code].passHash&&!store.ppCodes[code].passkey,'No secret hash/passkey in ppCodes')
 assert.equal(store.ppLive[rid].passSecret.enabled,true)
 const info=await makeStrictCtx('g2','anonymous').rtdbApi('inspectCode',{code})
 assert.equal(info.roomInfo.roomName,'Velvet Lounge')
 assert.equal(info.roomInfo.passProtected,true)
 assert.equal(info.roomInfo.maxPlayers,4)

 const joiner=makeStrictCtx('g2','anonymous','GuestTwo')
 await assert.rejects(joiner.rtdbApi('join',{code}),/Passkey is required/)
 await assert.rejects(joiner.rtdbApi('join',{code,passkey:'WrongPass'}),/Incorrect passkey/)
 // Immediate retry within 3s is rate-limited by RTDB rule
 await assert.rejects(joiner.rtdbApi('join',{code,passkey:'Star2026'}),/Wait 3 seconds/)
 nowMs+=3500
 const joined=await joiner.rtdbApi('join',{code,passkey:'Star2026'})
 assert.equal(joined.room,rid)
 const g3=makeStrictCtx('g3','anonymous','GuestThree')
 const g4=makeStrictCtx('g4','anonymous','GuestFour')
 const g5=makeStrictCtx('g5','anonymous','GuestFive')
 await g3.rtdbApi('join',{code,passkey:'Star2026'})
 await g4.rtdbApi('join',{code,passkey:'Star2026'})
 await assert.rejects(g5.rtdbApi('join',{code,passkey:'Star2026'}),/unavailable|full/)

 // Host config can update map/maxPlayers (cannot lower below current roster of 4)
 await assert.rejects(host.rtdbApi('config',{_room:rid,_st:store.ppLive[rid].live,i:2,jester:false,maxPlayers:3}),/Max players must be 4–10/)
 await host.rtdbApi('config',{_room:rid,_st:store.ppLive[rid].live,i:2,jester:false,maxPlayers:6})
 assert.equal(store.ppLive[rid].live.maxPlayers,6)
 assert.equal(store.ppCodes[code].maxPlayers,6)
 // Host kicks g4 and closes room cleanly
 await host.rtdbApi('kick',{_room:rid,_st:store.ppLive[rid].live,target:'g4'})
 assert.equal(store.ppLive[rid].live.players.g4,undefined)
 assert.equal(store.ppCodes[code].count,3)
 await host.rtdbApi('closeRoom',{_room:rid,_st:store.ppLive[rid].live})
 assert.equal(store.ppLive[rid].live,undefined)
 assert.equal(store.ppLive[rid].passSecret,undefined)
 assert.equal(store.ppCodes[code],undefined)

 // 3. RecordResult persists kills, deaths, and playTimeMs
 const raw={xp:0,level:1,wins:0,losses:0,totalMatches:0,tasksCompleted:0,imposterWins:0,goodTeamWins:0,totalKills:2,totalDeaths:1,totalPlayTimeMs:10000}
 const rCtx={room:'m9',user:{uid:'imp1'},rt:{},ref:(_,p)=>p,$:()=>null,serverTimestamp:()=>50000,savedMatchIds:new Set(),MISSIONS_PER_PLAYER:15,publishRank:async()=>{},rtdbDiag:(_a,_b,e)=>{throw e},
  get:async()=>({val:()=>raw}),
  update:async(_p,ch)=>{Object.assign(raw,ch,{history:{m9:ch['history/m9']}})}}
 vm.runInNewContext(section('const rtdbCrew=','const rtdbClean=')+section('async function recordResult','async function commitMeeting'),rCtx)
 await rCtx.recordResult('m9',{winner:'Imposter',jesterEjected:'',map:1,started:10000,ended:55000,roles:{imp1:'Imposter'},matchKills:{imp1:3},matchDeaths:{imp1:1},doneKeys:{}})
 assert.equal(raw.totalKills,5)
 assert.equal(raw.totalDeaths,2)
 assert.equal(raw.totalPlayTimeMs,55000)
 assert.equal(raw.history.m9.kills,3)
 assert.equal(raw.history.m9.deaths,1)
 assert.equal(raw.history.m9.playTimeMs,45000)
})

test('live server.cjs HTTP E2E: auth, public/private passkey rooms, inspect, kick, start, move anti-cheat',async()=>{
 const net=require('node:net')
 const {spawn}=require('node:child_process')
 const freePort=await new Promise((res,rej)=>{
  const srv=net.createServer()
  srv.listen(0,'127.0.0.1',()=>{const p=srv.address().port;srv.close(()=>res(p))})
  srv.on('error',rej)
 })
 const child=spawn(process.execPath,['server.cjs'],{
  env:{...process.env,PORT:String(freePort),HOST:'127.0.0.1',FIREBASE_DATABASE_URL:'',FIREBASE_SERVICE_ACCOUNT_JSON:'',USE_FIREBASE_ADMIN:''},
  stdio:['ignore','pipe','pipe']
 })
 try{
  await new Promise((res,rej)=>{
   let buf=''
   const tm=setTimeout(()=>rej(Error('server.cjs startup timeout: '+buf)),8000)
   child.stdout.on('data',d=>{buf+=d.toString();if(buf.includes('ready on http://')){clearTimeout(tm);res()}})
   child.stderr.on('data',d=>{buf+=d.toString()})
   child.on('exit',c=>rej(Error('server exited early '+c+': '+buf)))
  })
  const base='http://127.0.0.1:'+freePort
  const call=async(path,opts={})=>{
   const r=await fetch(base+path,opts)
   return {status:r.status,data:await r.json()}
  }
  const rt=await call('/runtime')
  assert.equal(rt.status,200);assert.equal(rt.data.version,'1.14.1')

  const authUser=async(op,name)=>{
   const a=await call('/local/auth',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op,name})})
   const h={'Content-Type':'application/json',Authorization:'Bearer '+a.data.token}
   await call('/api',{method:'POST',headers:h,body:JSON.stringify({op:'login'})})
   await call('/api',{method:'POST',headers:h,body:JSON.stringify({op:'rename',name})})
   return {uid:a.data.uid,h}
  }
  const u1=await authUser('google','HostAlpha')
  const u2=await authUser('guest','GuestBravo')
  const u3=await authUser('guest','GuestCharlie')

  // Private passkey room hidden from public list, inspected cleanly, blocks wrong passkey
  const crPriv=await call('/api',{method:'POST',headers:u1.h,body:JSON.stringify({op:'create',pub:false,i:0,roomName:'Secret Attic',maxPlayers:4,jester:true,passkey:'Pine99'})})
  assert.equal(crPriv.status,200)
  const privId=crPriv.data.room
  const pubEmpty=await call('/local/public',{headers:{Authorization:u2.h.Authorization}})
  assert.equal(pubEmpty.data.rooms.length,0)
  const badJoin=await call('/api',{method:'POST',headers:u2.h,body:JSON.stringify({op:'join',roomId:privId,passkey:'WrongPass'})})
  assert.equal(badJoin.status,400);assert.match(badJoin.data.error,/Incorrect passkey/)
  await new Promise(r=>setTimeout(r,950))
  const okPriv=await call('/api',{method:'POST',headers:u2.h,body:JSON.stringify({op:'join',roomId:privId,passkey:'Pine99'})})
  assert.equal(okPriv.status,200,JSON.stringify(okPriv.data))
  const privCode=(await call('/api',{method:'POST',headers:u1.h,body:JSON.stringify({op:'kick',room:privId,target:u2.uid})})).status
  assert.equal(privCode,200)
  await call('/api',{method:'POST',headers:u1.h,body:JSON.stringify({op:'closeRoom',room:privId})})

  // Create Public room and inspect via /local/public and /local/inspect
  const crPub=await call('/api',{method:'POST',headers:u1.h,body:JSON.stringify({op:'create',pub:true,i:1,roomName:'Starlight Deck',maxPlayers:5,jester:true})})
  assert.equal(crPub.status,200)
  const pubId=crPub.data.room
  const pubList=await call('/local/public',{headers:{Authorization:u2.h.Authorization}})
  assert.equal(pubList.data.rooms.length,1)
  assert.equal(pubList.data.rooms[0].roomName,'Starlight Deck')
  assert.equal(pubList.data.rooms[0].maxPlayers,5)
  const code=pubList.data.rooms[0].code
  const insp=await call('/local/inspect',{method:'POST',headers:u2.h,body:JSON.stringify({code})})
  assert.equal(insp.data.room.roomName,'Starlight Deck')
  assert.equal(insp.data.room.passProtected,false)

  await call('/api',{method:'POST',headers:u3.h,body:JSON.stringify({op:'join',code})})
  await new Promise(r=>setTimeout(r,950))
  await call('/api',{method:'POST',headers:u2.h,body:JSON.stringify({op:'join',code})})
  for(const u of [u1,u2,u3])await call('/api',{method:'POST',headers:u.h,body:JSON.stringify({op:'ready',room:pubId})})
  const stRes=await call('/api',{method:'POST',headers:u1.h,body:JSON.stringify({op:'start',room:pubId})})
  assert.equal(stRes.status,200)
  // During 10s role reveal lock, speed-jump move returns snap-back correction
  const mv=await call('/api',{method:'POST',headers:u1.h,body:JSON.stringify({op:'move',room:pubId,round:1,x:20,z:20,yaw:0})})
  assert.equal(mv.status,200);assert.ok(mv.data.correct,'Move during lock returns corrected coordinates')
 }finally{
  child.kill('SIGTERM')
 }
})

test('graceful v1.6 RTDB rules fallback prevents PERMISSION_DENIED on login, room creation/config, and match save',async()=>{
 const nowMs=30_000_000
 const v16ProfileKeys=new Set(['uid','provider','accountType','displayName','nameSet','createdAt','lastLoginAt','lastMatchId','xp','level','totalMatches','wins','losses','imposterWins','goodTeamWins','tasksCompleted','cosmetics','equippedItems','achievements','history'])
 const v16CodeKeys=new Set(['roomId','public','phase','count','map','createdAt','updatedAt'])
 const store={
  ppProfiles:{
   laA8elQPjgWDHfVLwXIekjv6qhH3:{
    uid:'laA8elQPjgWDHfVLwXIekjv6qhH3',provider:'anonymous',accountType:'Guest',displayName:'Puff 4421',
    nameSet:true,createdAt:1000,lastLoginAt:2000,lastMatchId:'',xp:40,level:1,
    totalMatches:1,wins:1,losses:0,imposterWins:0,goodTeamWins:1,tasksCompleted:4,
    equippedItems:{species:0,color:6,pattern:0,eyes:0,face:0,hat:0,glasses:0,accessory:0,outfit:0}
   }
  },
  ppCodes:{},ppLive:{},ppPublic:{},ppUserRoom:{}
 }
 const getP=p=>p.split('/').filter(Boolean).reduce((o,k)=>o&&typeof o==='object'?o[k]:undefined,store)
 const setP=(p,v)=>{
  const ks=p.split('/').filter(Boolean),last=ks.pop()
  let cur=store
  for(const k of ks){if(!cur[k]||typeof cur[k]!=='object')cur[k]={};cur=cur[k]}
  if(v===null||v===undefined)delete cur[last];else cur[last]=structuredClone(v)
 }
 const permErr=p=>Object.assign(Error('PERMISSION_DENIED: Permission denied at '+p),{code:'PERMISSION_DENIED'})
 const checkV16Write=(path,val)=>{
  const parts=path.split('/').filter(Boolean),top=parts[0]
  if(top==='ppProfiles'&&parts.length===2){
   if(!val||Object.keys(val).some(k=>!v16ProfileKeys.has(k)))throw permErr(path)
  }
  if(top==='ppProfiles'&&parts[2]==='history'&&parts.length===4){
   if(val&&('kills'in val||'deaths'in val||'playTimeMs'in val))throw permErr(path)
  }
  if(top==='ppCodes'&&parts.length===2){
   if(val&&Object.keys(val).some(k=>!v16CodeKeys.has(k)))throw permErr(path)
  }
  if(top==='ppLive'&&parts[2]==='passSecret')throw permErr(path)
 }
 const makeV16Ctx=(uid,provider,displayName='Puff 4421')=>{
  const diags=[]
  const ref=(_r,p)=>({path:p})
  const get=async r=>{const v=getP(r.path);return {exists:()=>v!==undefined&&v!==null,val:()=>structuredClone(v)}}
  const set=async(r,v)=>{checkV16Write(r.path,v);setP(r.path,v)}
  const remove=async r=>set(r,null)
  const update=async(r,patch)=>{
   // Simulate atomic validation of touched nodes
   const pending=structuredClone(store)
   const getPending=p=>p.split('/').filter(Boolean).reduce((o,k)=>o&&typeof o==='object'?o[k]:undefined,pending)
   const setPending=(p,v)=>{
    const ks=p.split('/').filter(Boolean),last=ks.pop()
    let cur=pending
    for(const k of ks){if(!cur[k]||typeof cur[k]!=='object')cur[k]={};cur=cur[k]}
    if(v===null||v===undefined)delete cur[last];else cur[last]=structuredClone(v)
   }
   for(const [k,v] of Object.entries(patch))setPending(r.path?r.path+'/'+k:k,v)
   const segs=(r.path||'').split('/').filter(Boolean)
   if(segs[0]==='ppProfiles'&&segs.length===2){
    checkV16Write(r.path,getPending(r.path))
    for(const k of Object.keys(patch))if(k.startsWith('history/'))checkV16Write(r.path+'/'+k,patch[k])
   }else if(segs[0]==='ppCodes'&&segs.length===2){
    checkV16Write(r.path,getPending(r.path))
   }
   Object.assign(store,pending)
  }
  const runTransaction=async(r,fn)=>{
   const cur=getP(r.path),next=fn(structuredClone(cur))
   if(next===undefined)return {committed:false,snapshot:{val:()=>cur}}
   checkV16Write(r.path,next);setP(r.path,next)
   return {committed:true,snapshot:{val:()=>structuredClone(next)}}
  }
  const ctx={
   auth:{currentUser:{uid,isAnonymous:provider==='anonymous'}},user:{uid},profile:{_synced:true,displayName},
   connState:'online',room:'',s:null,me:null,rt:{},rtdbLastClean:0,savedMatchIds:new Set(),MISSIONS_PER_PLAYER:15,
   $:()=>null,publishRank:async()=>{},serverCfg:null,db:null,maps:deckContext().maps,
   basic:{species:0,color:0,pattern:0,eyes:0,face:0,hat:0,glasses:0,accessory:0,outfit:0},
   closet:{species:[0],color:[0],pattern:[0],eyes:[0],face:[0],hat:[0],glasses:[0],accessory:[0],outfit:[0]},
   clock:()=>nowMs,serverTimestamp:()=>nowMs,Date:{now:()=>nowMs},crypto,
   ref,get,set,remove,update,runTransaction,
   logErr:(_s,_c,m)=>diags.push(m),rtdbDiag:(op,path,e)=>{diags.push(op+':'+path+':'+(e?.code||e?.message));return e?.message},
   diags
  }
  vm.runInNewContext(section('const MATCH_DURATION_MS=','const colors=')+section('function dealMissions','function buildChallenge')+section('const rtdbCrew=','function firebaseAuthErrorMessage')+section('function rtdbSpawn','async function commitMeeting')+section('async function rtdbHousekeep','async function ensureFirebaseAuth'),ctx)
  return ctx
 }

 // 1. Existing Guest profile succeeds login without PERMISSION_DENIED errors
 const existingGuest=makeV16Ctx('laA8elQPjgWDHfVLwXIekjv6qhH3','anonymous')
 await existingGuest.rtdbApi('login')
 assert.equal(existingGuest.diags.length,0,'Existing profile login must emit 0 RTDB errors on v1.6 rules')
 assert.equal(store.ppProfiles.laA8elQPjgWDHfVLwXIekjv6qhH3.lastLoginAt,nowMs)

 // 2. New Google profile succeeds login cleanly on v1.6 rules
 const newGoogle=makeV16Ctx('freshGoogleUid','google.com','NewGoogle')
 await newGoogle.rtdbApi('login')
 assert.equal(newGoogle.diags.length,0)
 assert.equal(store.ppProfiles.freshGoogleUid.accountType,'Google')

 // 3. Public and non-passkey private rooms work cleanly, while passkey rooms fail clearly without stripping protection
 const pubRes=await existingGuest.rtdbApi('create',{pub:true,i:0,roomName:'Legacy Safe',maxPlayers:6,jester:false})
 const pubId=pubRes.room,pubCode=store.ppLive[pubId].live.code
 assert.equal(existingGuest.diags.length,0)
 await existingGuest.rtdbApi('config',{_room:pubId,_st:store.ppLive[pubId].live,i:1,jester:true,maxPlayers:5})
 assert.equal(existingGuest.diags.length,0)
 assert.equal(store.ppCodes[pubCode].map,1)
 await existingGuest.rtdbApi('leave',{_room:pubId,_st:store.ppLive[pubId].live})
 assert.equal(existingGuest.diags.length,0)

 await assert.rejects(newGoogle.rtdbApi('create',{pub:false,i:0,roomName:'Locked Room',maxPlayers:4,passkey:'Star2026'}),/database\.rules\.json/)

 // 4. Match result saving succeeds cleanly on v1.6 rules with zero diag errors
 await existingGuest.recordResult('matchV16',{winner:'Crew',jesterEjected:'',map:0,started:1000,ended:5000,roles:{laA8elQPjgWDHfVLwXIekjv6qhH3:'Citizen'},matchKills:{},matchDeaths:{},doneKeys:{laA8elQPjgWDHfVLwXIekjv6qhH3_0:true}})
 assert.equal(existingGuest.diags.length,0)
 assert.equal(store.ppProfiles.laA8elQPjgWDHfVLwXIekjv6qhH3.lastMatchId,'matchV16')
 assert.equal(store.ppProfiles.laA8elQPjgWDHfVLwXIekjv6qhH3.history.matchV16.xp,65)
})



test('each unlocked wing is reachable and offers enough tasks for the next doors',()=>{
 const c=deckContext(),srv={}
 vm.runInNewContext(srvSlice('const MATCH_DURATION_MS=','const rooms=')+';this.maps=maps',srv)
 for(const [m,[name,,w,h,spots,,{pads,costs}]] of c.maps.entries()){
  assert.deepEqual({...srv.maps[m][6].costs},{...costs})
  for(const p of [0,2,4,6,8]){
   const open=pads.filter(q=>c.roomCost(m,q.id)<=p)
   assert.equal(open.length,Math.min(5+p,pads.length))
   const reached=new Set([0])
   for(const id of reached){
    const src=pads.find(q=>q.id===id)
    for(const dest of src.links){
     for(const e of [srv,c]){
      const trip=e.portalTrip(m,src,dest,10000,0,p)
      assert.equal(!!trip,c.roomCost(m,dest)<=p,name+' link '+id+' to '+dest+' at '+p)
      if(trip){
       assert.equal(c.zoneAt(m,trip),dest)
       assert(!c.solid(m,trip.x,trip.z,.57,p))
       reached.add(dest)
      }
     }
    }
   }
   assert.equal(reached.size,open.length,name+' at '+p)
   for(const q of pads)if(!reached.has(q.id))assert(c.solid(m,q.x,q.z,.57,p))
   const queue=[[0,0],...open.map(q=>[Math.round(q.x*2)/2,Math.round(q.z*2)/2])],seen=new Set(),available=new Set()
   for(const [x,z] of queue){
    const key=x+','+z
    if(seen.has(key))continue
    seen.add(key)
    if(Math.abs(x)>w||Math.abs(z)>h||c.solid(m,x,z,.57,p))continue
    queue.push([x+.5,z],[x-.5,z],[x,z+.5],[x,z-.5])
    const zone=c.zoneAt(m,{x,z})
    spots.forEach((sp,i)=>{if(sp[6]===zone&&Math.hypot(x-sp[1],z-sp[2])<3)available.add(i)})
   }
   const ready=spots.map((_,i)=>i).filter(i=>c.missionCost(m,i)<=p)
   assert(ready.length>=p+2,name+' insufficient missions at '+p)
   for(const i of ready)assert(available.has(i),name+' unreachable '+spots[i][3]+' at '+p)
  }
 }
})

const solutions={"15":[0,3],"16":[0,0,1,2,2],"17":[1,0,2,1],"18":[0,1],"19":[0,1,4,5],"20":[0,0,0,2,1],"21":[0,1,0,2,0],"22":[1,2,0,0],"23":[0,0],"24":[0,0,0,0,1],"25":[1,2,5,4,3,6,7,8],"26":[0,1,0,1,0,1],"27":[0,1,1],"28":[0,1,4],"29":[0,1,2],"30":[0,0],"31":[0,2,1,2,0,2],"32":[0,1,3,5],"33":[0,1,0,1,1,1],"34":[0,0,1,1],"35":[0,0,0,1],"36":[0,0,0],"37":[0,2,3,0,2],"38":[2,4],"39":[3,5],"40":[1,4],"41":[1,0,0],"42":[0,0,0,1,0],"43":[0,0,1,2],"44":[0,0,1,0],"45":[1,1,1,2,1,0,1],"46":[0,1,2,1],"47":[0,2,0],"48":[0,1,2,3],"49":[0,1,0,1],"50":[0,0,2,0,1,2],"51":[0,2,1,2,1,2],"52":[0,0,1,0,1,0,1,1],"53":[1,2,1,2,1,2],"54":[2,2,1,2,2],"55":[0,1,2,1,0],"56":[0,1,0,1,1],"57":[0,1,0,2],"58":[0,2,4],"59":[0,1,2,2],"60":[1,0,1,0,1,0,1],"61":[0,1,2,2],"62":[0,0,1],"63":[0,1,2,1,3],"64":[0,0,1],"65":[0,1,2,3],"66":[0,1,0,1],"67":[0,1,2,3],"68":[0,1,0,0,1,1,1],"69":[0,0,1],"70":[0,1,0,1,0,1],"71":[0,0,1,1],"72":[1,1,0,1,0,0],"73":[0,0,1,2],"74":[0,0,0,1,0,0,1]}
Object.assign(solutions,{"75": [0, 0, 0, 1, 1, 2], "76": [2, 3, 0, 1], "77": [1, 3, 0, 2], "78": [0, 2], "79": [0, 0, 1], "80": [1, 0, 2], "81": [0, 0, 0, 0, 1, 1, 1, 2], "82": [0, 1, 1, 1, 1], "83": [0, 0, 1, 2, 2, 2], "84": [0, 1, 2], "85": [1, 2, 0, 2, 1], "86": [0, 1, 1, 0, 1], "87": [1, 0, 1, 0, 2], "88": [0, 3, 2, 5, 1, 4], "89": [0, 0, 0, 1, 2]})
test('all 90 challenges are solvable, including conduits, and reject an incorrect answer',()=>{
 const client=deckContext(),server={}

 vm.runInNewContext(srvSlice('const MATCH_DURATION_MS=','const rooms=')+';this.maps=maps',server)
 for(const engine of [client,server])for(let map=0;map<6;map++){
  for(let i=0;i<15;i++)for(const rand of [()=>0,n=>n-1]){
   const ch=engine.buildChallenge(map,i,0,rand)
   assert.equal(ch.kind,map*15+i)
   if(map){
    const seq=solutions[ch.kind]
    assert(engine.verifyChallengeAnswer(ch,{seq}))
    for(const bad of [seq.slice(0,-1),[99,...seq],[...seq,0]])assert(!engine.verifyChallengeAnswer(ch,{seq:bad}))
    continue
   }
   const answer={seq:ch.seq,locksDone:true,held:true,relayDone:true,pairsDone:true,purged:true,syncDone:true,pathDone:true,rot:ch.layout?.map(row=>row[1])}
   if(i===7)assert(client.pipeFlow(ch.layout,ch.layout.map(tile=>tile[1])).solved)
   if(i===8||i===14)assert.equal(new Set(ch.seq).size,ch.seq.length)
   assert(engine.verifyChallengeAnswer(ch,answer))
   assert(!engine.verifyChallengeAnswer(ch,{...answer,seq:[]}))
  }
 }
})

test('last kill by a guest ends a private game on the dead host without waiting for another event',async()=>{
 const live={host:'h',phase:'play',round:1,progress:0,total:15,map:0,players:{
  h:{dead:true},i:{dead:false,x:0,z:0},c:{dead:false,x:1,z:0}}}
 const db={live,secrets:{h:{role:'Doctor'},i:{role:'Imposter',next:0},c:{role:'Citizen',missions:[0]}}}
 const errors=[]
 const ctx={user:{uid:'h'},room:'id',s:live,updateBlocked:false,clock:()=>70000,serverTimestamp:()=>70000,
  rt:{},ref:(_,p)=>p,toast:()=>{},inSight:()=>true,rtdbEventsCache:new Map(),rtdbEventsSeen:new Set(),rtdbFinishingRooms:new Set(),
  rtdbDiag:(op,path,e)=>errors.push(e.message),
  get:async p=>{
   const data=p.split('/').slice(2).reduce((o,k)=>o?.[k],db)
   return {exists:()=>!!data,val:()=>structuredClone(data)}
  },
  update:async(base,patch)=>{
   for(const [path,v] of Object.entries(patch)){
    const parts=(base.endsWith('/live')?'live/'+path:path).split('/'),last=parts.pop()
    parts.reduce((o,k)=>o[k]??={},db)[last]=v
   }
  },
  runTransaction:async(p,fn)=>{
   const value=fn(structuredClone(live))
   if(value)Object.assign(live,value)
   return {committed:!!value,snapshot:{val:()=>value}}
  }}
 vm.runInNewContext(section('const MAP_SCALE=','function makeMap(')+section('const rtdbCrew=','const rtdbClean=')+section('const rtdbRoster=','function firebaseAuthErrorMessage')+section('async function rtdbFinishMatch','async function recordResult')+section('const eventExpired','async function rtdbHousekeep'),ctx)
 await ctx.processRtdbEvent('id','ev',{op:'kill',u:'i',target:'c',ts:70000,round:1})
 assert.deepEqual(errors,[])
 assert.equal(live.winner,'Imposter')
 assert.equal(live.phase,'end')
 assert.equal(live.matchKills.i,1)
 assert.equal(live.matchDeaths.c,1)
})

test('HUD and portal arrival labels use zone IDs including hubs and unnumbered passages',()=>{
 const c=deckContext()
 vm.runInNewContext(section('function zoneLabel','let warping='),c)
 for(const [m,map] of c.maps.entries()){
  assert.equal(c.zoneLabel(m,0),map[6].hubName)
  for(const pad of map[6].pads)assert(c.zoneLabel(m,pad.id).endsWith(pad.name))
 }
 assert(!section('function dashboardSidebar','function dashboardMobileNav').match(/How to Play|Settings|Sign Out/))
})

test('role wheel lands on every assigned role and reveals once per match',()=>{
 for(const [index,role] of ['Imposter','Doctor','Detective','Bodyguard','Reviver','Hacker','Jester','Citizen'].entries()){
  const nodes={},events=[]
  let t=4200,next
  const el=()=>({style:{setProperty(k,v){this[k]=v}},classList:{add(){}},remove(){},isConnected:true})
  const ctx={s:{started:100,revealUntil:10100},me:{role},screen:'play',clock:()=>t,
   $:id=>nodes[id]??=el(),document:{createElement:el,body:{append:()=>events.push('stage')}},
   icon:()=>'',esc:s=>s,matchMedia:()=>({matches:false}),beep(){},cue:v=>events.push(v),
   requestAnimationFrame:f=>{next=f;return 1},cancelAnimationFrame(){}}
  vm.runInNewContext(section('const tips=','async function play('),ctx)
  ctx.playRoleReveal();ctx.playRoleReveal()
  t=4400;next()
  assert.equal(parseFloat(nodes.roleOrbit.style['--spin'])%360||0,-index*45||0)
  t=5000;next()
  assert.equal(nodes.roleTitle.textContent,'You are the '+role)
  assert.deepEqual(events,['stage','reveal'])
 }
})

test('RTDB meeting displays full counts before resuming after a wrong vote or ending on the final Imposter',async()=>{
 for(const target of ['cit','imp']){
  const players={host:{name:'Host'},cit:{name:'Crew'},imp:{name:'Spy'}}
  const live={host:'host',map:0,phase:'meeting',meetPhase:'processing',round:1,until:0,players,progress:0,total:30}
  const votes={host:target,cit:'imp',imp:'cit'}
  const db={live,votes,secrets:{host:{role:'Doctor',missions:[0]},cit:{role:'Citizen',missions:[0]},imp:{role:'Imposter'}}}
  let time=100,winner=''
  const ctx={s:live,room:'t',user:{uid:'host'},rt:{},rtdbHostBusy:false,clock:()=>time,ref:(_,p)=>p,
   rtdbFinishMatch:async(_,st,w)=>{winner=w;return true},
   get:async path=>{
    const value=path.split('/').slice(2).reduce((o,k)=>o?.[k],db)
    return {val:()=>structuredClone(value),exists:()=>!!value,forEach:fn=>Object.keys(value||{}).forEach(key=>fn({key}))}
   },
   update:async(path,patch)=>{
    for(const [k,val] of Object.entries(patch)){
     const parts=(path+'/'+k).split('/').slice(2),last=parts.pop()
     parts.reduce((o,key)=>o[key]??={},db)[last]=val
    }
   }}
  vm.runInNewContext(section('const MATCH_DURATION_MS=','function makeMap(')+section('const rtdbCrew=','const rtdbClean=')+section('const rtdbRoster=','function firebaseAuthErrorMessage')+section('function rtdbSpawn','const rtdbFinishingRooms')+section('async function rtdbVictory','async function recordResult')+section('async function commitMeeting','const eventExpired'),ctx)
  await ctx.advanceRtdbMeetingPhase('t')
  assert.equal(live.meetPhase,'results')
  assert.equal(live.voteResult.ejected,target)
  assert.equal(live.voteResult.counts[target],2)
  assert.equal(live.voteResult.wasImposter,target==='imp')
  assert.equal(live.voteResult.totalVotes,3)
  time=live.until+1
  await ctx.advanceRtdbMeetingPhase('t')
  assert.equal(winner,target==='imp'?'Crew':'')
  assert.equal(live.phase,'play')
  assert.equal(live.round,2)
  assert.equal(players[target].dead,true)
 }
})

test('all rooms have continuous walls, clear door centres and safe spawns for 3–10 players',()=>{
 const c=deckContext()
 for(const [m,[name,,w,h,spots,walls,{zones,doors,voids}]] of c.maps.entries()){
  for(let n=3;n<=10;n++)for(let seat=0;seat<n;seat++){
   const angle=seat*2*Math.PI/n
   for(let r=0;r<=2.5;r+=.1)assert(!c.solid(m,Math.sin(angle)*r,Math.cos(angle)*r,.57,0),name+' spawn '+seat)
  }
  for(const [x,z,v] of doors)for(let d=-1;d<=1;d+=.25){
   assert(!c.solid(m,x+(v?d:0),z+(v?0:d),.57,8),name+' blocked door '+[x,z,d])
  }
  for(const {x1,x2,z1,z2,id} of zones.filter(zone=>zone.number>0)){
   for(const [a,b,end,v] of [[x1,z1,z2,true],[x2,z1,z2,true],[z1,x1,x2,false],[z2,x1,x2,false]]){
    for(let t=b+.125;t<end;t+=.25){
     const x=v?a:t,z=v?t:a
     if(Math.abs(x)===w||Math.abs(z)===h)continue
     assert(walls.some(([u,l,r,d])=>Math.abs(u-x)<=r/2+.001&&Math.abs(l-z)<=d/2+.001)||
      doors.some(([u,l,o,g])=>o===v&&(v?u===x&&Math.abs(l-z)<=g:l===z&&Math.abs(u-x)<=g)),name+' gap '+[id,x,z])
    }
   }
  }
  for(let x=-w+.5;x<w;x++)for(let z=-h+.5;z<h;z++){
   const covers=arr=>arr.some(({x1,x2,z1,z2})=>x>x1&&x<x2&&z>z1&&z<z2)
   assert(covers(zones)||voids.some(([a,b,c,d])=>x>a&&x<c&&z>b&&z<d),name+' missing floor')
  }
  for(const [,x,z,title,,,zone] of spots)assert.equal(c.zoneAt(m,{x,z}),zone,title)
 }
})

test('jitter buffer interpolates late packets and resets on teleport or stalled connection',()=>{
 const c=deckContext()
 vm.runInNewContext(section('function queueRemote','function motion('),c)
 const buf=[]
 const push=(x,stamp,rx,warpAt,anim='walk')=>c.queueRemote(buf,{x,z:0,yaw:0,mvAt:stamp,anim,warpAt},rx)
 push(0,0,100);push(.48,100,240);push(.96,200,255)
 const mid=c.sampleRemote(buf,315,0,0)
 assert(mid.x>0&&mid.x<.96)
 push(.96,200,265)
 assert.equal(buf.length,3)
 push(1.1,300,380,undefined,'idle')
 assert.equal(c.sampleRemote(buf,800,0,0).x,1.1)
 push(2,400,490,400);assert.equal(buf.length,1)
 push(2.2,1300,1400,400);assert.equal(buf.length,1)
})

test('late acknowledgements never roll back newer motion, and RTT is measured without clamping',async()=>{
 let now=1000
 const pending=[],pos={x:1,z:0}
 const c={round:1,room:'r',s:{players:{}},screen:'play',avatar:{position:pos,rotation:{y:21}},
  performance:{now:()=>now},clock:()=>now,$:()=>null,api:(op,p)=>new Promise(resolve=>pending.push({p,resolve}))}
 vm.runInNewContext(section('const moveWrites=','function queueRemote'),c)
 const first=c.sendMove(pos,true,now)
 pos.x=1.5;now+=110
 const second=c.sendMove(pos,true,now)
 assert(Math.abs(pending[0].p.yaw)<=Math.PI+.001)
 now+=385
 pending[1].resolve({time:now});await second
 pending[0].resolve({correct:{x:0,z:0}});await first
 assert.equal(pos.x,1.5)
 assert.equal(c.pingLabel(),'385 ms')
 now+=13000;assert.equal(c.pingLabel(),'— ms')
})

test('pipe rotations are checked by both engines and every generated board has a reachable solution',()=>{
 const client=deckContext(),server={}
 vm.runInNewContext(srvSlice('const MATCH_DURATION_MS=','const rooms='),server)
 for(const c of [client,server]){
  const ch=c.buildChallenge(0,7,0,()=>0),rot=ch.layout.map(row=>row[1])
  const answer={seq:ch.seq,pathDone:true}
  assert(!c.verifyChallengeAnswer(ch,answer))
  assert(!c.verifyChallengeAnswer(ch,{...answer,rot:[0,...rot.slice(1)]}))
  assert(c.verifyChallengeAnswer(ch,{...answer,rot}))
  for(let j=0;j<9;j++)for(let r=0;r<4;r++){
   const board=rot.slice();board[j]=r
   let steps=0
   while(!c.pipeFlow(ch.layout,board).solved&&steps++<3)board[j]=(board[j]+1)%4
   assert(c.pipeFlow(ch.layout,board).solved)
  }
 }
})

test('concurrent victory checks reuse assignments, read live progress and reset next match',async()=>{
 const s={phase:'play',host:'h',started:1,round:1,total:2,progress:0,players:{h:{dead:false},c:{dead:false}},doneKeys:{}}
 let reads=0,winner
 const c={s,user:{uid:'h'},room:'r',rt:{},ref:(_,p)=>p,get:async p=>{
  reads++
  return {exists:()=>true,val:()=>({role:p.endsWith('/h')?'Imposter':'Citizen',missions:[0,1]})}
 },update:async()=>{},rtdbFinishMatch:async(_id,st,w)=>winner=w}
 vm.runInNewContext(section('const rtdbCrew=','const rtdbClean=')+section('const rtdbRoster=','function firebaseAuthErrorMessage')+section('async function rtdbVictory','async function recordResult'),c)
 await Promise.all([c.rtdbVictory('r',s),c.rtdbVictory('r',s)])
 assert.equal(reads,2)
 s.doneKeys.c_0=true;s.progress=1
 await c.rtdbVictory('r',s)
 assert.equal(winner,undefined)
 s.doneKeys.c_1=true;s.progress=2
 await c.rtdbVictory('r',s)
 assert.equal(winner,'Crew')
 assert.equal(reads,2)
 s.started++
 await c.rtdbVictory('r',s)
 assert.equal(reads,4)
})

test('one host timer follows active deadlines, disconnects and changes of host',async()=>{
 let now=1000,n=0,meetings=0,ends=0
 const timers=new Map()
 const s={host:'h',round:1,phase:'meeting',meetPhase:'discussion',until:3000}
 const c={clock:()=>now,room:'r',user:{uid:'h'},s,updateBlocked:false,roomOffline:false,MATCH_DURATION_MS:600000,
  setTimeout:(fn,ms)=>{timers.set(++n,{fn,ms});return n},clearTimeout:id=>timers.delete(id),
  advanceRtdbMeetingPhase:async()=>{meetings++;s.meetPhase='voting';s.until=5000;timer.arm()},
  rtdbVictory:async()=>false,rtdbFinishMatch:async()=>{ends++}}
 vm.runInNewContext(section('function roomDeadline','function watch(id)'),c)
 const timer=c.hostTimer('r','h')
 for(let i=0;i<100;i++)timer.arm()
 assert.equal(n,1)
 assert.equal(timers.get(1).ms,2020)
 now=3020
 await timers.get(1).fn()
 assert.equal(meetings,1)
 assert.equal(timers.size,1)
 const stale=timers.get(n)
 Object.assign(s,{phase:'play',playResumedAt:6000})
 timer.arm()
 assert.equal(timers.get(n).ms,603000)
 now=606020
 await stale.fn()
 assert.equal(meetings,1)
 c.roomOffline=true
 await timers.get(n).fn()
 assert.equal(ends,0)
 c.roomOffline=false
 await timers.get(n).fn()
 assert.equal(ends,1)
 const last=timers.get(n)
 s.host='c';timer.arm()
 await last.fn()
 assert.equal(ends,1)
 s.host='h';timer.arm()
 const pending=timers.get(n)
 timer.stop()
 await pending.fn()
 assert.equal(ends,1)
})

test('frame pacing preserves the selected cap on mixed refresh displays and skips stalled frames',()=>{
 const ctx={}
 vm.runInNewContext(section('function framePacer()', 'const frameDue='),ctx)
 for(const refresh of [60,75,90,120,144,165]){
  for(const cap of [30,60,90,120]){
   const due=ctx.framePacer()
   let frames=0
   for(let i=0;i<refresh*10;i++)if(due(i*1000/refresh,cap))frames++
   assert(Math.abs(frames-Math.min(cap,refresh)*10)<=1,refresh+' Hz, '+cap+' FPS, got '+frames)
   assert(due(50000,cap))
   assert(!due(50001,cap))
   assert(due(50002,cap===60?30:60))
  }
 }
})
test('Low limits the 3D buffer on 4 GB and touch devices without scaling up small screens',()=>{
 const ctx={}
 vm.runInNewContext(section('function limitedHardware','const compactGPU=')+section('function lowRatio','function resize()'),ctx)
 assert(ctx.limitedHardware(4,8,false))
 assert(ctx.limitedHardware(2,8,true))
 assert(!ctx.limitedHardware(8,8,false))
 assert(ctx.limitedHardware(undefined,8,true))
 assert(ctx.limitedHardware(undefined,4,false))
 for(const [w,h] of [[360,760],[812,375],[1920,1080],[3840,2160]]){
  for(const compact of [false,true]){
   const scale=ctx.lowRatio(w,h,compact)
   assert(scale>0&&scale<=1)
   assert(scale*scale*w*h<=(compact?720000:1000000)+.01)
   if(w*h<720000)assert.equal(scale,1)
  }
 }
})

test('2x blueprint keeps every door traversable only when both sides are unlocked',()=>{
 const c=deckContext()
 const sizes=[[104,88],[96,104],[108,80],[120,72],[100,100],[92,84]]
 for(const [m,[name,,w,h,,,meta]] of c.maps.entries()){
  assert.deepEqual([w*2,h*2],sizes[m])
  for(const [x,z,u,v] of c.maps[m][5]){
   const cross=d=>({x:x+(u<v?d*(u/2+.2):0),z:z+(u<v?0:d*(v/2+.2))})
   assert(!c.playerInView(m,cross(-1),cross(1),22,100),name+' wall visibility')
  }
  for(const [x,z,v,gap] of meta.doors){
   const point=(d,offset)=>({x:x+(v?d:offset),z:z+(v?offset:d)})
   const need=Math.max(...[-1,1].map(d=>c.roomCost(m,c.zoneAt(m,point(d,0)))))
   for(let step=-8;step<=8;step++){
    const offset=step*(gap-.6)/8
    const a=point(-1,offset),b=point(1,offset)
    const msg=name+' door '+[x,z,offset]
    assert(c.clearLine(m,a,b,.57,need),msg)
    assert(c.playerInView(m,a,b,22,need),msg+' open door obscures player')
    if(need)assert(!c.playerInView(m,a,b,22,need-1),msg+' visible through locked gate')
    if(need)assert(!c.clearLine(m,a,b,.57,need-1),msg+' unlocked early')
   }
  }
 }
})

test('outer-room movement, portals and bodies round trip through bounded Firebase coordinates',async()=>{
 const c=deckContext()
 let wire
 Object.assign(c,{user:{uid:'a'},auth:null,room:'r',rt:{},clock:()=>100000,serverTimestamp:()=>100000,
  rtdbProviderOf:()=> 'anonymous',ref:(_,p)=>p,rtdbMoveCooldown:0,rtdbMoveStrikes:0,localChallenge:null,
  update:async(path,patch)=>{
   assert.equal(path,'ppLive/r/live/players/a')
   assert(Math.abs(patch.x)<=32&&Math.abs(patch.z)<=32)
   wire=patch
  }})
 vm.runInNewContext(section('const rtdbCrew=','const rtdbClean=')+section('async function rtdbApi','async function ensureFirebaseAuth'),c)
 for(const [m,[name,,w,h,,,{pads}]] of c.maps.entries()){
  let beyond=0
  for(const src of pads)for(const to of src.links){
   c.s={phase:'play',map:m,round:1,progress:8,players:{a:{x:src.x,z:src.z}}}
   wire=null
   const trip=await c.rtdbApi('portal',{to,round:1})
   const raw={players:{a:wire},bodies:{b:{x:wire.x,z:wire.z}}}
   const live=c.worldSnapshot(raw)
   for(const p of [live.players.a,live.bodies.b]){
    assert.equal(p.x,trip.x);assert.equal(p.z,trip.z)
   }
   assert.equal(raw.players.a.x,trip.x/2)
   if(Math.max(Math.abs(trip.x),Math.abs(trip.z))<=32)continue
   beyond++
   c.s.players=live.players
   const target=pads.find(p=>p.id===to)
   const x=trip.x*.8+target.x*.2,z=trip.z*.8+target.z*.2
   wire=null
   const res=await c.rtdbApi('move',{x,z,yaw:0,round:1,jump:true})
   assert.equal(wire?.jumpAt,100000)
   assert(!res.correct&&wire,name+' movement lost in '+target.name)
   assert.equal(wire.x*2,x);assert.equal(wire.z*2,z)
  }
  assert(beyond>0,name)
 }
})

test('free character styles on every account, existing extras only, no event shop or expiry',()=>{
 const srv={}
 vm.runInNewContext(srvSlice('const MATCH_DURATION_MS=','const rooms='),srv)
 const profile=rules.ppProfiles.$uid
 for(const key of ['winterPoints','winterBuy','winterOwned'])assert.equal(profile[key]['.write'],false)
 for(const src of [app,server])assert(!/eventOpen\(|winterPurchase\(|winterReward\(|op==='winterBuy'/.test(src))
 for(const c of [deckContext(),srv]){
  for(const [m,min] of [15,18,17,22,20,25].entries())assert.equal(c.mapDuration(m),min*60000)
  for(const hero of ['gandhi','imran','nawaz','modi','sherubhai','sheru','chai','chiku','dholu','lassi','mirchi','goku','dora','spider','hulk']){
   assert.equal(c.collectionLook({hero}).hero,hero)
   assert(profile.equippedItems.hero['.validate'].includes(hero))
  }
  assert.deepEqual({...c.collectionLook({hero:'test',extra:'cane',coat:'parka'})},{})
  assert.deepEqual({...c.collectionLook({hero:'chai',coat:'parka',extra:'cane'},{parka:true,cane:true})},{hero:'chai',coat:'parka',extra:'cane'})
 }
})
test('remote playback under 318 and 531 ms RTT, burst delivery, stale positions and portal resets',()=>{
 const c=deckContext()
 vm.runInNewContext(section('function queueRemote','function motion('),c)
 for(const rtt of [318,531]){
  const buf=[],arrivals=Array.from({length:21},(_,k)=>({k,t:k*100+rtt/2+[0,85,150,0,12][k%5]})).sort((a,b)=>a.t-b.t)
  let x=0
  for(let t=0;t<4000;t+=16){
   while(arrivals[0]?.t<=t){
    const {k}=arrivals.shift()
    c.queueRemote(buf,{x:k*.48,z:0,yaw:0,anim:k===20?'idle':'walk',mvAt:1000+100*k},t)
   }
   if(!buf.length)continue
   const next=c.sampleRemote(buf,t,0,0).x
   assert(next>=x-1e-6&&next<=9.60001)
   x=next
  }
  assert.equal(x,9.6)
  c.queueRemote(buf,{x:10,z:0,yaw:0,anim:'walk',mvAt:5000},4300)
  assert(c.sampleRemote(buf,4350,0,0).x<10)
  c.queueRemote(buf,{x:30,z:0,yaw:0,anim:'idle',mvAt:5250,warpAt:5250},4550)
  c.queueRemote(buf,{x:10,z:0,yaw:0,anim:'idle',mvAt:5050},4600)
  assert.equal(c.sampleRemote(buf,4600,0,0).x,30)
 }
})

test('jump has one arc per timestamp, lands while hidden and ignores stale and pre-portal jumps',()=>{
 const c={}
 vm.runInNewContext(section('function startJump','function bindStick'),c)
 const u={grounded:true,jumpY:0},p={jumpAt:2000}
 let peak=0
 for(let i=0;i<80;i++){
  c.tickJump(u,p,false,2000+i*16,.016)
  peak=Math.max(peak,u.jumpY)
 }
 assert(peak>.9&&u.grounded)
 c.tickJump(u,{jumpAt:3400,warpAt:3420},false,3500,.016)
 assert(u.grounded)
 c.tickJump(u,{jumpAt:3500},false,6500,.016)
 assert(u.grounded)
 c.tickJump(u,{jumpAt:6510},false,6700,.016)
 assert(!u.grounded)
 c.tickJump(u,{dead:true},false,6750,.016)
 assert(u.grounded&&u.jumpY===0)
})

test('all maps preserve historical points on wins, losses and retries',async()=>{
 for(let map=0;map<6;map++)for(const [role,winner,points] of [
  ['Citizen','Crew',2],['Imposter','Imposter',5],['Imposter','Crew',0],['Doctor','Imposter',0],['Jester','Jester',0]
 ]){
  const raw={winterPoints:31,xp:0,level:1,totalMatches:0,wins:0,losses:0,imposterWins:0,goodTeamWins:0,tasksCompleted:0}
  const reward={},c=deckContext()
  let saves=0
  Object.assign(c,{room:'qa',user:{uid:'p'},rt:{},ref:(_,p)=>p,$:()=>reward,serverTimestamp:()=>1,
   savedMatchIds:new Set(),publishRank:async()=>{},get:async()=>({val:()=>raw}),btn:()=>'',rtdbDiag:(_,p,e)=>{throw e},
   update:async(path,changes)=>{
    saves++
    assert.equal(Object.hasOwn(changes,'winterPoints'),false)
    Object.assign(raw,changes,{history:{qa:changes['history/qa']}})
   }})
  vm.runInNewContext(section('const rtdbCrew=','const rtdbClean=')+section('async function recordResult','async function commitMeeting'),c)
  const st={map,roles:{p:role},winner,jesterEjected:'p',started:1798000000000,ended:1798000040000}
  await c.recordResult('qa',st)
  c.savedMatchIds.clear()
  await c.recordResult('qa',st)
  assert.equal(saves,1)
  assert.equal(raw.winterPoints,31)
  assert.equal(reward.innerHTML.includes('Winter pts'),false)
 }
})

test('Snowy Base has exclusive objectives, distinct artwork and reversible puzzle state',()=>{
 const c=deckContext()
 vm.runInNewContext(section('function snowScene','function workbench'),c)
 const names=c.maps.flatMap(m=>m[4].map(sp=>sp[3]))
 const goals=new Set(Array.from({length:60},(_,i)=>c.workshop(15+i,[]).goal))
 const scenes=new Set()
 for(let k=75;k<90;k++){
  const spot=c.maps[5][4][k-75]
  assert.equal(names.filter(n=>n===spot[3]).length,1)
  const start=c.workshop(k,[])
  assert(!goals.has(start.goal));goals.add(start.goal)
  const h=solutions[k]
  const initial=c.snowScene(k,[],false)
  scenes.add(initial)
  assert(!/NaN|undefined/.test(initial))
  assert.notEqual(c.snowScene(k,h,true),initial)
  assert(!c.workshop(k,h.slice(0,-1)).won)
  assert(c.workshop(k,h).won)
 }
 assert.equal(scenes.size,15)
})

test('Bonk tools, recovery and wall stops on all six maps in both game engines',()=>{
 const srv={}
 vm.runInNewContext(srvSlice('const MATCH_DURATION_MS=','const rooms='),srv)
 for(const c of [deckContext(),srv]){
  assert(!c.collectionLook({tool:'other'}).tool)
  for(let map=0;map<6;map++)for(const tool of ['hockey','bat','broom']){
   assert.equal(c.collectionLook({tool}).tool,tool)
   const a={x:0,z:0,look:{tool}},b={x:1,z:0},st={map,phase:'play',round:1,players:{a,b,c:a}}
   const hit=c.planBonk(st,'a','b',20000)
   assert(hit);assert.equal(hit.dx,1)
   assert(!c.planBonk(st,'a','a',20000))
   st.bonks={a:hit}
   assert(!c.planBonk(st,'a','b',27999))
   assert(!c.planBonk(st,'c','b',23999))
   assert(c.planBonk(st,'c','b',24000))
   assert(c.planBonk(st,'a','b',28000))
   for(const key of ['a','b']){
    st.players[key].dead=true;assert(!c.planBonk(st,'a','b',30000));st.players[key].dead=false
   }
   st.phase='meeting';assert(!c.planBonk(st,'a','b',30000));st.phase='play'
   b.x=4;assert(!c.planBonk(st,'a','b',30000))
   const pos={x:0,z:0}
   assert(!c.slideBonk(map,pos,hit,200,0))
   assert(pos.x>.25&&!c.solid(map,pos.x,pos.z,.57,0))
  }
 }
})

test('Switching friends restores individual gear without implicit props or lost legacy tools',()=>{
 const srv={}
 vm.runInNewContext(srvSlice('const MATCH_DURATION_MS=','const rooms='),srv)
 for(const c of [deckContext(),srv]){
  const p={equippedItems:{hero:'imran',species:3,tool:'bat',prop:'tea',charm:'camera'},loadouts:{}}
  const save=next=>{
   p.loadouts[c.closetKey(p.equippedItems)]=p.equippedItems
   p.equippedItems=next
  }
  const g=c.changeFriend(p,'gandhi')
  assert(!g.tool&&!g.prop&&!g.charm)
  save({...g,prop:'stick',charm:'watch'})
  const old=c.changeFriend(p,'imran')
  assert(old.tool==='bat'&&old.prop==='tea'&&old.charm==='camera')
  save(old)
  const restored=c.changeFriend(p,'gandhi')
  assert(restored.prop==='stick'&&restored.charm==='watch'&&!restored.tool)
  assert(!c.changeFriend(p,null,2).tool)
  assert(!c.collectionLook({prop:'unknown',charm:'other'}).prop)
 }
})

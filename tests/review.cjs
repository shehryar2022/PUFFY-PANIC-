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
 vm.runInNewContext(section('const MATCH_DURATION_MS=','const colors=')+section('const dist=','import * as T')+';this.maps=maps',c)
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
   savedMatchIds:new Set(),MISSIONS_PER_PLAYER:4,publishRank:async()=>{},
   rtdbDiag:(_a,_b,e)=>{throw e},get:async()=>({val:()=>raw}),
   update:async(path,changes)=>{
    assert.equal(path,'ppProfiles/abc')
    writes++
    Object.assign(raw,changes,{history:{id:changes['history/id']}})
   }}
  vm.runInNewContext(section('const rtdbCrew=','const rtdbClean=')+section('async function recordResult','async function commitMeeting'),c)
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

test('Firebase-direct start deals 4 unique non-repeating missions per player, one Imposter, and 10m timer',async()=>{
 const maps=deckContext().maps
 for(const n of [2,3,4,5,6]){
  const players=Object.fromEntries(Array.from({length:n},(_,i)=>['p'+i,{ready:true,connected:true}]))
  const writes=[]
  const c={auth:null,user:{uid:'p0'},rtdbProviderOf:()=> 'anonymous',clock:()=>1000,s:{players,map:0,host:'p0',phase:'lobby',jester:true},room:'id',rt:{},ref:(_,p)=>p,update:async(_p,obj)=>writes.push(obj),maps,rtdbRoster:s=>Object.keys(s.players),rtdbDiag:(_a,_b,e)=>e.message}
  vm.runInNewContext(section('const MATCH_DURATION_MS=','const maps=')+section('function dealMissions','function buildChallenge')+section('const rtdbCrew=','const rtdbClean=')+section('function rtdbSpawn','async function rtdbFinishMatch')+section('async function rtdbApi','async function ensureFirebaseAuth'),c)
  if(n<3||n>5){await assert.rejects(c.rtdbApi('start'),/Everyone/);continue}
  await c.rtdbApi('start')
  assert.equal(writes.length,1)
  assert.equal(writes[0]['live/phase'],'play')
  assert.equal(writes[0]['live/matchRemaining'],600000)
  assert.equal(writes[0]['live/playResumedAt'],1000)
  const roles=Object.keys(players).map(uid=>writes[0]['secrets/'+uid].role)
  assert.equal(roles.filter(x=>x==='Imposter').length,1)
  assert.equal(roles.includes('Jester'),n===5)
  const seen=new Set()
  for(const uid of Object.keys(players)){
   const ms=writes[0]['secrets/'+uid].missions
   assert.equal(ms.length,4)
   for(const id of ms){assert(!seen.has(id),'Duplicate mission '+id);seen.add(id)}
  }
  assert.equal(seen.size,n*4)
 }
})

test('all 5 maps have genuinely distinct layouts/sizes and all 100 missions are reachable from spawn',()=>{
 const c=deckContext()
 const srv={}
 vm.runInNewContext(srvSlice('const MATCH_DURATION_MS=','const rooms=')+';this.maps=maps',srv)
 assert.equal(c.maps.length,5)
 assert.equal(srv.maps.length,5)
 const sizeSet=new Set(c.maps.map(m=>`${m[2]}x${m[3]}`))
 assert.equal(sizeSet.size,5,'All 5 maps must have distinct dimensions')
 const ship=c.maps[3][6]
 assert(ship.voids&&ship.voids.length>0,'Luxury Cruise Ship has exterior ocean hull voids')
 for(const [vx1,vz1,vx2,vz2] of ship.voids)assert.equal(c.solid(3,(vx1+vx2)/2,(vz1+vz2)/2),true)
 for(const [m,[name,,w,h,spots,walls,meta]] of c.maps.entries()){
  assert.equal(spots.length,20,name+' should define 20 unique mission spots')
  const plain=v=>JSON.parse(JSON.stringify(v))
  assert.deepEqual(plain(spots),plain(srv.maps[m][4]),name+' mission spots match between client and server')
  assert.deepEqual(plain(walls),plain(srv.maps[m][5]),name+' walls match between client and server')
  assert.deepEqual(plain(meta.obstacles),plain(srv.maps[m][6].obstacles),name+' obstacles match between client and server')
  const queue=[[0,0]],visited=new Set(),available=new Set()
  for(const [x,z] of queue){
   if(Math.abs(x)>w||Math.abs(z)>h||visited.has(x+','+z)||c.solid(m,x,z))continue
   visited.add(x+','+z)
   queue.push([x+.5,z],[x-.5,z],[x,z+.5],[x,z-.5])
   const i=spots.findIndex(([,a,b])=>Math.hypot(x-a,z-b)<3.0)
   if(i>=0)available.add(i)
  }
  spots.forEach(([label,x,z,title,kind,destIdx],i)=>{
   assert(available.has(i),name+' inaccessible: '+label)
   assert(walls.every(([a,b,u,v])=>Math.abs(x-a)>=u/2+0.6||Math.abs(z-b)>=v/2+0.6),name+' wall overlap: '+label)
   if(kind===3)assert(Number.isInteger(destIdx)&&destIdx>=0&&destIdx<20&&destIdx!==i,name+' delivery target valid: '+label)
  })
 }
})

test('strict voting ignores skip/self-votes, rejects ties cleanly, and ejects unique leader',()=>{
 const c={},srv={}
 vm.runInNewContext(section('function voteTarget','const colors='),c)
 vm.runInNewContext(srvSlice('function voteTarget','const maps='),srv)
 const alive=['a','b','c']
 const plain=v=>JSON.parse(JSON.stringify(v))
 for(const engine of [c,srv]){
  assert.deepEqual(plain(engine.voteTarget(alive,{a:'b',b:'c',c:'b',dead:'c'})),{outcome:'ejected',ejected:'b',counts:{b:2,c:1},totalVotes:3})
  assert.deepEqual(plain(engine.voteTarget(alive,{a:'b',b:'a'})),{outcome:'tie',ejected:null,counts:{b:1,a:1},totalVotes:2})
  assert.deepEqual(plain(engine.voteTarget(alive,{a:'a',b:'skip',dead:'c'})),{outcome:'no_votes',ejected:null,counts:{},totalVotes:0})
  assert.deepEqual(plain(engine.voteTarget(alive,{})),{outcome:'no_votes',ejected:null,counts:{},totalVotes:0})
 }
})

test('individual mission progression never leaks between players and dead ghosts do not block Crew victory',async()=>{
 const maps=deckContext().maps
 const scenarios=[
  ['iab',{'a':[0,1,2,3],'b':[]},null],            // Player A finished all 4, B finished 0 -> game keeps going!
  ['iab',{'a':[0,1,2,3],'b':[4,5,6,7]},'Crew'],    // Both living crew finished their own 4 -> Crew win
  ['ia', {'a':[0,1,2,3],'b':[]},'Crew'],           // B died before finishing, living A finished -> Crew win
  ['i',  {'a':[0,1,2,3],'b':[]},'Imposter'],       // Last player standing -> Imposter win
  ['ab', {'a':[],'b':[]},'Crew'],                  // Imposter removed -> Crew win
 ]
 for(const [living,doneBy,winner] of scenarios){
  const players={},a={}
  const missions={i:[8,9,10,11],a:[0,1,2,3],b:[4,5,6,7]}
  const doneKeys={}
  for(const uid of 'iab'){
   players[uid]={dead:!living.includes(uid)}
   const done=doneBy[uid]||[]
   a[uid]={role:uid==='i'?'Imposter':'Citizen',missions:missions[uid],done}
   for(const mId of done)doneKeys[uid+'_'+mId]=true
  }
  const s={phase:'play',players,map:0,host:'host',round:1,total:8,progress:Object.keys(doneKeys).length,doneKeys}
  const c={s,room:'id',user:{uid:'host'},maps,crew:x=>x.role!=='Imposter',update:async()=>{},rt:{},ref:(_,path)=>path,get:async path=>({exists:()=>true,val:()=>a[path.split('/').at(-1)]}),
   rtdbFinishMatch:async(_id,_s,w)=>c.direct=w,finish:(_r,w)=>c.local=w,direct:null,local:null}
  vm.runInNewContext(section('const rtdbCrew=','const rtdbClean=')+section('const rtdbRoster=','function firebaseAuthErrorMessage')+section('async function rtdbVictory','async function recordResult')+srvSlice('const roster=','function publish(')+srvSlice('function crewMissionStats(','function finish('),c)
  await c.rtdbVictory('id',s)
  c.victory({a,s})
  assert.equal(c.direct,winner)
  assert.equal(c.local,winner)
 }
})

test('direct host commits 4-stage discussion transition and pauses 10-minute timer on alarm/report',async()=>{
 const players={a:{x:0,z:0},b:{x:1,z:1},c:{x:2,z:1}}
 const s={map:0,host:'a',phase:'play',round:1,players,alarm:10,total:8,progress:0,matchRemaining:600000,playResumedAt:20000}
 const state={live:s,votes:{a:'b'},chat:{msg:'Hello'},'secrets/a':{role:'Imposter',next:0},'secrets/b':{role:'Citizen',shield:0}}
 const writes=[],errors=[]
 const c={rt:{},room:'id',user:{uid:'a'},s,updateBlocked:false,clock:()=>50000,
  ref:(_,path)=>path,clearLine:()=>true,inSight:()=>true,dist:(p,q)=>Math.hypot(p.x-q.x,p.z-q.z),
  rtdbEventsSeen:new Set(),rtdbEventsCache:new Map(),rtdbRoster:st=>Object.keys(st.players),rtdbAlive:st=>Object.keys(players).filter(k=>!st.players[k].dead),
  get:async path=>{
   const data=state[path.slice('ppLive/id/'.length)]
   return {val:()=>data,forEach:fn=>Object.keys(data||{}).forEach(key=>fn({key}))}
  },
  update:async(path,patch)=>{
   assert.equal(path,'ppLive/id')
   if('events/rejected' in patch)throw Error('PERMISSION_DENIED')
   writes.push(patch)
  },
  toast:()=>{},rtdbDiag:(op,path,error)=>errors.push([op,path,error.message])}
 vm.runInNewContext(section('const MATCH_DURATION_MS=','function makeMap(')+section('async function commitMeeting','const eventExpired')+section('const eventExpired','async function rtdbHousekeep'),c)
 const send=(id,op,u,target)=>c.processRtdbEvent('id',id,{op,u,target,round:1,ts:50000})
 await Promise.all([send('one','kill','a','b'),send('one','kill','a','b')])
 assert.deepEqual(errors,[])
 assert.equal(writes.length,1)
 assert.equal(writes[0]['live/players/b/dead'],true)
 assert.equal(writes[0]['events/one'],null)
 players.b.dead=true
 s.bodies={b:{x:1,z:1}}
 await send('two','report','c','b')
 assert.equal(writes[1]['live/phase'],'meeting')
 assert.equal(writes[1]['live/meetPhase'],'discussion')
 assert.equal(writes[1]['live/playResumedAt'],null)
 assert.equal(writes[1]['live/matchRemaining'],570000)
 assert.equal(writes[1]['chat/msg'],null)
 assert.equal(writes[1]['votes/a'],null)
 assert(!('chat' in writes[1]||'votes' in writes[1]))
 await send('rejected','alarm','c')
 assert.equal(writes.length,2)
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
  players.p1={x:destSpot[1],z:destSpot[2],dead:false}
  const stg1=await action('p1','begin',{i:delIdx})
  const seq1=stg1.sequence||stg1.seq
  assert.equal(stg1.stage,1)
  time+=2600
  await action('p1','task',{i:delIdx,answer:{seq:seq1}})
  assert.equal(s.progress,1)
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


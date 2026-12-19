// PUFFY PANIC | run a single authority process behind HTTPS.
'use strict'
const http=require('node:http'),fs=require('node:fs'),{randomInt,randomUUID}=require('node:crypto')
const projectId=process.env.FIREBASE_PROJECT_ID||'puffy-panic',databaseURL=(process.env.DATABASE_URL||'').trim().replace(/\/+$/,'')
const hasFirebaseUrl=/^https:\/\/[\w-]+(\.[\w-]+)?\.(firebaseio\.com|firebasedatabase\.app)$/.test(databaseURL)
const useFirebase=hasFirebaseUrl&&Boolean(process.env.GOOGLE_APPLICATION_CREDENTIALS||process.env.USE_FIREBASE_ADMIN==='1')
const firebaseConfig=useFirebase&&process.env.FIREBASE_API_KEY?{
 apiKey:process.env.FIREBASE_API_KEY,
 authDomain:process.env.FIREBASE_AUTH_DOMAIN||projectId+'.firebaseapp.com',
 projectId,
 storageBucket:process.env.FIREBASE_STORAGE_BUCKET||projectId+'.firebasestorage.app',
 messagingSenderId:process.env.FIREBASE_MESSAGING_SENDER_ID||'',
 appId:process.env.FIREBASE_APP_ID||'',
 ...(process.env.FIREBASE_MEASUREMENT_ID?{measurementId:process.env.FIREBASE_MEASUREMENT_ID}:{})
}:null
const clone=v=>v===undefined?null:JSON.parse(JSON.stringify(v))
const localTokens=new Map(),localUsers=new Map(),profileSubs=new Map(),roomSubs=new Map()
const emitProfile=(uid,data)=>{
 const set=profileSubs.get(uid);if(!set)return
 const payload=`event: profile\ndata: ${JSON.stringify(data??null)}\n\n`
 for(const res of set)try{res.write(payload)}catch{}
}
const emitRoom=(roomId,kind,data)=>{
 const set=roomSubs.get(roomId);if(!set)return
 const payload=`event: ${kind}\ndata: ${JSON.stringify(data??null)}\n\n`
 for(const res of set)try{res.write(payload)}catch{}
}
function createLocalFirebase(){
 const store=new Map()
 const rtData={}
 const getPath=(root,p)=>{
  const parts=String(p||'').split('/').filter(Boolean)
  let cur=root
  for(const k of parts){if(cur==null||typeof cur!=='object')return undefined;cur=cur[k]}
  return cur
 }
 const setPath=(root,p,val)=>{
  const parts=String(p||'').split('/').filter(Boolean)
  if(!parts.length)return
  let cur=root
  for(let i=0;i<parts.length-1;i++){
   const k=parts[i]
   if(cur[k]==null||typeof cur[k]!=='object'){if(val===null||val===undefined)return;cur[k]={}}
   cur=cur[k]
  }
  const last=parts[parts.length-1]
  if(val===null||val===undefined)delete cur[last]
  else cur[last]=clone(val)
 }
 const docRef=key=>({
  key,
  async get(){const d=store.get(key);return {exists:d!==undefined,data:()=>clone(d)}},
  async set(data){store.set(key,clone(data));const m=key.match(/^ppPlayers\/([^/]+)$/);if(m)emitProfile(m[1],store.get(key))},
  async create(data){if(store.has(key))throw Error('Already exists');store.set(key,clone(data));const m=key.match(/^ppPlayers\/([^/]+)$/);if(m)emitProfile(m[1],store.get(key))},
  async update(patch){const cur=store.get(key)||{};const next={...cur,...clone(patch)};store.set(key,next);const m=key.match(/^ppPlayers\/([^/]+)$/);if(m)emitProfile(m[1],next)},
  collection:sub=>collRef(key+'/'+sub)
 })
 const collRef=prefix=>({
  doc:id=>docRef(prefix+'/'+id),
  list:()=>[...store.entries()].filter(([k])=>k.startsWith(prefix+'/')&&!k.slice(prefix.length+1).includes('/')).map(([,v])=>clone(v))
 })
 const notifyRt=basePath=>{
  const m=basePath.match(/^ppLive\/([^/]+)/)
  if(!m)return
  const id=m[1],node=getPath(rtData,'ppLive/'+id)
  emitRoom(id,'live',node?.live??null)
  emitRoom(id,'online',node?.online??{})
 }
 const makeRtRef=p=>({
  child:sub=>makeRtRef(p?p+'/'+sub:sub),
  async update(patch){
   for(const [k,v] of Object.entries(patch||{}))setPath(rtData,p?p+'/'+k:k,v)
   notifyRt(p)
  },
  async set(val){setPath(rtData,p,val);notifyRt(p)},
  async remove(){setPath(rtData,p,null);notifyRt(p)},
  on(event,cb){
   if(p==='.info/connected'&&event==='value')setImmediate(()=>cb({val:()=>true}))
  },
  onDisconnect(){return {remove:async()=>{},cancel:async()=>{}}}
 })
 const localDb={
  collection:name=>collRef(name),
  async runTransaction(fn){
   const tx={
    get:ref=>ref.get(),
    getAll:(...refs)=>Promise.all(refs.map(r=>r.get())),
    create:(ref,data)=>ref.create(data),
    update:(ref,patch)=>ref.update(patch)
   }
   return fn(tx)
  }
 }
 const localRt={
  ref:(p='')=>makeRtRef(p),
  getNode:p=>clone(getPath(rtData,p))
 }
 const localAuth={
  async verifyIdToken(token){
   const u=localTokens.get(token)
   if(!u||Date.now()-u.at>86400000){localTokens.delete(token);throw Error('Invalid token')}
   u.at=Date.now()
   return {uid:u.uid,name:u.name,firebase:{sign_in_provider:u.provider}}
  }
 }
 return {auth:()=>localAuth,firestore:()=>localDb,database:()=>localRt}
}
let admin
if(useFirebase){
 admin=require('firebase-admin')
 admin.initializeApp({projectId,databaseURL})
}else{
 console.log('Puffy Panic running in local in-memory mode (no DATABASE_URL/credentials configured)')
 admin=createLocalFirebase()
}
const db=admin.firestore(),rt=admin.database(),profiles=db.collection('ppPlayers'),metadata=db.collection('ppRooms')
const html=fs.readFileSync(__dirname+'/index.html')
const worker=html.toString().split('id="worker">')[1]?.split('</script>')[0]||''
const maps=[
 ['Space Station','#72e9ff',16,14,[
 ['Reactor',0,-11,'Restart core'],['Medical',-12,-8,'Scan vitals'],['Security',12,-8,'Decrypt footage'],['Electrical',-12,9,'Route power'],['Oxygen Control',12,9,'Balance oxygen']],
 [[-6,-10,1,8],[6,-10,1,8],[-11,0,10,1],[11,0,10,1],[-5,10,1,8],[5,10,1,8],[0,7,4,1]]],
 ['Haunted Mansion','#fcb1da',15,15,[
 ['Library',-11,-11,'Sort volumes'],['Basement',-11,11,'Light candles'],['Bedrooms',11,-11,'Seal nightmares'],['Kitchen',11,11,'Mix potion'],['Secret Laboratory',0,-10,'Decode runes']],
 [[-6,-11,1,8],[6,-11,1,8],[0,-5,6,1],[-12,-2,6,1],[12,-2,6,1],[-7,6,1,7],[7,6,1,7],[-12,5,6,1],[12,5,6,1],[0,10,6,2]]],
 ['Secret Laboratory','#66ffd2',18,12,[
 ['Chemical Lab',-14,-8,'Blend reagents'],['Specimen Room',-7,8,'Stabilize pods'],['Medical',0,-9,'Read pulse'],['Generator',14,-8,'Charge coils'],['Computer Lab',12,8,'Patch system']],
 [[-10,-8,1,8],[9,-8,1,8],[-14,2,8,1],[14,2,8,1],[2,7,1,10],[-3,-5,1,4],[4,-5,1,4],[-10,6,1,4]]],
 ['Luxury Cruise Ship','#ffd36c',12,21,[
 ['Passenger Deck',-8,-8,'Check tickets'],['Kitchen',8,-8,'Plate dessert'],['Swimming Pool',-8,8,'Clean filter'],['Engine Room',0,18,'Prime turbines'],['Control Bridge',0,-18,'Plot course']],
 [[-8,-13,8,1],[8,-13,8,1],[-4,-7,1,6],[4,-7,1,6],[-8,13,8,1],[8,13,8,1],[3,7,8,6]]],
 ['Toy Factory','#ff9d79',19,14,[
 ['Production Floor',-15,-10,'Assemble toys'],['Packaging',0,-10,'Wrap gifts'],['Conveyor Room',15,-10,'Sync belt'],['Workshop',-15,10,'Tune robots'],['Control Centre',0,10,'Boot console'],['Storage',15,10,'Sort crates']],
 [[-8,-10,2,8],[8,-10,2,8],[-8,10,2,8],[8,10,2,8],[-14,0,10,2],[14,0,10,2],[0,-6,7,1],[0,6,7,1]]]
];
const colors=['#ff98bb','#97cfff','#a5efc5','#ffe080','#c2a3ff','#ff956f','#f7f4ff','#88e3ea'];
const closet={species:['Bun','Kit','Pup','Axolotl','Bear'],color:colors,pattern:['Plain','Snow bib','Freckles','Tiger'],eyes:['Midnight','Ocean','Emerald','Dreamy'],face:['Smile','Mischief','Surprise','Fangs'],hat:['None','Sprout','Crown','Party','Halo'],glasses:['None','Round','Shades','Stardust'],accessory:['None','Scarf','Bow tie','Pearls','Headphones'],outfit:['None','Sailor','Explorer','Superhero','Royal']};
const basic=Object.fromEntries(Object.keys(closet).map(k=>[k,0]));
function need(k,i){return ['hat','glasses','accessory','outfit'].includes(k)&&i>=3?i-1:1}
const dist=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
function solid(m,x,z,pad=.57){
 let [,,w,h,s,b]=maps[m];
 return Math.abs(x)>w-pad||Math.abs(z)>h-pad||b.some(([a,c,u,v])=>Math.abs(x-a)<u/2+pad&&Math.abs(z-c)<v/2+pad)||s.some(([,a,c])=>Math.hypot(x-a,z-c)<1.05+pad)
}
function clearLine(m,a,b,pad=.57){
 let n=Math.max(1,Math.ceil(dist(a,b)*6));
 for(let i=1;i<=n;i++)if(solid(m,a.x+(b.x-a.x)*i/n,a.z+(b.z-a.z)*i/n,pad))return false;
 return true
}
function clearMove(m,a,b){
 if(clearLine(m,a,b,.555))return true
 if(clearLine(m,a,{x:b.x,z:a.z},.555)&&clearLine(m,{x:b.x,z:a.z},b,.555))return true
 if(clearLine(m,a,{x:a.x,z:b.z},.555)&&clearLine(m,{x:a.x,z:b.z},b,.555))return true
 return false
}
const rooms=new Map(),members=new Map(),sessions=new Map(),now=Date.now
const check=(v,msg='Action unavailable')=>{if(!v)throw Object.assign(Error(msg),{expected:true})}
const clean=s=>String(s||'').replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g,'').trim()
function validateName(raw){
 check(typeof raw==='string','Enter a valid player name')
 const name=raw.replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g,'').trim().replace(/\s+/g,' ')
 check(name.length>=3,'Name must be at least 3 characters')
 check(name.length<=16,'Name must be 16 characters or fewer')
 check(/^[A-Za-z0-9 ]+$/.test(name),'Use letters, numbers, and spaces only')
 return name
}
const log=e=>console.error('Firebase operation:',e.code||e.message)
async function login(user){
 const {uid,firebase:{sign_in_provider:provider}}=user,ref=profiles.doc(uid)
 check(!sessions.has(uid)||now()-sessions.get(uid).login>250,'Please reconnect in a moment')
 const profile=await db.runTransaction(async tx=>{
  let snap=await tx.get(ref)
  if(snap.exists){
   const p=snap.data()
   check(p.uid===uid&&p.provider===provider,'Account type mismatch. Sign out and use a separate account.')
   tx.update(ref,{lastLoginAt:now()})
   return p
  }
  const guest=provider==='anonymous'
  const p={uid,provider,accountType:guest?'Guest':'Google',displayName:guest?'Puff '+randomInt(1000,10000):clean(user.name).slice(0,16)||'Cloud friend',nameSet:false,createdAt:now(),lastLoginAt:now(),level:1,xp:0,totalMatches:0,wins:0,losses:0,imposterWins:0,goodTeamWins:0,tasksCompleted:0,achievements:[],equippedItems:{...basic,color:randomInt(colors.length),species:randomInt(5)},cosmetics:unlocks(1)}
  tx.create(ref,p);return p
 })
 sessions.set(uid,{profile,seen:now(),login:now(),requests:[],lastAction:0})
 return {room:members.get(uid)?.id||null}
}
function unlocks(level){return Object.fromEntries(Object.entries(closet).map(([k,v])=>[k,v.map((_,i)=>i).filter(i=>need(k,i)<=level)]))}
function outfit(o,p){
 check(o&&typeof o==='object'&&Object.keys(o).length===Object.keys(closet).length)
 for(let k in closet)check(Number.isInteger(o[k])&&p.cosmetics[k].includes(o[k]),'Item locked')
 return Object.fromEntries(Object.keys(closet).map(k=>[k,o[k]]))
}
const roster=r=>Object.keys(r.s.players),alive=r=>roster(r).filter(u=>!r.s.players[u].dead),active=r=>roster(r).filter(u=>r.s.players[u].connected&&!r.a[u].left)
function publish(r,meta=false){
 if(rooms.get(r.s.code)!==r)return
 const patch={'live':r.s,'access':Object.fromEntries(roster(r).filter(u=>!r.a[u].left).map(u=>[u,r.a[u].provider]))}
 for(const u of r.retired)patch['online/'+u]=null
 r.retired.clear()
 const seq=++r.seq
 r.pending=r.ref.update(patch).catch(e=>{log(e);if(r.seq===seq)r.retry=true;throw e})
 r.pending.catch(()=>{})
 if(meta){
  let record={code:r.s.code,phase:r.s.phase,map:r.s.map,public:r.s.public,count:roster(r).length,updatedAt:now()}
  r.meta=r.meta.then(()=>metadata.doc(r.id).set(record)).catch(log)
 }
}
function create(pub,map){
 let code=''
 do{code=Array.from({length:6},()=>'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[randomInt(32)]).join('')}while(rooms.has(code))
 const id=randomUUID(),ref=rt.ref('ppLive/'+id)
 const r={s:{code,phase:'lobby',public:pub,map,players:{},jester:false},id,ref,a:{},retired:new Set(),meta:Promise.resolve(),seq:0,born:now()}
 rooms.set(code,r)
 ref.onDisconnect().remove().catch(log)
 return r
}
function add(r,p){
 const s=r.s,u=p.uid
 check(!members.has(u)&&s.phase==='lobby'&&roster(r).length<5,'Room full or already started')
 s.players[u]={name:p.displayName,look:p.equippedItems,ready:false,connected:true,dead:false,x:0,z:0,yaw:0,anim:'idle'}
 r.a[u]={provider:p.provider,last:now()};members.set(u,r)
 if(!s.host)s.host=u
 publish(r,true)
}
function closeRoom(r){
 r.dirty?.clear()
 rooms.delete(r.s.code)
 for(const u of roster(r))if(members.get(u)===r)members.delete(u)
 r.ref.remove().then(()=>r.ref.onDisconnect().cancel()).catch(log)
 r.meta.then(()=>metadata.doc(r.id).update({phase:'closed',updatedAt:now()})).catch(log)
}
function leave(r,u){
 const s=r.s,a=r.a[u],p=s.players[u]
 if(!a||!p||a.left)return
 if(members.get(u)===r)members.delete(u)
 a.left=true;r.retired.add(u);r.dirty?.delete(u);p.connected=false
 if(s.phase==='lobby'){delete s.players[u];delete r.a[u]}
 else if(s.phase!=='end'){
  p.dead=true;if(s.bodies)delete s.bodies[u];if(s.voted)delete s.voted[u];if(r.votes)delete r.votes[u]
  if(crew(a))s.total-=maps[s.map][4].length-a.done.length
 }
 if(!roster(r).some(v=>!r.a[v].left))return closeRoom(r)
 if(s.host===u)s.host=active(r)[0]||roster(r).find(v=>!r.a[v].left)
 victory(r)
 if(s.phase==='meeting'){const live=alive(r);if(live.length&&live.every(v=>s.voted?.[v]))return resolve(r)}
 publish(r,true)
}
const crew=a=>!['Imposter','Jester'].includes(a.role)
function start(r){
 const s=r.s,us=roster(r),n=us.length
 check(n>=3&&n<=5&&us.every(u=>s.players[u].ready&&s.players[u].connected),'Everyone must be ready • 3–5 players')
 const roles=['Imposter','Doctor','Citizen','Reviver',s.jester?'Jester':'Citizen'].slice(0,n)
 Object.assign(s,{phase:'play',total:0,progress:0,started:now(),bodies:{},voted:{},chat:[],dark:0,event:'',alarm:now()+12000,round:1})
 r.votes={};r.dirty?.clear()
 us.forEach((u,i)=>{
  const a=r.a[u],role=roles.splice(randomInt(roles.length),1)[0]
  Object.assign(a,{role,done:[],calls:1,next:now()+12000,sabotage:now()+15000,shield:0,revived:false})
  if(crew(a))s.total+=maps[s.map][4].length
  spawn(r,u,i)
 })
 publish(r,true)
}
function spawn(r,u,i){
 const t=i*2*Math.PI/roster(r).length
 Object.assign(r.s.players[u],{x:1.35*Math.sin(t),z:1.35*Math.cos(t),yaw:t,anim:'idle',mvAt:now()})
 Object.assign(r.a[u],{moving:now(),credit:.65,challenge:null})
}
function secret(r,u){
 const {role,done,next,sabotage,calls,revived,shield}=r.a[u]
 return {role,done,next,sabotage,calls,revived,shield}
}
function victory(r){
 const s=r.s
 if(!['play','meeting'].includes(s.phase))return
 const us=alive(r),bad=us.filter(v=>r.a[v].role==='Imposter')
 if(!bad.length)return finish(r,'Crew','Imposter removed')
 if(s.total>0&&s.progress>=s.total)return finish(r,'Crew','All missions complete')
 if(us.length<=2)return finish(r,'Imposter','Imposter reached parity')
}
function finish(r,winner,reason){
 const s=r.s
 if(s.phase==='end')return
 const us=roster(r)
 Object.assign(s,{phase:'end',winner,reason,ended:now(),roles:Object.fromEntries(us.map(u=>[u,r.a[u].role])),awards:{},saved:false})
 const records={}
 for(const u of us){
  const a=r.a[u],won=!a.left&&(winner==='Crew'?crew(a):a.role===winner),tasks=crew(a)?a.done.length:0
  const xp=a.left?0:20+tasks*5+(won?40:0)
  records[u]={at:s.ended,role:a.role,map:s.map,won,winner,xp,tasks,abandoned:!!a.left}
  s.awards[u]=xp
 }
 r.dirty?.clear()
 publish(r,true)
 const save=async()=>{
  try{
   const updates=await db.runTransaction(async tx=>{
    const refs=us.map(u=>profiles.doc(u)),hist=refs.map(f=>f.collection('history').doc(r.id))
    const hsnaps=await tx.getAll(...hist)
    if(hsnaps.some(hs=>hs.exists))return []
    const snaps=await tx.getAll(...refs)
    return snaps.map((snap,i)=>{
     if(!snap.exists)return null
     const u=us[i],p=snap.data(),h=records[u],xp=(p.xp||0)+h.xp,level=1+Math.floor(xp/100)
     const delta={xp,level,cosmetics:unlocks(level),totalMatches:(p.totalMatches||0)+1,wins:(p.wins||0)+Number(h.won),losses:(p.losses||0)+Number(!h.won),tasksCompleted:(p.tasksCompleted||0)+h.tasks,imposterWins:(p.imposterWins||0)+Number(h.won&&winner==='Imposter'),goodTeamWins:(p.goodTeamWins||0)+Number(h.won&&winner==='Crew'),achievements:[...new Set([...(p.achievements||[]),'First flight',...(h.won?['Winner']:[]),...(h.tasks>=5?['All systems go']:[])])]}
     tx.update(refs[i],delta);tx.create(hist[i],h);return [u,delta]
    }).filter(Boolean)
   })
   for(const [u,d] of updates)if(sessions.has(u))Object.assign(sessions.get(u).profile,d)
   s.saved=true;if(rooms.get(s.code)===r)publish(r)
  }catch(e){log(e);if(rooms.get(s.code)===r)setTimeout(save,5000).unref()}
 }
 save()
}
function meet(r,u,body){
 const s=r.s
 Object.assign(s,{phase:'meeting',caller:u,reported:body||'',until:now()+45000,dark:0,voted:{},chat:[],bodies:{}})
 r.votes={};r.dirty?.clear()
 for(const v of roster(r))r.a[v].challenge=null
}
function resolve(r){
 const s=r.s,live=alive(r)
 if(!live.length){victory(r);publish(r);return}
 const tally=new Map()
 for(const v of live){
  const target=r.votes[v]||'skip'
  tally.set(target,(tally.get(target)||0)+1)
 }
 const entries=[...tally.entries()].sort((a,b)=>b[1]-a[1])
 const [top,count]=entries[0],second=entries[1]
 const eject=top!=='skip'&&count!==second?.[1]&&live.includes(top)
 s.event=eject?s.players[top].name+' was voted out':'No one was voted out'
 s.eventAt=now()
 if(eject){s.players[top].dead=true;if(r.a[top].role==='Jester')return finish(r,'Jester','Voted out')}
 s.phase='play';s.round++;s.alarm=now()+20000;s.chat=[];s.voted={};r.dirty?.clear()
 roster(r).forEach((u,i)=>{spawn(r,u,i);r.a[u].next=Math.max(r.a[u].next,now()+10000)})
 victory(r);publish(r)
}
function game(r,u,b){
 const s=r.s,a=r.a[u],p=s.players[u],t=now(),{op,target,i}=b
 const near=(q,d)=>q&&dist(p,q)<=d&&clearLine(s.map,p,q,0)
 if(op==='self')return secret(r,u)
 if(s.phase==='lobby'){
  if(op!=='start'){check(t-(a.edit||0)>300,'Slow down');a.edit=t}
  if(op==='ready')p.ready=!p.ready
  else{
   check(s.host===u,'Only the host can do that')
   if(op==='start'){start(r);return}
   check(op==='config'&&Number.isInteger(i)&&maps[i]&&typeof b.jester==='boolean')
   s.map=i;s.jester=b.jester
   for(const k of roster(r))s.players[k].ready=false
  }
  publish(r,op==='config');return
 }
 if(s.phase==='meeting'){
  check(!p.dead&&t<s.until)
  if(op==='chat'){
   const msg=clean(b.msg)
   check(msg.length>0&&msg.length<=150&&t-(a.chat||0)>800,'Check message length or slow down')
   a.chat=t;s.chat.push({u,msg});if(s.chat.length>36)s.chat.shift()
  }else{
   check(op==='vote'&&!s.voted[u]&&(target==='skip'||alive(r).includes(target)),'Invalid vote')
   r.votes[u]=target;s.voted[u]=true
   if(alive(r).every(v=>s.voted[v]))return resolve(r)
  }
  publish(r);return
 }
 check(s.phase==='play'&&b.round===s.round,'Round changed')
 if(op==='move'){
  const {x,z,yaw}=b,d=dist(p,b),budget=Math.min(2.6,a.credit+(t-a.moving)*.0056)
  if(![x,z,yaw].every(Number.isFinite)||Math.abs(yaw)>7||d>budget+.01||!clearMove(s.map,p,b))return {correct:{x:p.x,z:p.z,yaw:p.yaw}}
  const anim=d>.01?'walk':'idle'
  const changed=d>.004||Math.abs(yaw-p.yaw)>.02||p.anim!==anim
  a.moving=t;a.credit=Math.max(0,budget-d)
  if(changed){
   Object.assign(p,{x,z,yaw,anim,mvAt:t})
   r.dirty?.add(u)
  }
  return
 }
 if(op==='begin'||op==='task'){
  const station=maps[s.map][4][i]
  check(Number.isInteger(i)&&station&&!a.done.includes(i)&&dist(p,{x:station[1],z:station[2]})<3.2&&(!p.dead||crew(a)),'Move closer to an unfinished mission')
  if(op==='begin'){
   const sequence=Array.from({length:5},()=>randomInt(4))
   a.challenge={i,t,sequence,round:s.round}
   return {sequence}
  }
  const c=a.challenge;a.challenge=null
  check(c&&c.i===i&&c.round===s.round&&t-c.t>1450&&t-c.t<90000&&JSON.stringify(b.answer)===JSON.stringify(c.sequence),'Retry the mission')
  a.done.push(i)
  if(crew(a)){s.progress++;victory(r)}
 }else{
  check(!p.dead)
  if(op==='report'){
   check(Object.hasOwn(s.bodies,target)&&near(s.bodies[target],3.5))
   meet(r,u,target)
  }else if(op==='alarm'){
   check(a.calls&&Math.hypot(p.x,p.z)<3&&t>=s.alarm,'Return to the central bell when it is ready')
   a.calls--;meet(r,u)
  }else if(op==='dark'){
   check(a.role==='Imposter'&&t>=a.sabotage)
   s.dark=t+12000;a.sabotage=t+40000
  }else{
   check(t>=a.next&&target!==u&&roster(r).includes(target))
   const q=s.players[target],other=r.a[target]
   if(op==='revive'){
    check(a.role==='Reviver'&&!a.revived&&Object.hasOwn(s.bodies,target)&&near(s.bodies[target],3))
    Object.assign(q,s.bodies[target],{dead:false});delete s.bodies[target];a.revived=true;other.shield=t+6000
   }else{
    check(!q.dead&&near(q,2.9),'Get closer to a living player')
    if(op==='protect'){
     check(a.role==='Doctor');other.shield=t+16000;a.next=t+28000
    }else{
     check(op==='kill'&&a.role==='Imposter')
     a.next=t+23000
     if(other.shield>t){other.shield=0;return {...secret(r,u),blocked:true}}
     q.dead=true;other.challenge=null;s.bodies[target]={x:q.x,z:q.z};victory(r)
    }
   }
  }
 }
 publish(r);return secret(r,u)
}
async function api(user,b){
 const u=user.uid,provider=user.firebase.sign_in_provider
 check(['google.com','anonymous'].includes(provider)&&/^[A-Za-z0-9_-]{1,128}$/.test(u),'Unsupported identity')
 const {op}=b
 if(op==='login')return login(user)
 const session=sessions.get(u)
 check(session&&session.profile.provider===provider,'Sign in again')
 const p=session.profile,t=now()
 session.seen=t;session.requests=session.requests.filter(v=>v>t-1000);check(session.requests.length<21,'Slow down');session.requests.push(t)
 let r=members.get(u)
 if(op==='save'){
  check(!r,'Leave the room first');check(t-(session.save||0)>650,'Slow down');session.save=t
  const look=outfit(b.look,p)
  await profiles.doc(u).update({equippedItems:look});p.equippedItems=look;return
 }
 if(op==='rename'){
  check(t-(session.rename||0)>650,'Slow down');session.rename=t
  const displayName=validateName(b.name)
  await profiles.doc(u).update({displayName,nameSet:true})
  p.displayName=displayName;p.nameSet=true
  if(r&&r.s.players[u]){
   r.s.players[u].name=displayName
   r.ref.child('live/players/'+u).update({name:displayName}).catch(e=>{log(e);r.retry=true})
  }
  return {displayName}
 }
 if(['public','create','join'].includes(op)){
  if(!r){
   check(t-session.lastAction>1200,'Try again in a moment');session.lastAction=t
   if(op==='join'){
    const code=typeof b.code==='string'?b.code.trim().toUpperCase():''
    r=rooms.get(code);check(r&&!r.s.public&&active(r).length,'Private room unavailable')
   }else if(op==='public'){
    r=[...rooms.values()].find(x=>x.s.public&&x.s.phase==='lobby'&&roster(x).length<5&&active(x).length)||create(true,randomInt(maps.length))
   }else{check(Number.isInteger(b.i)&&maps[b.i]);r=create(false,b.i)}
   r.dirty??=new Set()
   add(r,p)
  }
  await r.pending;return {room:r.id}
 }
 check(r&&r.id===b.room,'Room expired')
 const a=r.a[u],q=r.s.players[u]
 a.last=t
 if(!q.connected){q.connected=true;if(!active(r).includes(r.s.host))r.s.host=u;publish(r)}
 if(op==='ping')return {time:t}
 if(op==='leave')return leave(r,u)
 return game(r,u,b)
}
rt.ref('.info/connected').on('value',snap=>{
 if(!snap.val())return
 for(const r of rooms.values()){
  r.ref.onDisconnect().remove().catch(log)
  publish(r)
 }
})
setInterval(()=>{
 const t=now()
 for(const r of rooms.values()){
  if(r.retry){r.retry=false;publish(r)}
  if(r.s.phase==='play'){
   for(const u of roster(r)){
    const p=r.s.players[u],a=r.a[u]
    if(p&&a&&!a.left&&p.anim==='walk'&&t-(a.moving||0)>420){p.anim='idle';p.mvAt=t;r.dirty?.add(u)}
   }
   if(r.dirty?.size){
    const delta={}
    for(const u of r.dirty){
     const p=r.s.players[u]
     if(!p)continue
     for(const k of ['x','z','yaw','anim','mvAt'])delta['players/'+u+'/'+k]=p[k]
    }
    r.dirty.clear()
    if(Object.keys(delta).length)r.ref.child('live').update(delta).catch(e=>{log(e);r.retry=true})
   }
  }
 }
},80)
setInterval(()=>{
 const t=now()
 for(const r of rooms.values()){
  const s=r.s
  if((s.phase==='end'&&t-s.ended>150000)||(s.phase==='lobby'&&t-r.born>1800000)){closeRoom(r);continue}
  for(const u of roster(r)){
   const a=r.a[u],q=s.players[u]
   if(!a||a.left)continue
   if(t-a.last>55000){leave(r,u);continue}
   if(t-a.last>15000&&q.connected){
    q.connected=false
    if(s.host===u)s.host=active(r)[0]||u
    publish(r)
   }
  }
  if(rooms.get(s.code)!==r)continue
  if(s.phase==='meeting'&&t>=s.until)resolve(r)
  if(s.phase==='play'&&t-s.started>900000)finish(r,'Imposter','Time ran out')
 }
 for(const [uid,s] of sessions)if(t-s.seen>7200000&&!members.has(uid))sessions.delete(uid)
 if(!useFirebase)for(const [tok,u] of localTokens)if(t-(u.at||0)>86400000)localTokens.delete(tok)
},1000)
const icon=Buffer.from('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','base64')
const manifest={name:'Puffy Panic',short_name:'Puffy Panic',start_url:'/',display:'standalone',theme_color:'#6550bb',background_color:'#c9e3ff',icons:[{src:'/puff.png',type:'image/png',sizes:'512x512'},{src:'/small.png',type:'image/png',sizes:'192x192'}]}
const small=Buffer.from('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','base64')
const runtimePayload=JSON.stringify(useFirebase?{mode:'firebase',databaseURL,firebaseConfig}:{mode:'local',databaseURL:''})
const files={'/sw.js':['application/javascript',worker],'/':['text/html',html],'/index.html':['text/html',html],'/runtime':['application/json',runtimePayload],'/puff.png':['image/png',icon],'/small.png':['image/png',small],'/manifest.webmanifest':['application/manifest+json',JSON.stringify(manifest)]}
const buckets=new Map()
setInterval(()=>buckets.clear(),60000).unref()
const readJson=async req=>{let body='';for await(const chunk of req){body+=chunk;check(body.length<4096)}return JSON.parse(body||'{}')}
const isJson=req=>(req.headers['content-type']||'').split(';')[0].trim().toLowerCase()==='application/json'
const bearer=req=>(req.headers.authorization||'').replace(/^Bearer /,'')
http.createServer(async(req,res)=>{
 res.setHeader('Cache-Control','no-store')
 res.setHeader('X-Content-Type-Options','nosniff')
 if(process.env.NODE_ENV==='production')res.setHeader('X-Frame-Options','SAMEORIGIN')
 res.setHeader('Referrer-Policy','no-referrer')
 const url=new URL(req.url,'http://localhost'),path=url.pathname
 if((req.method==='GET'||req.method==='HEAD')&&Object.hasOwn(files,path)){let [mime,data]=files[path];res.setHeader('Content-Type',mime);if(req.method==='HEAD'){res.end();return}res.end(data);return}
 if(!useFirebase&&path==='/local/events'&&req.method==='GET'){
  const token=url.searchParams.get('token')||'',roomId=url.searchParams.get('room')||''
  const u=localTokens.get(token)
  if(!u){res.statusCode=401;res.end('Unauthorized');return}
  res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'keep-alive','Cache-Control':'no-cache'})
  res.write(': ok\n\n')
  if(!roomId){
   if(!profileSubs.has(u.uid))profileSubs.set(u.uid,new Set())
   profileSubs.get(u.uid).add(res)
   profiles.doc(u.uid).get().then(snap=>res.write(`event: profile\ndata: ${JSON.stringify(snap.exists?snap.data():null)}\n\n`)).catch(()=>{})
   const ka=setInterval(()=>{try{res.write(': ping\n\n')}catch{}},25000);ka.unref()
   req.on('close',()=>{clearInterval(ka);profileSubs.get(u.uid)?.delete(res)})
  }else{
   const node=rt.getNode('ppLive/'+roomId)
   if(node?.access?.[u.uid]!==u.provider){res.write('event: live\ndata: null\n\n');res.end();return}
   if(!roomSubs.has(roomId))roomSubs.set(roomId,new Set())
   roomSubs.get(roomId).add(res)
   res.write(`event: live\ndata: ${JSON.stringify(node?.live??null)}\n\n`)
   res.write(`event: online\ndata: ${JSON.stringify(node?.online??{})}\n\n`)
   const ka=setInterval(()=>{try{res.write(': ping\n\n')}catch{}},25000);ka.unref()
   req.on('close',()=>{
    clearInterval(ka)
    roomSubs.get(roomId)?.delete(res)
    rt.ref('ppLive/'+roomId+'/online/'+u.uid).remove().catch(()=>{})
   })
  }
  return
 }
 res.setHeader('Content-Type','application/json')
 try{
  if(!useFirebase&&path==='/local/auth'&&req.method==='POST'&&isJson(req)){
   const b=await readJson(req)
   if(b.op==='logout'){localTokens.delete(bearer(req));res.end(JSON.stringify({ok:true}));return}
   let u
   if(b.op==='me'&&typeof b.uid==='string'&&localUsers.has(b.uid)){
    u=localUsers.get(b.uid)
   }else if(b.op==='guest'){
    const uid='guest_'+randomUUID().replace(/-/g,'').slice(0,20)
    u={uid,provider:'anonymous',name:null}
    localUsers.set(uid,u)
   }else if(b.op==='google'){
    const uid=typeof b.uid==='string'&&/^google_[a-zA-Z0-9]{8,32}$/.test(b.uid)?b.uid:'google_'+randomUUID().replace(/-/g,'').slice(0,20)
    u=localUsers.get(uid)||{uid,provider:'google.com',name:clean(b.name).slice(0,22)||'Cloud friend'}
    localUsers.set(uid,u)
   }else check(false,'Invalid auth request')
   const token=randomUUID()+randomUUID()
   localTokens.set(token,{...u,at:Date.now()})
   res.end(JSON.stringify({uid:u.uid,provider:u.provider,name:u.name,isAnonymous:u.provider==='anonymous',token}))
   return
  }
  if(!useFirebase&&path==='/local/history'&&req.method==='GET'){
   const u=localTokens.get(bearer(req));check(u,'Authentication failed')
   const docs=profiles.doc(u.uid).collection('history').list().sort((a,b)=>(b.at||0)-(a.at||0)).slice(0,10)
   res.end(JSON.stringify({docs}))
   return
  }
  if(!useFirebase&&path==='/local/presence'&&req.method==='POST'&&isJson(req)){
   const u=localTokens.get(bearer(req));check(u,'Authentication failed')
   const b=await readJson(req)
   check(typeof b.room==='string'&&/^[a-zA-Z0-9_-]+$/.test(b.room))
   const node=rt.getNode('ppLive/'+b.room)
   check(node?.access?.[u.uid]===u.provider,'Room expired')
   if(b.online)await rt.ref('ppLive/'+b.room+'/online/'+u.uid).set(true)
   else await rt.ref('ppLive/'+b.room+'/online/'+u.uid).remove()
   res.end(JSON.stringify({ok:true}))
   return
  }
  check(path==='/api'&&req.method==='POST'&&isJson(req))
  const ip=req.socket.remoteAddress
  const b=await readJson(req)
  check(b&&typeof b.op==='string')
  if(b.op==='login'){buckets.set(ip,(buckets.get(ip)||0)+1);check(buckets.get(ip)<100,'Please wait a minute')}
  let user
  try{user=await admin.auth().verifyIdToken(bearer(req),b.op==='login')}
  catch(e){check(false,'Authentication failed')}
  const out=await api(user,b)
  res.end(JSON.stringify({time:now(),...out}))
 }catch(e){if(!e.expected)log(e);res.statusCode=400;res.end(JSON.stringify({error:e.expected?e.message:'Service unavailable. Retry shortly.'}))}
}).on('error',e=>{console.error('Server listen failed:',e.code||e.message);process.exit(1)}).listen(Number(process.env.PORT||3000),process.env.HOST||'0.0.0.0',()=>{console.log('Puffy Panic authority ready on http://'+(process.env.HOST||'0.0.0.0')+':'+(process.env.PORT||3000))})

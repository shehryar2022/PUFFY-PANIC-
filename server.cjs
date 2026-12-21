// PUFFY PANIC | run a single authority process behind HTTPS.
'use strict'
const http=require('node:http'),fs=require('node:fs'),{randomInt,randomUUID,createHash,randomBytes}=require('node:crypto')
const projectId=process.env.FIREBASE_PROJECT_ID||'puffy-panic',databaseURL=(process.env.FIREBASE_DATABASE_URL||process.env.DATABASE_URL||'').trim().replace(/\/+$/,'')
const startedAt=Date.now()
const redact=v=>String(v??'').replace(/Bearer\s+[A-Za-z0-9._-]+/gi,'Bearer [REDACTED]').replace(/(token|password|passkey|passHash|passSalt|proof|secret|apiKey|credential|authorization)=[^&\s"']+/gi,'$1=[REDACTED]').replace(/AIza[0-9A-Za-z_-]{20,}/g,'[REDACTED_KEY]').replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,'[REDACTED_EMAIL]').replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,'[REDACTED_JWT]').slice(0,1200)
const serverLogs=[]
const pushServerLog=(severity,category,message,err=null,component='server.cjs',meta={})=>{
 const msg=redact(message),ts=new Date().toISOString(),urlStr=meta.url?redact(meta.url):''
 const existing=serverLogs.find(x=>x.state==='active'&&x.severity===severity&&x.category===category&&x.message===msg&&(x.url||'')===urlStr)
 if(existing){existing.count=(existing.count||1)+1;existing.lastTs=ts;existing.ts=ts;return}
 const entry={id:'srv_'+Date.now()+'_'+Math.random().toString(36).slice(2,6),ts,firstTs:ts,lastTs:ts,count:1,severity,category,message:msg,component,version:versionInfo.currentVersion,sourceSide:'server',state:'active',...(meta.status?{status:meta.status}:{}),...(urlStr?{url:urlStr}:{}),...(err?.stack?{stack:redact(String(err.stack).split('\n').slice(0,6).join('\n'))}:{})}
 serverLogs.unshift(entry);if(serverLogs.length>60)serverLogs.length=60
}
let versionInfo={currentVersion:'1.14.0',latestVersion:'1.14.0',minSupportedVersion:'1.14.0',mandatory:false,releaseNotes:'',updateUrl:'/',publishedAt:''}
try{versionInfo={...versionInfo,...JSON.parse(fs.readFileSync(__dirname+'/version.json','utf8'))}}catch{}
const hasFirebaseUrl=/^https:\/\/[\w-]+(\.[\w-]+)?\.(firebaseio\.com|firebasedatabase\.app)$/.test(databaseURL)
const hasServiceAccountJson=Boolean((process.env.FIREBASE_SERVICE_ACCOUNT_JSON||'').trim())
const useFirebase=hasFirebaseUrl&&Boolean(hasServiceAccountJson||process.env.GOOGLE_APPLICATION_CREDENTIALS||process.env.USE_FIREBASE_ADMIN==='1')
const firebaseConfig=useFirebase&&process.env.FIREBASE_API_KEY?{
 apiKey:process.env.FIREBASE_API_KEY,
 authDomain:process.env.FIREBASE_AUTH_DOMAIN||projectId+'.firebaseapp.com',
 databaseURL,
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
let activeFirebase=false
if(useFirebase){
 admin=require('firebase-admin')
 try{
  const appOpts={projectId,databaseURL}
  if(hasServiceAccountJson){
   const sa=JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON)
   appOpts.credential=admin.credential.cert(sa)
  }
  admin.initializeApp(appOpts)
  activeFirebase=true
  pushServerLog('info','firebase','Firebase Admin initialized for '+projectId+' ('+databaseURL+')')
 }catch(e){
  pushServerLog('critical','firebase','Firebase Admin initialization failed: '+(e?.code||e?.message),e)
  throw e
 }
}else{
 console.log('Puffy Panic running in local in-memory mode (no FIREBASE_DATABASE_URL/credentials configured)')
 pushServerLog('warning','firebase','Running in local in-memory mode (no FIREBASE_DATABASE_URL/GOOGLE_APPLICATION_CREDENTIALS configured)')
 admin=createLocalFirebase()
}
const db=admin.firestore(),rt=admin.database(),profiles=db.collection('ppPlayers'),metadata=db.collection('ppRooms')
const html=fs.readFileSync(__dirname+'/index.html')
const worker=fs.existsSync(__dirname+'/sw.js')?fs.readFileSync(__dirname+'/sw.js'):Buffer.from(html.toString().split('id="worker">')[1]?.split('</script>')[0]||'')
const MATCH_DURATION_MS=900000,REVEAL_MS=10000
const MATCH_MINUTES=[15,18,17,22,20,25]
function mapDuration(m){return (MATCH_MINUTES[m]||15)*60000}
const toyNames={bat:'Cricket Bat',hockey:'Hockey Stick',broom:'Broom'}
const SWING_DELAY=8000,RECOVERY=4000
// The host selects impulse strength and direction. No client supplies a position.
function planBonk(st,by,target,at){
 const ps=st.players
 if(st.phase!=='play'||!ps||typeof target!=='string'||by===target||!Object.hasOwn(ps,by)||!Object.hasOwn(ps,target))return null
 const a=ps[by],b=ps[target],tool=a?.look?.tool
 if(!a||!b||a.dead||b.dead||a.connected===false||b.connected===false||!Object.hasOwn(toyNames,tool))return null
 if(at<(st.revealUntil||0)||at<(st.playResumedAt||0)||at<(b.warpAt||0)+700)return null
 if(st.playResumedAt&&at>=st.playResumedAt+(st.matchRemaining??MATCH_DURATION_MS))return null
 const prev=st.bonks?.[by]
 if(prev?.round===st.round&&at-prev.at<SWING_DELAY)return null
 for(const h of Object.values(st.bonks||{})){
  if(h.round===st.round&&((h.target===target&&at-h.at<RECOVERY)||(h.target===by&&at-h.at<750)))return null
 }
 if(!inSight(st.map,a,b,2.85))return null
 const d=Math.hypot(b.x-a.x,b.z-a.z)
 const dx=d>.01?(b.x-a.x)/d:Math.sin(a.yaw||0),dz=d>.01?(b.z-a.z)/d:Math.cos(a.yaw||0)
 return {round:st.round,target,at,tool,dx,dz}
}
// Use the same radius and locked doors as walking. Stop before a corner.
function slideBonk(m,pos,h,amount,progress){
 const count=Math.ceil(amount/.08)
 for(let j=0;j<count;j++){
  const x=pos.x+h.dx*amount/count,z=pos.z+h.dz*amount/count
  if(solid(m,x,z,.57,progress)||!accessible(m,{x,z},progress))return false
  pos.x=x;pos.z=z
 }
 return true
}
const plushCollection=[
 ['imran','Imran Khan','hero'],['nawaz','Nawaz Sharif','hero'],['modi','Narendra Modi','hero'],['sherubhai','Sheru Bhai','hero'],
 ['sheru','Sheru Boss','hero'],['chai','Chai Chacha','hero'],['chiku','Captain Chiku','hero'],
 ['dholu','DJ Dholu','hero'],['lassi','Lassi Llama','hero'],['mirchi','Mirchi Mian','hero'],
 ['dora','Doraemon','hero'],['spider','Spider-Man','hero'],['hulk','Hulk','hero'],['goku','Goku','hero'],
 ['parka','Polar Parka','coat'],['frost','Aurora Suit','coat'],['santa','Santa Hat','extra'],['crown','Glacier Crown','extra'],['scarf','Ice Scarf','extra'],['cane','Candy Cane','extra'],
 ['bat','Cricket Bat','tool'],['hockey','Hockey Stick','tool'],['broom','Broom','tool'],
 ['gandhi','Mahatma Gandhi','hero'],
 ['stick','Walking Stick','prop'],['watch','Pocket Watch','charm'],['mic','Microphone','prop'],
 ['lotus','Lotus','prop'],['tea','Chai Cup','prop'],['beads','Tasbeeh','prop'],
 ['bag','Briefcase','prop'],['cub','Lion Cub','prop'],['ball','Cricket Ball','prop'],
 ['camera','Camera','charm'],['chain','Gold Chain','charm']
]
function closetKey(look){
 return look.hero||'species'+look.species
}
// The active look stays in equippedItems. Only the outgoing character needs a snapshot.
function changeFriend(profile,hero,species=profile.equippedItems.species){
 const current=profile.equippedItems,key=hero||'species'+species
 if(closetKey(current)===key)return {...current}
 const saved=profile.loadouts?.[key]
 const next={...current,species,hat:0,accessory:0,glasses:0,outfit:0}
 for(const k of ['hero','extra','tool','prop','charm','coat'])delete next[k]
 if(saved){
  for(const k of ['hat','accessory','glasses','outfit','eyes','face','pattern','color'])next[k]=saved[k]??next[k]
  Object.assign(next,collectionLook(saved,profile.winterOwned))
 }
 if(hero)next.hero=hero;else delete next.hero
 return next
}
function gearUpdate(prev,look){
 const patch={equippedItems:look}
 if(prev&&closetKey(prev)!==closetKey(look))patch['loadouts/'+closetKey(prev)]=prev
 return patch
}
function collectionLook(look,owned){
 const out={}
 for(const [id,,slot] of plushCollection)if(look?.[slot]===id&&(slot==='hero'||slot==='prop'||slot==='charm'||slot==='tool'||owned?.[id]===true))out[slot]=id
 return out
}
const MEET_DISC_MS=12000,MEET_VOTE_MS=30000,MEET_PROC_MS=1500,MEET_RES_MS=7500
const MISSIONS_PER_PLAYER=15,MAX_PLAYERS=10,MIN_PLAYERS=3,portalCooldown=4000,hubId=0
const imposterCount=n=>n>=8?3:n>=6?2:1
function dealRoles(n,jesterEnabled,randFn){
 const impN=imposterCount(n),roles=Array.from({length:impN},()=>'Imposter')
 const hasJester=Boolean(jesterEnabled&&n>=4&&randFn(10)<4)
 if(hasJester)roles.push('Jester')
 const specials=['Doctor','Detective','Bodyguard','Reviver','Hacker']
 for(let i=specials.length-1;i>0;i--){const j=randFn(i+1);[specials[i],specials[j]]=[specials[j],specials[i]]}
 const goodSlots=n-roles.length
 const minSpec=goodSlots>=6?3:goodSlots>=4?2:goodSlots>=2?1:0
 const maxSpec=Math.min(specials.length,goodSlots>=6?4:goodSlots>=4?3:goodSlots>=3?2:goodSlots>=2?1:0)
 const specN=minSpec+(maxSpec>minSpec?randFn(maxSpec-minSpec+1):0)
 for(let i=0;i<specN;i++)roles.push(specials[i])
 while(roles.length<n)roles.push('Citizen')
 for(let i=roles.length-1;i>0;i--){const j=randFn(i+1);[roles[i],roles[j]]=[roles[j],roles[i]]}
 return roles
}
// Strict voting: eligible living players vote once for one OTHER living player (no self-votes, no skip).
function voteTarget(living,votes){
 const counts={},votesByVoter={},didNotVote=[]
 let totalVotes=0
 for(const uid of living){
  const target=votes?.[uid]
  if(target&&target!==uid&&living.includes(target)){
   counts[target]=(counts[target]||0)+1
   votesByVoter[uid]=target
   totalVotes++
  }else didNotVote.push(uid)
 }
 if(!totalVotes)return {outcome:'no_votes',ejected:null,counts,votesByVoter,didNotVote,totalVotes:0}
 const ranked=Object.entries(counts).sort((a,b)=>b[1]-a[1])
 const [top,topCount]=ranked[0],secondCount=ranked[1]?.[1]||0
 if(topCount===secondCount)return {outcome:'tie',ejected:null,counts,votesByVoter,didNotVote,totalVotes}
 return {outcome:'ejected',ejected:top,counts,votesByVoter,didNotVote,totalVotes}
}
const MAP_SCALE=2
function makeMap({name,accent,w,h,style,hubName,zones,lines,obstacles,spots,links,voids=[]}){
 // Layout coordinates are authored in the original blueprint units. Expand
 // the floor plan once, keeping avatars, console footprints and reach in world units.
 const k=MAP_SCALE
 w*=k;h*=k
 zones=zones.map(src=>{
  const z={...src}
  for(const field of ['x1','x2','z1','z2','cx','cz','px','pz'])if(z[field]!=null)z[field]*=k
  return z
 })
 voids=voids.map(bounds=>bounds.map(v=>v*k))
 spots=spots.map(([room,x,z,...rest])=>[room,x*k,z*k,...rest])
 obstacles=obstacles.map(([x,z,...rest])=>[x*k,z*k,...rest])
 const walls=[],doors=[],pads=[]
 const wallWithDoors=(vert,pos,a,b,gaps=[])=>{
  const sorted=[...gaps].sort((u,v)=>u[0]-v[0])
  let cur=a
  for(const [dPos,gap=1.85] of sorted){
   const lo=dPos-gap,hi=dPos+gap
   if(lo-cur>.15){const mid=(cur+lo)/2,len=lo-cur;walls.push(vert?[pos,mid,.44,len]:[mid,pos,len,.44])}
   doors.push([vert?pos:dPos,vert?dPos:pos,vert,gap])
   cur=hi
  }
  if(b-cur>.15){const mid=(cur+b)/2,len=b-cur;walls.push(vert?[pos,mid,.44,len]:[mid,pos,len,.44])}
 }
 for(const [axis,pos,a,b,gaps] of lines)wallWithDoors(axis==='v',pos*k,a*k,b*k,(gaps||[]).map(([center,gap=1.85])=>[center*k,gap*k]))
 for(const z of zones){
  if(z.pad===false)continue
  const px=z.px??z.cx,pz=z.pz??z.cz
  pads.push({id:z.id,number:z.number,name:z.name,cx:z.cx,cz:z.cz,x:px,z:pz,yaw:Math.atan2(-px,-pz),links:links[z.id]||[]})
 }
 // Each prefix is reachable from the hub without crossing a later wing.
 const order=[
  [1,4,8,9,2,3,5,7,6,10,11,12],
  [2,4,7,1,3,5,9,11,6,12,8,10],
  [2,3,6,1,4,7,5,8,9,10,11,12],
  [1,6,7,2,3,4,5,8,9,11,10,12],
  [2,4,7,1,3,5,6,8,9,10],
  [2,4,7,9,1,3,5,8,6,10]
 ][style]
 const costs=Object.fromEntries(order.map((id,i)=>[id,Math.max(0,2*Math.floor((i-2)/2))]))
 const gates=zones.filter(z=>costs[z.id]>0).map(z=>({...z,need:costs[z.id]}))
 return [name,accent,w,h,spots,walls,{pads,zones,doors,obstacles,voids,style,hubName,gates,costs,scale:k}]
}
function zoneAt(m,p){
 const map=maps[m];if(!map)return -1
 const [,,w,h,,,meta]=map
 if(Math.abs(p.x)>w||Math.abs(p.z)>h)return -1
 for(const [x1,z1,x2,z2] of meta.voids)if(p.x>=x1&&p.x<=x2&&p.z>=z1&&p.z<=z2)return -1
 for(const z of meta.zones){
  if(p.x>=z.x1&&p.x<=z.x2&&p.z>=z.z1&&p.z<=z.z2)return z.id
 }
 return 0
}
function sameZone(m,a,b){
 const zone=zoneAt(m,a)
 return zone>=0&&zone===zoneAt(m,b)
}
function cleared(st){return Math.max(0,st?.unlocked??st?.progress??0)}
function roomCost(m,id){return maps[m][6].costs[id]||0}
function accessible(m,p,progress=0){
 const id=zoneAt(m,p)
 return id>=0&&roomCost(m,id)<=progress
}
function missionCost(m,i){
 const sp=maps[m][4][i]
 return Math.max(roomCost(m,sp[6]),sp[5]<0?0:roomCost(m,maps[m][4][sp[5]][6]))
}
function sealed(m,x,z,pad,progress){
 const margin=pad>0?pad+.145:0
 for(const g of maps[m][6].gates){
  if(progress<g.need&&x>=g.x1-margin&&x<=g.x2+margin&&z>=g.z1-margin&&z<=g.z2+margin)return true
 }
 return false
}
function inSight(m,a,b,range){
 const x=a.x-b.x,z=a.z-b.z
 return x*x+z*z<=range*range&&sameZone(m,a,b)&&clearLine(m,a,b,0)
}
function padAt(m,p,radius=2.1){
 const id=zoneAt(m,p),meta=maps[m]?.[6]
 if(!meta)return null
 const pad=meta.pads.find(q=>q.id===id)
 return pad&&Math.hypot(pad.x-p.x,pad.z-p.z)<=radius?pad:null
}
function linked(from,to){
 return Boolean(from&&to&&from.id!==to.id&&Array.isArray(from.links)&&from.links.includes(to.id))
}
function portalTrip(m,p,to,t,seat=0,progress=0){
 const from=padAt(m,p,2.35),pad=Number.isInteger(to)&&maps[m]?.[6]?.pads?.find(q=>q.id===to)
 if(!from||!pad||roomCost(m,from.id)>progress||roomCost(m,to)>progress||!linked(from,pad)||t<(p.warpAt||0)+portalCooldown||solid(m,pad.x,pad.z))return null
 for(let k=0;k<MAX_PLAYERS;k++){
  const angle=((seat+k)%MAX_PLAYERS)*Math.PI*2/MAX_PLAYERS
  const x=pad.x+1.24*Math.sin(angle),z=pad.z+1.24*Math.cos(angle)
  if(!solid(m,x,z,.57,progress)&&zoneAt(m,{x,z})===to)return {x:+(x.toFixed(3)),z:+(z.toFixed(3)),yaw:+(Math.atan2(pad.cx-x,pad.cz-z).toFixed(3)),anim:'idle',mvAt:t,warpAt:t}
 }
 return {x:+(pad.x.toFixed(3)),z:+(pad.z.toFixed(3)),yaw:+pad.yaw.toFixed(3),anim:'idle',mvAt:t,warpAt:t}
}
const maps=[
 // 0: Space Station — Asymmetric cross-wing orbital deck (104 x 88) with ring maintenance spines
 makeMap({
  name:'Space Station',accent:'#72e9ff',w:26,h:22,style:0,hubName:'Command Core',
  zones:[
   {id:1,number:1,name:'Reactor',x1:-14,z1:-22,x2:0,z2:-13,cx:-7,cz:-17.5,px:-3.2,pz:-15.6},
   {id:2,number:2,name:'Thrusters',x1:-26,z1:-22,x2:-14,z2:-13,cx:-20,cz:-17.5,px:-17.2,pz:-15.8},
   {id:3,number:3,name:'Botany Lab',x1:0,z1:-22,x2:14,z2:-13,cx:7,cz:-17.5,px:3.4,pz:-15.6},
   {id:4,number:4,name:'Oxygen Control',x1:14,z1:-22,x2:26,z2:-11,cx:20,cz:-16.5,px:17.2,pz:-14},
   {id:5,number:5,name:'Observatory',x1:-26,z1:-13,x2:-14,z2:-2,cx:-20,cz:-7.5,px:-17.5,pz:-7.5},
   {id:6,number:6,name:'Comms',x1:-26,z1:-2,x2:-14,z2:7,cx:-20,cz:2.5,px:-16.4,pz:2.5},
   {id:7,number:7,name:'Electrical',x1:-26,z1:7,x2:-14,z2:15,cx:-20,cz:11,px:-16.6,pz:9.6},
   {id:8,number:8,name:'Security',x1:-26,z1:15,x2:-14,z2:22,cx:-20,cz:18.5,px:-16.8,pz:18.5},
   {id:9,number:9,name:'Medical',x1:14,z1:-11,x2:26,z2:2,cx:20,cz:-4.5,px:16.5,pz:-4.5},
   {id:10,number:10,name:'Solar Array',x1:14,z1:2,x2:26,z2:13,cx:20,cz:7.5,px:17.2,pz:7.5},
   {id:11,number:11,name:'Cargo Bay',x1:-14,z1:13,x2:4,z2:22,cx:-5,cz:17.5,px:-4,pz:15.8},
   {id:12,number:12,name:'Airlock & Docking',x1:4,z1:13,x2:26,z2:22,cx:15,cz:17.5,px:15,pz:15.8},
   {id:0,number:0,name:'Command Core',x1:-6,z1:-6,x2:6,z2:6,cx:0,cz:0,px:0,pz:0},
   {id:100,number:0,name:'North Concourse',x1:-14,z1:-13,x2:14,z2:-6,cx:0,cz:-9.5,pad:false},
   {id:101,number:0,name:'South Concourse',x1:-14,z1:6,x2:14,z2:13,cx:0,cz:9.5,pad:false},
   {id:102,number:0,name:'West Spine',x1:-14,z1:-6,x2:-6,z2:6,cx:-10,cz:0,pad:false},
   {id:103,number:0,name:'East Spine',x1:6,z1:-6,x2:14,z2:6,cx:10,cz:0,pad:false}
  ],
  lines:[
   ['h',-6,-14,14,[[-10,1.9],[0,1.95],[10,1.9]]],
   ['h',6,-14,14,[[-10,1.9],[0,1.95],[10,1.9]]],
   ['v',-6,-6,6,[[0,1.95]]],
   ['v',6,-6,6,[[0,1.95]]],
   ['h',-13,-26,14,[[-20,1.85],[-7,1.85],[7,1.85]]],
   ['v',-14,-22,13,[[-17.5,1.85],[-9.5,1.85],[2.5,1.85],[10.5,1.85]]],
   ['v',0,-22,-13,[]],
   ['v',14,-22,13,[[-17.5,1.85],[-8.5,1.85],[-2,1.85],[9.5,1.85]]],
   ['h',-11,14,26,[[20,1.85]]],
   ['h',-2,-26,-14,[[-20,1.85]]],
   ['h',7,-26,-14,[[-20,1.85]]],
   ['h',15,-26,-14,[[-20,1.85]]],
   ['h',2,14,26,[[20,1.85]]],
   ['h',13,-14,26,[[-7,1.85],[9,1.85],[20,1.85]]],
   ['v',-14,13,22,[[18.5,1.85]]],
   ['v',4,13,22,[[17.5,1.85]]]
  ],
  obstacles:[
   [-8,-18,2.2,2.2,3.4,'pillar','#3d4f8a','Reactor Core'],
   [-21,-18,2.0,1.4,1.6,'machine','#5164a3','Thruster Manifold'],
   [7,-18,2.2,1.6,1.3,'table','#467c78','Hydroponic Bed'],
   [-21,-8,1.7,1.7,2.6,'pillar','#394b82','Telescope Base'],
   [-20.8,2.5,1.4,1.4,2.5,'pillar','#42538c','Comms Dish'],
   [-21.2,11.2,2.0,1.2,1.5,'machine','#45558a','Breaker Rack'],
   [21.2,-4.5,2.2,1.3,1.1,'table','#6f87b8','Med Bay Bed'],
   [20.5,7.5,2.4,1.5,1.4,'machine','#3d568c','Solar Capacitor'],
   [-7,18.2,1.8,1.8,2.6,'crate','#6574a8','Cargo Container'],
   [16,18.5,2.2,1.6,2.5,'crate','#52669e','Supply Pallet']
  ],
  links:{0:[1,4,8,12],1:[0,2,3],2:[1,5],3:[1,4],4:[0,3,9],5:[2,6],6:[5,7],7:[6,8],8:[0,7,11],9:[4,10],10:[9,12],11:[8,12],12:[0,10,11]},
  spots:[
   ["Reactor", -11.2, -15.5, "Reboot Reactor Core", 0, -1, 1, "Stabilize the fusion core sequence and lock pressure rings"],
   ["Oxygen Control", 23.2, -19.2, "Balance O2 Mix", 1, -1, 4, "Set scrubber mix dials and hold master valve open"],
   ["Electrical", -18.0, 12.4, "Rebalance Bus Grid", 2, -1, 7, "Patch color conduits and flip grid breaker relays"],
   ["Reactor", -3.4, -19.8, "Deliver Fuel Cell", 3, 11, 1, "Seal the shipment and carry it to Medical"],
   ["Botany Lab", 2.5, -19.8, "Sample Oxygen Spores", 4, -1, 3, "Match botanical DNA pairs and enter strain code"],
   ["Solar Array", 23.4, 4.8, "Purge Solar Dust", 5, -1, 10, "Clear charged panels rapidly and vent collector array"],
   ["Observatory", -16.6, -4.6, "Sweep Pulsar Band", 6, -1, 5, "Lock telescope receivers onto three pulsar windows"],
   ["Thrusters", -23.8, -20.4, "Route Coolant Pipes", 7, -1, 2, "Rotate coolant manifold tiles into an unbroken loop"],
   ["Cargo Bay", -0.8, 19.6, "Manifest Cargo Crates", 8, -1, 11, "Manifest Cargo Crates in Cargo Bay"],
   ["Observatory", -23.5, -10.2, "Align Deep-Space Lens", 9, -1, 5, "Align Deep-Space Lens in Observatory"],
   ["Security", -23.2, 18.0, "Decrypt Camera Logs", 10, -1, 8, "Decrypt Camera Logs in Security"],
   ["Medical", 23.4, -8.2, "Synthesize Antidote", 11, -1, 9, "Synthesize Antidote in Medical"],
   ["Airlock & Docking", 22.5, 19.2, "Seal Outer Clamps", 12, -1, 12, "Seal Outer Clamps in Airlock & Docking"],
   ["Comms", -23.4, 0.5, "Route Subspace Relay", 13, -1, 6, "Route Subspace Relay in Comms"],
   ["Cargo Bay", 1.4, 15.6, "Stack Zero-G Crates", 14, -1, 11, "Stack Zero-G Crates in Cargo Bay"]
  ]
 }),

 // 1: Haunted Mansion — Gothic Manor (96 x 104) with Secret Passage behind Library
 makeMap({
  name:'Haunted Mansion',accent:'#fcb1da',w:24,h:26,style:1,hubName:'Grand Hall',
  zones:[
   {id:1,number:1,name:'Kitchen',x1:-24,z1:-26,x2:-8,z2:-15,cx:-16,cz:-20.5,px:-12,pz:-18},
   {id:2,number:2,name:'Dining Hall',x1:-8,z1:-26,x2:8,z2:-15,cx:0,cz:-20.5,px:0,pz:-17.5},
   {id:3,number:3,name:'Chapel',x1:8,z1:-26,x2:24,z2:-15,cx:16,cz:-20.5,px:12.5,pz:-18},
   {id:4,number:4,name:'Library',x1:-24,z1:-15,x2:-14,z2:-1,cx:-19,cz:-8,px:-16.4,pz:-12},
   {id:5,number:5,name:'Parlor',x1:-14,z1:-7,x2:-7,z2:-1,cx:-10.5,cz:-4,px:-9.4,pz:-3.3},
   {id:6,number:6,name:'Gallery',x1:14,z1:-15,x2:24,z2:3,cx:19,cz:-6,px:16.5,pz:-6},
   {id:7,number:7,name:'Portrait Hall',x1:14,z1:3,x2:24,z2:15,cx:19,cz:9,px:17,pz:9},
   {id:8,number:8,name:'Attic Stairs',x1:-18,z1:7,x2:-6,z2:15,cx:-12,cz:11,px:-8.8,pz:10},
   {id:9,number:9,name:'Secret Passage',x1:-24,z1:-1,x2:-18,z2:15,cx:-21,cz:7,px:-21,pz:7},
   {id:10,number:10,name:'Basement',x1:-24,z1:15,x2:-4,z2:26,cx:-14,cz:20.5,px:-14,pz:18},
   {id:11,number:11,name:'Crypt',x1:-4,z1:15,x2:11,z2:26,cx:3.5,cz:20.5,px:3.5,pz:18},
   {id:12,number:12,name:'Study & Manor',x1:11,z1:15,x2:24,z2:26,cx:17.5,cz:20.5,px:17.5,pz:18},
   {id:0,number:0,name:'Grand Hall',x1:-7,z1:-7,x2:7,z2:7,cx:0,cz:0,px:0,pz:0},
   {id:100,number:0,name:'North Foyer',x1:-7,z1:-15,x2:14,z2:-7,cx:3.5,cz:-11,pad:false},
   {id:101,number:0,name:'West Hallway',x1:-18,z1:-1,x2:-7,z2:7,cx:-12.5,cz:3,pad:false},
   {id:102,number:0,name:'East Hallway',x1:7,z1:-7,x2:14,z2:7,cx:10.5,cz:0,pad:false},
   {id:103,number:0,name:'South Gallery',x1:-6,z1:7,x2:7,z2:15,cx:.5,cz:11,pad:false},
   {id:104,number:0,name:'South-East Hall',x1:7,z1:7,x2:14,z2:15,cx:10.5,cz:11,pad:false},
   {id:105,number:0,name:'West Foyer',x1:-14,z1:-15,x2:-7,z2:-7,cx:-10.5,cz:-11,pad:false}
  ],
  lines:[
   ['h',-7,-14,14,[[-10.5,1.85],[0,1.95],[10.5,1.9]]],
   ['h',7,-18,14,[[-10,1.85],[0,1.95],[10.5,1.9]]],
   ['v',-7,-15,7,[[-11,1.85],[3,1.95]]],
   ['v',7,-7,15,[[0,1.95],[11,1.85]]],
   ['h',-15,-24,24,[[-19,1.85],[0,1.95],[16,1.85]]],
   ['v',-8,-26,-15,[[-20.5,1.85]]],
   ['v',8,-26,-15,[[-20.5,1.85]]],
   ['v',-14,-15,-1,[[-11,1.85]]],
   ['h',-1,-24,-7,[[-21,1.65],[-10.5,1.85]]],
   ['v',-18,-1,15,[[3,1.85]]],
   ['v',14,-15,15,[[-11,1.85],[-4,1.85],[9,1.85]]],
   ['h',3,14,24,[[19,1.85]]],
   ['h',15,-24,24,[[-21,1.65],[-10,1.85],[3.5,1.9],[17.5,1.85]]],
   ['v',-6,7,15,[[11,1.85]]],
   ['v',-4,15,26,[[20.5,1.85]]],
   ['v',11,15,26,[[20.5,1.85]]]
  ],
  obstacles:[
   [-17,-21.5,2.4,1.3,1.1,'table','#6f3a52','Kitchen Prep Counter'],
   [0,-21,2.6,1.4,1.0,'table','#853a54','Banquet Table'],
   [17,-21,1.6,1.6,2.6,'pillar','#4d2b4c','Bell Tower Column'],
   [-20.8,-8.5,1.4,3.4,2.8,'shelf','#54304c','Oak Bookcase'],
   [-8.0,-1.8,1.4,1.0,1.2,'table','#6c3a57','Velvet Settee'],
   [21.2,-6.5,1.8,1.8,2.5,'pillar','#5c3154','Sculpture Pedestal'],
   [-23.4,12.6,1.2,1.2,2.4,'crate','#3f2445','Dusty Chest'],
   [-15,21,2.0,2.0,2.7,'pillar','#442547','Cellar Vault Pillar'],
   [4,21.5,2.1,1.4,1.3,'crate','#4e2e52','Stone Sarcophagus'],
   [17.5,21.5,1.7,1.7,2.6,'shelf','#5b3054','Secret Archive']
  ],
  links:{0:[2,4,7,11],1:[0,2,4],2:[0,1,3],3:[2,6],4:[1,5,9],5:[0,4],6:[3,7],7:[0,6,12],8:[9,10],9:[4,8,10],10:[8,9,11],11:[0,10,12],12:[7,11]},
  spots:[
   ["Dining Hall", -4.8, -17.8, "Light Haunted Candles", 15, -1, 2, "Light Haunted Candles · Dining Hall"],
   ["Kitchen", -21.6, -18.2, "Brew Midnight Potion", 16, -1, 1, "Brew Midnight Potion · Kitchen"],
   ["Gallery", 21.8, -11.5, "Restore Painted Frames", 17, -1, 6, "Restore Painted Frames · Gallery"],
   ["Library", -16.6, -3.8, "Break the Grimoire Seal", 18, -1, 4, "Break the Grimoire Seal · Library"],
   ["Study & Manor", 14.5, 23.4, "Inspect Occult Ledger", 19, -1, 12, "Inspect Occult Ledger · Study & Manor"],
   ["Basement", -21.5, 19.2, "Light Furnace Pilot", 20, -1, 10, "Light Furnace Pilot · Basement"],
   ["Secret Passage", -20.8, 11.4, "Slide Bookcase Latch", 21, -1, 9, "Slide Bookcase Latch · Secret Passage"],
   ["Chapel", 12.8, -20.8, "Ring the Chapel Bells", 22, -1, 3, "Ring the Chapel Bells · Chapel"],
   ["Library", -22.2, -12.5, "Sort Forbidden Tomes", 23, -1, 4, "Sort Forbidden Tomes · Library"],
   ["Parlor", -11.4, -4.0, "Wind Grandfather Clock", 24, -1, 5, "Wind Grandfather Clock · Parlor"],
   ["Crypt", 8.4, 23.2, "Trace Bone Sigils", 25, -1, 11, "Trace Bone Sigils · Crypt"],
   ["Attic Stairs", -15.2, 12.6, "Pry Open Cedar Trunk", 26, -1, 8, "Pry Open Cedar Trunk · Attic Stairs"],
   ["Portrait Hall", 21.6, 6.4, "Calm Moving Eyes", 27, -1, 7, "Calm Moving Eyes · Portrait Hall"],
   ["Crypt", -0.8, 23.2, "Unlock Marble Tomb", 28, -1, 11, "Unlock Marble Tomb · Crypt"],
   ["Attic Stairs", -12.4, 9.6, "Dust Cobweb Rafters", 29, -1, 8, "Dust Cobweb Rafters · Attic Stairs"]
  ]
 }),

 // 2: Secret Laboratory — Twin-Spine Research Bunker (108 x 80)
 makeMap({
  name:'Secret Laboratory',accent:'#66ffd2',w:27,h:20,style:2,hubName:'Security Atrium',
  zones:[
   {id:1,number:1,name:'Chemical Lab',x1:-27,z1:-20,x2:-14,z2:-10,cx:-20.5,cz:-15,px:-17.5,pz:-12.8},
   {id:2,number:2,name:'Microscope Bay',x1:-14,z1:-20,x2:-1,z2:-10,cx:-7.5,cz:-15,px:-7.5,pz:-12.4},
   {id:3,number:3,name:'Computer Lab',x1:-1,z1:-20,x2:13,z2:-10,cx:6,cz:-15,px:6,pz:-12.8},
   {id:4,number:4,name:'Bio-Greenhouse',x1:13,z1:-20,x2:27,z2:-10,cx:20,cz:-15,px:17,pz:-12.8},
   {id:5,number:5,name:'Scanner Room',x1:-21,z1:-5,x2:-13,z2:5,cx:-17,cz:0,px:-17,pz:2.2},
   {id:6,number:6,name:'Centrifuge Bay',x1:-13,z1:-5,x2:-6,z2:5,cx:-9.5,cz:0,px:-9.5,pz:0},
   {id:7,number:7,name:'Medical Lab',x1:6,z1:-5,x2:14,z2:5,cx:10,cz:0,px:10,pz:2.2},
   {id:8,number:8,name:'Air Filter',x1:14,z1:-5,x2:21,z2:5,cx:17.5,cz:0,px:17.5,pz:2.2},
   {id:9,number:9,name:'Freezer Vault',x1:-27,z1:10,x2:-14,z2:20,cx:-20.5,cz:15,px:-17.5,pz:12.8},
   {id:10,number:10,name:'Specimen Chamber',x1:-14,z1:10,x2:0,z2:20,cx:-7,cz:15,px:-7,pz:12.4},
   {id:11,number:11,name:'Incubator Vault',x1:0,z1:10,x2:14,z2:20,cx:7,cz:15,px:7,pz:12.4},
   {id:12,number:12,name:'Generator Core',x1:14,z1:10,x2:27,z2:20,cx:20.5,cz:15,px:17.5,pz:12.8},
   {id:0,number:0,name:'Security Atrium',x1:-6,z1:-5,x2:6,z2:5,cx:0,cz:0,px:0,pz:0},
   {id:100,number:0,name:'North Research Spine',x1:-21,z1:-10,x2:21,z2:-5,cx:0,cz:-7.5,pad:false},
   {id:101,number:0,name:'South Containment Spine',x1:-21,z1:5,x2:21,z2:10,cx:0,cz:7.5,pad:false},
   {id:102,number:0,name:'West Airlock Hall',x1:-27,z1:-10,x2:-21,z2:10,cx:-24,cz:0,pad:false},
   {id:103,number:0,name:'East Reactor Hall',x1:21,z1:-10,x2:27,z2:10,cx:24,cz:0,pad:false}
  ],
  lines:[
   ['h',-10,-27,27,[[-24,1.85],[-17.5,1.85],[-7.5,1.85],[6,1.85],[17,1.85],[24,1.85]]],
   ['h',10,-27,27,[[-24,1.85],[-17.5,1.85],[-7,1.85],[7,1.85],[17.5,1.85],[24,1.85]]],
   ['h',-5,-21,21,[[-17,1.85],[-9.5,1.85],[0,1.95],[10,1.85],[17.5,1.85]]],
   ['h',5,-21,21,[[-17,1.85],[-9.5,1.85],[0,1.95],[10,1.85],[17.5,1.85]]],
   ['v',-21,-10,10,[[-7.5,1.85],[7.5,1.85]]],
   ['v',21,-10,10,[[-7.5,1.85],[7.5,1.85]]],
   ['v',-14,-20,-10,[]],
   ['v',-1,-20,-10,[]],
   ['v',13,-20,-10,[]],
   ['v',-13,-5,5,[]],
   ['v',-6,-5,5,[[0,1.85]]],
   ['v',6,-5,5,[[0,1.85]]],
   ['v',14,-5,5,[]],
   ['v',-14,10,20,[]],
   ['v',0,10,20,[]],
   ['v',14,10,20,[]]
  ],
  obstacles:[
   [-21,-15.5,2.2,1.2,1.2,'table','#2f7c80','Reagent Bench'],
   [-7.5,-17.4,1.8,1.8,2.5,'pillar','#2b6d78','Optics Tower'],
   [6,-17.2,2.4,1.4,1.5,'machine','#285c75','Mainframe Rack'],
   [20.5,-15.5,2.2,1.5,1.2,'table','#3c8a72','Botanical Planter'],
   [-7,17.5,1.9,1.9,2.7,'pillar','#266d78','Bio-Vat Alpha'],
   [7,17.5,1.9,1.9,2.7,'pillar','#28787a','Incubation Tank'],
   [20.5,15.5,2.2,1.5,2.4,'machine','#2c5f78','Plasma Coil'],
   [-20.5,15.5,1.8,1.8,2.5,'pillar','#438aa3','Cryo Column']
  ],
  links:{0:[2,3,6,7],1:[2,5,9],2:[0,1,3],3:[0,2,4],4:[3,8,12],5:[1,6,9],6:[0,5,10],7:[0,8,11],8:[4,7,12],9:[1,5,10],10:[6,9,11],11:[7,10,12],12:[4,8,11]},
  spots:[
   ["Specimen Chamber", -11.2, 17.6, "Stabilize Pod Zero", 30, -1, 10, "Stabilize Pod Zero · Specimen Chamber"],
   ["Chemical Lab", -24.2, -17.5, "Blend Volatile Reagents", 31, -1, 1, "Blend Volatile Reagents · Chemical Lab"],
   ["Computer Lab", 1.8, -17.8, "Patch Kernel Matrix", 32, -1, 3, "Patch Kernel Matrix · Computer Lab"],
   ["Bio-Greenhouse", 15.8, -17.6, "Germinate Seed Pod", 33, -1, 4, "Germinate Seed Pod · Bio-Greenhouse"],
   ["Microscope Bay", -3.6, -17.6, "Inspect Slide Array", 34, -1, 2, "Inspect Slide Array · Microscope Bay"],
   ["Generator Core", 16.8, 17.6, "Vent Arc Overload", 35, -1, 12, "Vent Arc Overload · Generator Core"],
   ["Scanner Room", -17.0, -2.2, "Align MRI Harmonics", 36, -1, 5, "Align MRI Harmonics · Scanner Room"],
   ["Centrifuge Bay", -9.5, 2.3, "Route Vacuum Manifold", 37, -1, 6, "Route Vacuum Manifold · Centrifuge Bay"],
   ["Medical Lab", 10, -2.2, "Read Vital Telemetry", 38, -1, 7, "Read Vital Telemetry · Medical Lab"],
   ["Centrifuge Bay", -9.5, -2.5, "Spin Tube Array", 39, -1, 6, "Spin Tube Array · Centrifuge Bay"],
   ["Specimen Chamber", -3.0, 17.6, "Log Mutated Strain", 40, -1, 10, "Log Mutated Strain · Specimen Chamber"],
   ["Freezer Vault", -24.2, 17.5, "Cool Cryo Samples", 41, -1, 9, "Cool Cryo Samples · Freezer Vault"],
   ["Air Filter", 17.5, -2.2, "Flush Bio-Vents", 42, -1, 8, "Flush Bio-Vents · Air Filter"],
   ["Incubator Vault", 3.2, 17.6, "Warm Culture Trays", 43, -1, 11, "Warm Culture Trays · Incubator Vault"],
   ["Incubator Vault", 11.2, 12.6, "Check Embryo Culture", 44, -1, 11, "Check Embryo Culture · Incubator Vault"]
  ]
 }),

 // 3: Luxury Cruise Ship — Ocean Vessel Hull (120 x 72) with Tapered Bow & Sunlit Pool Deck
 makeMap({
  name:'Luxury Cruise Ship',accent:'#ffd36c',w:30,h:18,style:3,hubName:'Ship Atrium',
  voids:[[-30,-18,-24,-11],[-30,11,-24,18]],
  zones:[
   {id:1,number:1,name:'Control Bridge',x1:-30,z1:-11,x2:-19,z2:11,cx:-24.5,cz:0,px:-21.4,pz:0},
   {id:2,number:2,name:'Radar Deck',x1:-24,z1:-18,x2:-14,z2:-11,cx:-19,cz:-14.5,px:-17.5,pz:-14.5},
   {id:3,number:3,name:'Radio Room',x1:-24,z1:11,x2:-14,z2:18,cx:-19,cz:14.5,px:-17.5,pz:14.5},
   {id:4,number:4,name:'VIP Cabins',x1:-14,z1:-18,x2:-4,z2:-6,cx:-9,cz:-12,px:-9,pz:-9.5},
   {id:5,number:5,name:'Lounge',x1:-14,z1:6,x2:-4,z2:18,cx:-9,cz:12,px:-9,pz:9.5},
   {id:6,number:6,name:'Swimming Pool',x1:-4,z1:-18,x2:10,z2:-6,cx:3,cz:-12,px:7.4,pz:-8.6},
   {id:7,number:7,name:'Dining Hall',x1:-4,z1:6,x2:10,z2:18,cx:3,cz:12,px:6.5,pz:9.5},
   {id:8,number:8,name:'Galley Kitchen',x1:10,z1:-18,x2:21,z2:-6,cx:15.5,cz:-12,px:15.5,pz:-9},
   {id:9,number:9,name:'Lifeboats',x1:10,z1:6,x2:21,z2:18,cx:15.5,cz:12,px:15.5,pz:9},
   {id:10,number:10,name:'Engine Room',x1:21,z1:-18,x2:30,z2:-2,cx:25.5,cz:-10,px:23.4,pz:-10},
   {id:11,number:11,name:'Water Pump',x1:21,z1:-2,x2:30,z2:8,cx:25.5,cz:3,px:23.5,pz:3},
   {id:12,number:12,name:'Propeller Deck',x1:21,z1:8,x2:30,z2:18,cx:25.5,cz:13,px:23.5,pz:13},
   {id:0,number:0,name:'Ship Atrium',x1:-6,z1:-6,x2:8,z2:6,cx:1,cz:0,px:0,pz:0},
   {id:100,number:0,name:'Fore Deck',x1:-19,z1:-6,x2:-6,z2:6,cx:-12.5,cz:0,pad:false},
   {id:101,number:0,name:'Aft Deck',x1:8,z1:-6,x2:21,z2:6,cx:14.5,cz:0,pad:false},
   {id:102,number:0,name:'Fore-Port Passage',x1:-19,z1:-11,x2:-14,z2:-6,cx:-16.5,cz:-8.5,pad:false},
   {id:103,number:0,name:'Fore-Starboard Passage',x1:-19,z1:6,x2:-14,z2:11,cx:-16.5,cz:8.5,pad:false}
  ],
  lines:[
   ['v',-24,-18,-11,[]],['h',-11,-30,-24,[]],
   ['v',-24,11,18,[]],['h',11,-30,-24,[]],
   ['v',-19,-11,11,[[0,1.95]]],
   ['h',-11,-24,-14,[[-21.5,1.85]]],
   ['h',11,-24,-14,[[-21.5,1.85]]],
   ['v',-14,-18,-6,[[-14.5,1.85]]],
   ['v',-14,6,18,[[14.5,1.85]]],
   ['h',-6,-19,21,[[-16.5,1.85],[-9,1.85],[2,1.95],[15.5,1.85]]],
   ['h',6,-19,21,[[-16.5,1.85],[-9,1.85],[2,1.95],[15.5,1.85]]],
   ['v',-6,-6,6,[[0,1.95]]],
   ['v',8,-6,6,[[0,1.95]]],
   ['v',-4,-18,-6,[[-12,1.85]]],
   ['v',-4,6,18,[[12,1.85]]],
   ['v',10,-18,-6,[[-12,1.85]]],
   ['v',10,6,18,[[12,1.85]]],
   ['v',21,-18,18,[[-10,1.85],[1,1.85],[13,1.85]]],
   ['h',-2,21,30,[[25.5,1.85]]],
   ['h',8,21,30,[[25.5,1.85]]]
  ],
  obstacles:[
   [-26.5,0,1.5,3.2,1.2,'table','#8c5d3a','Helm Console'],
   [-9,-13,2.0,1.3,1.1,'table','#c99b72','Cabin Suite Bed'],
   [-9,13,1.8,1.8,2.4,'pillar','#946542','Stage Pillar'],
   [2.0,-12.2,4.0,3.0,.35,'pool','#28aace','Swimming Pool'],
   [2.5,12.5,3.6,1.4,1.0,'table','#b8855c','Grand Dining Table'],
   [15.5,-13.5,2.4,1.2,1.1,'table','#b37c52','Galley Counter'],
   [15.5,13,2.0,1.3,1.4,'crate','#cc6f4e','Lifeboat Gear'],
   [26.8,-10.5,2.0,1.8,2.6,'machine','#516d91','Marine Turbine']
  ],
  links:{0:[1,6,7,11],1:[0,2,3],2:[1,4],3:[1,5],4:[2,6],5:[3,7],6:[0,4,8],7:[0,5,9],8:[6,10],9:[7,12],10:[8,11],11:[0,10,12],12:[9,11]},
  spots:[
   ["Radio Room", -21.2, 15.8, "Log Morse Dispatch", 45, -1, 3, "Log Morse Dispatch · Radio Room"],
   ["Galley Kitchen", 12.4, -15.6, "Check Pantry Fridge", 46, -1, 8, "Check Pantry Fridge · Galley Kitchen"],
   ["Water Pump", 26.2, 5.2, "Wire Pump Relays", 47, -1, 11, "Wire Pump Relays · Water Pump"],
   ["Galley Kitchen", 18.4, -15.2, "Dress the Main Course", 48, -1, 8, "Dress the Main Course · Galley Kitchen"],
   ["VIP Cabins", -11.5, -15.6, "Check Boarding Passes", 49, -1, 4, "Check Boarding Passes · VIP Cabins"],
   ["Propeller Deck", 27.2, 14.8, "Clear Intake Grate", 50, -1, 12, "Clear Intake Grate · Propeller Deck"],
   ["Radar Deck", -21.2, -15.8, "Sync Doppler Sweep", 51, -1, 2, "Sync Doppler Sweep · Radar Deck"],
   ["Swimming Pool", 6.8, -14.6, "Route Pool Circulation", 52, -1, 6, "Route Pool Circulation · Swimming Pool"],
   ["Lifeboats", 12.6, 8.6, "Inventory Rations", 53, -1, 9, "Inventory Rations · Lifeboats"],
   ["Control Bridge", -27.5, -6.2, "Plot Ocean Heading", 54, -1, 1, "Plot Ocean Heading · Control Bridge"],
   ["Dining Hall", -1.2, 15.4, "Plate Captain Dessert", 55, -1, 7, "Plate Captain Dessert · Dining Hall"],
   ["Engine Room", 27.2, -14.8, "Prime Steam Turbines", 56, -1, 10, "Prime Steam Turbines · Engine Room"],
   ["Lifeboats", 12.4, 15.6, "Load Flare Packs", 57, -1, 9, "Load Flare Packs · Lifeboats"],
   ["Lounge", -11.4, 15.8, "Tune Grand Piano", 58, -1, 5, "Tune Grand Piano · Lounge"],
   ["Lifeboats", 18.4, 15.4, "Check Davit Winches", 59, -1, 9, "Check Davit Winches · Lifeboats"]
  ]
 }),

 // 4: Toy Factory — Conveyor Ring + Warehouse Maze (100 x 100)
 makeMap({
  name:'Toy Factory',accent:'#ff9d79',w:25,h:25,style:4,hubName:'Clock Plaza',
  zones:[
   {id:1,number:1,name:'Control Centre',x1:-25,z1:-25,x2:-9,z2:-16,cx:-17,cz:-20.5,px:-14,pz:-18.2},
   {id:2,number:2,name:'Paint Shop',x1:-9,z1:-25,x2:8,z2:-16,cx:-.5,cz:-20.5,px:-.5,pz:-18.2},
   {id:3,number:3,name:'Mold Press',x1:8,z1:-25,x2:25,z2:-16,cx:16.5,cz:-20.5,px:13.5,pz:-18.2},
   {id:4,number:4,name:'Workshop',x1:16,z1:-16,x2:25,z2:0,cx:20.5,cz:-8,px:18.2,pz:-8},
   {id:5,number:5,name:'Stuffing Bay',x1:16,z1:0,x2:25,z2:14,cx:20.5,cz:7,px:18.2,pz:7},
   {id:6,number:6,name:'Dispatch Dock',x1:16,z1:14,x2:25,z2:25,cx:20.5,cz:19.5,px:18.0,pz:16.8},
   {id:7,number:7,name:'Packaging Room',x1:-2,z1:16,x2:16,z2:25,cx:7,cz:20.5,px:6,pz:18.2},
   {id:8,number:8,name:'Storage Warehouse',x1:-25,z1:16,x2:-2,z2:25,cx:-13.5,cz:20.5,px:-11,pz:18.2},
   {id:9,number:9,name:'Quality Lab',x1:-25,z1:3,x2:-16,z2:16,cx:-20.5,cz:9.5,px:-18.2,pz:9.5},
   {id:10,number:10,name:'Production Floor',x1:-25,z1:-16,x2:-16,z2:3,cx:-20.5,cz:-6.5,px:-18.2,pz:-6.5},
   {id:0,number:0,name:'Clock Plaza',x1:-6,z1:-6,x2:6,z2:6,cx:0,cz:0,px:0,pz:0},
   {id:100,number:0,name:'North Conveyor Line',x1:-16,z1:-16,x2:16,z2:-6,cx:0,cz:-11,pad:false},
   {id:101,number:0,name:'East Conveyor Line',x1:6,z1:-6,x2:16,z2:6,cx:11,cz:0,pad:false},
   {id:102,number:0,name:'South Conveyor Line',x1:-16,z1:6,x2:16,z2:16,cx:0,cz:11,pad:false},
   {id:103,number:0,name:'West Conveyor Line',x1:-16,z1:-6,x2:-6,z2:6,cx:-11,cz:0,pad:false}
  ],
  lines:[
   ['h',-6,-16,16,[[-11,1.9],[0,1.95],[11,1.9]]],
   ['h',6,-16,16,[[-11,1.9],[0,1.95],[11,1.9]]],
   ['v',-6,-6,6,[[0,1.95]]],
   ['v',6,-6,6,[[0,1.95]]],
   ['h',-16,-25,25,[[-14,1.85],[0,1.9],[13,1.85]]],
   ['v',-16,-16,16,[[-11,1.85],[9.5,1.85]]],
   ['v',16,-16,25,[[-8,1.85],[10,1.85],[20.5,1.85]]],
   ['h',16,-25,16,[[-11,1.85],[6,1.85]]],
   ['h',14,16,25,[[20.5,1.85]]],
   ['v',-9,-25,-16,[]],
   ['v',8,-25,-16,[]],
   ['h',0,16,25,[]],
   ['v',-2,16,25,[]],
   ['h',3,-25,-16,[[-20.5,1.85]]]
  ],
  obstacles:[
   [-4,-11,6.5,1.4,1.1,'conveyor','#6a7ec9','Assembly Belt N'],
   [11,0,1.4,4.8,1.1,'conveyor','#6a7ec9','Assembly Belt E'],
   [-2,11,6.5,1.4,1.1,'conveyor','#6a7ec9','Assembly Belt S'],
   [-17.5,-21,1.8,1.8,2.5,'pillar','#754e8c','Control Tower'],
   [-.5,-21,2.4,1.3,1.2,'machine','#d46e8f','Paint Mixer'],
   [17,-21,2.0,1.5,1.4,'machine','#cf8953','Hydraulic Press'],
   [-19,21,2.0,2.0,2.6,'crate','#b8749c','Plushie Pallet A'],
   [-8,21.5,1.8,1.8,2.6,'crate','#8a9ad9','Plushie Pallet B'],
   [6.5,21,2.2,1.2,1.1,'table','#c97397','Gift Wrap Bench'],
   [20.5,20.5,1.8,1.8,2.4,'crate','#cc8a5c','Shipping Stack']
  ],
  links:{0:[2,4,7,10],1:[0,2,10],2:[1,3,0],3:[2,4],4:[0,3,5],5:[4,6],6:[5,7],7:[0,6,8],8:[7,9],9:[8,10],10:[0,1,9]},
  spots:[
   ["Control Centre", -22.2, -22.2, "Boot Factory Console", 60, -1, 1, "Boot Factory Console · Control Centre"],
   ["Paint Shop", -6.2, -22.4, "Mix Pastel Glazes", 61, -1, 2, "Mix Pastel Glazes · Paint Shop"],
   ["Storage Warehouse", -4.6, 22.6, "Wire Forklift Charger", 62, -1, 8, "Wire Forklift Charger · Storage Warehouse"],
   ["Stuffing Bay", 22.2, 11.2, "Tie a Ribbon Bow", 63, -1, 5, "Tie a Ribbon Bow · Stuffing Bay"],
   ["Storage Warehouse", -13.6, 22.4, "Pair Plush Stock", 64, -1, 8, "Pair Plush Stock · Storage Warehouse"],
   ["Production Floor", -18.6, 0.4, "Clear Jammed Gears", 65, -1, 10, "Clear Jammed Gears · Production Floor"],
   ["Workshop", 18.6, -3.4, "Sync Music Box Reed", 66, -1, 4, "Sync Music Box Reed · Workshop"],
   ["Mold Press", 21.2, -18.6, "Clamp the Steam Mold", 67, -1, 3, "Clamp the Steam Mold · Mold Press"],
   ["Storage Warehouse", -22.4, 18.6, "Index Crate Shelves", 68, -1, 8, "Index Crate Shelves · Storage Warehouse"],
   ["Workshop", 22.2, -3.2, "Calibrate Spring Gears", 69, -1, 4, "Calibrate Spring Gears · Workshop"],
   ["Quality Lab", -22.2, 13.4, "Inspect Stitch Seams", 70, -1, 9, "Inspect Stitch Seams · Quality Lab"],
   ["Stuffing Bay", 22.2, 3.4, "Fill Cloud Plushies", 71, -1, 5, "Fill Cloud Plushies · Stuffing Bay"],
   ["Dispatch Dock", 22.4, 16.4, "Scan Parcel Barcodes", 72, -1, 6, "Scan Parcel Barcodes · Dispatch Dock"],
   ["Packaging Room", 1.2, 22.4, "Fold Gift Cartons", 73, -1, 7, "Fold Gift Cartons · Packaging Room"],
   ["Quality Lab", -22.2, 6.4, "Test Bounce Springs", 74, -1, 9, "Test Bounce Springs · Quality Lab"]
  ]
 }),
 // Snowy Base. Two glacier wings and a north/south hangar around the warming lodge.
 makeMap({
  name:'Snowy Base',accent:'#77faff',w:23,h:21,style:5,hubName:'Aurora Lodge',
  zones:[
   ['Aurora Lodge',-8,-6,8,6,0,0],['Ice Reactor',-23,-21,-8,-6,-11,-10],
   ['Gift Hangar',-8,-21,8,-6,0,-9],['Snow Yard',8,-21,23,-6,11,-10],
   ['Sky Array',8,-6,23,0,11,-3],['Polar Clinic',8,0,23,6,11,3],
   ['Rocket Port',8,6,23,21,12,10],['Sled Garage',-8,6,8,21,0,10],
   ['Frozen Lake',-23,6,-8,21,-12,10],['Cocoa Lab',-23,0,-8,6,-11,3],
   ['Beacon Ridge',-23,-6,-8,0,-18,-3]
  ].map(([name,x1,z1,x2,z2,px,pz],id)=>({name,id,number:id,x1,z1,x2,z2,px,pz,cx:(x1+x2)/2,cz:(z1+z2)/2})),
  lines:[
   ...[-8,8].map(x=>['v',x,-21,21,[[-14],[-3,1.55],[3,1.55],[14]]]),
   ...[-6,6].map(z=>['h',z,-23,23,[[-16],[0],[16]]]),
   ['h',0,-23,-8,[[-16]]],['h',0,8,23,[[16]]]
  ],
  links:{0:[2,4,7,9],1:[10,2],2:[1,0,3],3:[2,4],4:[3,0,5],5:[4,6],6:[5,7],7:[6,0,8],8:[7,9],9:[8,0,10],10:[9,1]},
  obstacles:[
   [-16,-14,3,3,3.4,'ice'],[4,-14,3,3,2,'gift'],[16,-14,3,3,3,'snow'],
   [16,-3,2,2,2.8,'ice'],[15,3,2,2,2,'gift'],[16,14,3,3,5,'rocket'],
   [-4,14,3,3,2,'gift'],[-16,14,3,3,3,'pine'],[-15,3,2,2,2,'snow'],[-15,-3,2,2,3,'pine'],
   [-5,-4,2.4,2.4,3.6,'pine'],[5,4,2.4,2.4,3.6,'pine'],[5,-4,2,2,2,'gift'],[-5,4,2,2,2,'snow']
  ],
  spots:[
   [1,-19,-17,'Fix the Ice Reactor'],[2,-5,-16,'Collect Winter Gifts'],[3,19,-17,'Build a Snowman'],
   [4,20,-3,'Activate the Aurora'],[5,20,3,'Warm the Rescue Packs'],[6,20,18,'Launch the Snow Rocket'],
   [7,4,16,'Balance the Sled'],[8,-20,17,'Cut the Ice Bridge'],[9,-20,3,'Brew Polar Cocoa'],
   [10,-20,-3,'Light the Ridge'],[0,4,0,'Tune the Frost Bells'],[2,1,-18,'Sort the Sleigh Mail'],
   [7,-4,18,'Wax the Runners'],[3,12,-18,'Trace a Snowflake'],[1,-12,-18,'Vent the Cryo Tank']
  ].map(([room,x,z,title],i)=>[['Aurora Lodge','Ice Reactor','Gift Hangar','Snow Yard','Sky Array','Polar Clinic','Rocket Port','Sled Garage','Frozen Lake','Cocoa Lab','Beacon Ridge'][room],x,z,title,75+i,-1,room,title])
 })
]
const colors=['#ff9ec4','#89c4ff','#a5efc5','#ffe078','#bfa2ff','#4c475a','#fff8f4','#ff9d76'];
const closet={species:['Bunny','Panda','Cat','Bear','Duck','Sheep'],color:colors,pattern:['Plain','Snow bib','Freckles','Blaze'],eyes:['Sparkle','Ocean','Starry','Happy'],face:['Smile','Cat smile','Wink joy','Playful'],hat:['None','Sprout','Cap','Crown','Halo'],glasses:['None','Round','Shades','Stardust'],accessory:['None','Scarf','Bow tie','Backpack','Headphones'],outfit:['Signature','Pink Hoodie','Sky Hoodie','Royal Cape','Star Hoodie']};
const basic=Object.fromEntries(Object.keys(closet).map(k=>[k,0]));
function need(k,i){return ['hat','glasses','accessory','outfit'].includes(k)&&i>=3?i-1:1}
const dist=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
function solid(m,x,z,pad=.57,progress=Infinity){
 if(Number.isFinite(progress)&&sealed(m,x,z,pad,progress))return true
 const map=maps[m];if(!map)return false
 const [,,w,h,spots,walls,meta]=map
 if(Math.abs(x)>w-pad||Math.abs(z)>h-pad)return true
 for(const [x1,z1,x2,z2] of meta.voids)if(x>x1-pad&&x<x2+pad&&z>z1-pad&&z<z2+pad)return true
 for(const [a,c,u,v] of walls)if(Math.abs(x-a)<u/2+pad&&Math.abs(z-c)<v/2+pad)return true
 for(const [ox,oz,ow,od] of meta.obstacles)if(Math.abs(x-ox)<ow/2+pad&&Math.abs(z-oz)<od/2+pad)return true
 const radius=.92+pad
 for(const [,a,c] of spots)if((x-a)**2+(z-c)**2<radius*radius)return true
 return false
}
function sightBlocked(m,x,z){
 const map=maps[m];if(!map)return false
 const [,,w,h,,walls,meta]=map
 if(Math.abs(x)>w||Math.abs(z)>h)return true
 for(const [x1,z1,x2,z2] of meta.voids)if(x>=x1&&x<=x2&&z>=z1&&z<=z2)return true
 for(const [a,c,u,v] of walls)if(Math.abs(x-a)<u/2&&Math.abs(z-c)<v/2)return true
 for(const [ox,oz,ow,od,oh] of meta.obstacles)if(oh>=2.2&&Math.abs(x-ox)<ow/2&&Math.abs(z-oz)<od/2)return true
 return false
}
function clearLine(m,a,b,pad=.57,progress=Infinity){
 const dx=b.x-a.x,dz=b.z-a.z,d=Math.hypot(dx,dz)
 const n=Math.max(1,Math.ceil(d*6))
 for(let i=1;i<=n;i++){
  const f=i/n,x=a.x+dx*f,z=a.z+dz*f
  if(pad>0?solid(m,x,z,pad,progress):sightBlocked(m,x,z))return false
 }
 return true
}
function clearMove(m,a,b,progress=0){
 if(clearLine(m,a,b,.535,progress))return true
 if(clearLine(m,a,{x:b.x,z:a.z},.535,progress)&&clearLine(m,{x:b.x,z:a.z},b,.535,progress))return true
 if(clearLine(m,a,{x:a.x,z:b.z},.535,progress)&&clearLine(m,{x:a.x,z:b.z},b,.535,progress))return true
 return false
}
function dealMissions(m,uids,randFn){
 const deck=maps[m][4].map((_,i)=>i)
 for(let i=deck.length-1;i>0;i--){
  const j=randFn(i+1)
  ;[deck[i],deck[j]]=[deck[j],deck[i]]
 }
 return Object.fromEntries(uids.map((uid,i)=>[uid,deck.slice(i).concat(deck.slice(0,i))]))
}
// A board is derived solely from its move log. Both transports replay the same
// moves, including disabled choices, before crediting a finished station.
function rocketIce(h){
 return h.reduce((mask,k,i)=>k===2?mask:(mask&~(1<<k))|(i===0?1:0),3)
}
function workshop(kind,h){
 const n=h.length,last=h[n-1],count=i=>h.filter(k=>k===i).length
 const sum=weights=>h.reduce((v,k)=>v+weights[k],0)
 const limit=({19:4,22:4,28:3,29:3,35:4,38:2,39:2,40:2,44:4,45:7,46:4,49:4,55:5,57:4,58:3,61:4,63:5,72:6,75:6,76:4,77:4,80:10,82:5,83:6,85:5,86:5,87:5,88:6,89:5})[kind]||32
 const show=(goal,status,keys,won,columns=2)=>({goal,status,keys:n>=limit&&!won?keys.map(()=>''):keys,won,columns})
 const flip=(masks,init=0)=>h.reduce((v,k)=>v^masks[k],init)
 const chips=(bits,len,a,b)=>Array.from({length:len},(_,i)=>bits&(1<<i)?a:b)
 const grid=(size,fn)=>Array.from({length:size},(_,j)=>fn(j))
 const path=route=>h.every((k,i)=>route[i]===k)&&n===route.length
 const [a,b,c]=[count(0),count(1),count(2)]
 switch(kind){
  // Mansion — haunted objects, each with its own curse.
  case 15:{
   const lit=flip([3,7,14,12],0)
   return show('Light every candle. A flame also toggles its neighbors.','Banquet candles',chips(lit,4,'🔥','🕯'),lit===15,4)
  }
  case 16:{
   const heat=a+2*b-c
   return show('Brew two herbs and one moonstone. Stir to cool the potion to 2.','Herbs '+a+' / 2 · Stone '+b+' / 1 · Heat '+heat,[a<2?'🌿 Herb +1':'',b<1?'🌙 Stone +2':'',heat>0?'Stir −1':''],a===2&&b===1&&heat===2,3)
  }
  case 17:{
   const row=h.reduce((r,k)=>{[r[k],r[k+1]]=[r[k+1],r[k]];return r},['Dusk','Night','Dawn','Noon'])
   return show('Restore the day from dawn to night. Swap neighboring paintings.',row.join('  ›  '),['1 ↔ 2','2 ↔ 3','3 ↔ 4'],row.join('')==='DawnNoonDuskNight',3)
  }
  case 18:{
   const seals=flip([5,3,9,10])
   return show('Break the two inner seals. Leave the outer wax intact.',chips(seals,4,'○','🔒').join('  '),['Claw 1+3','Fang 2+3','Wing 1+4','Eye 2+4'],seals===6&&n>=1)
  }
  case 19:{
   const ledger=[13,31,17,29,31,13]
   const suspects=h.map(k=>ledger[k])
   return show('Strike both entries of each duplicated debt.',suspects.join(' · ')||'Pick four debts',ledger.map((v,j)=>h.includes(j)?'':'£'+v),n===4&&suspects.every(v=>v===13||v===31),3)
  }
  case 20:{
   const lit=h.indexOf(2),air=a-b
   return show('Open the draft to 3, spark the pilot, then close one notch.',(lit<0?'Cold':'Burning')+' · Draft '+air,[lit<0?'Open +1':'',air?'Close −1':'',air===3&&lit<0?'Spark':''],lit>=0&&air===2,3)
  }
  case 21:{
   const slot=sum([2,-1,0]),bolt=h.includes(2)
   return show('Move the shelf to slot 3, lift the latch, then slide to 5.',grid(6,j=>j===slot?'📚':j===3?'⚿':'·').join('   '),[slot<=(bolt?3:1)?'Slide +2':'',slot>0?'Back −1':'',slot===3&&!bolt?'Lift latch':''],slot===5&&bolt,3)
  }
  case 22:{
   const sound=h.map(k=>['♩','♫','—'][k]).join(' ')
   return show('Ring the chapel call. Long, rest, short, short.',sound||'♫   —   ♩   ♩',['♩ Short','♫ Long','— Rest'],path([1,2,0,0]),3)
  }
  case 23:{
   const stack=h.reduce((r,k)=>k===0?[...r.slice(1),r[0]]:[...r].reverse(),['Fog','Ice','Ash','Bat'])
   return show('Stack the titles A–Z by cycling or reversing the shelf.',stack.join(' · '),['First to last','Reverse'],stack.join('')==='AshBatFogIce')
  }
  case 24:{
   const hour=(5+a+3*b)%12,minute=a*15%60
   return show('Turn back the curse at exactly midnight. The small key advances both hands.',(hour||12)+':'+String(minute).padStart(2,'0'),['+1 h 15 min','+3 hours'],!hour&&!minute)
  }
  case 25:{
   const pos=last??0
   return show('Trace the bone trail from the top left. Visit all nine tiles once, never diagonally.',(n+1)+' / 9 bones',grid(9,j=>j===pos?'':j===0||h.includes(j)?'':Math.abs(j%3-pos%3)+Math.abs(Math.floor(j/3)-Math.floor(pos/3))===1?'✧':''),n===8,3)
  }
  case 26:{
   const gap=a+b
   return show('Pry both hinges evenly to 3. A side may lead by one notch.','Left '+a+'   ◈   Right '+b,[a<=b?'Left wedge':'',b<=a?'Right wedge':''],gap===6)
  }
  case 27:{
   const gaze=[(1+a+b)%3,(2+b+c)%3,(a+c)%3]
   return show('Make all three portraits look forward. Each whisper turns two heads.',gaze.map(v=>['←','●','→'][v]).join('       '),['Left + right','Left + middle','Middle + right'],gaze.every(v=>v===1),3)
  }
  case 28:{
   const plates=[2,3,5,7,9]
   return show('Weigh down the tomb with three tablets totaling 14.',sum(plates)+' / 14 · '+n+' tablets',plates.map((w,j)=>h.includes(j)?'':w+' kg'),n===3&&sum(plates)===14,3)
  }
  case 29:{
   const dust=h.reduce((v,k)=>v&~[7,56,448,73,146,292][k],341)
   return show('Sweep the five webs in three strokes.',chips(dust,9,'✳','·').map((v,j)=>v+(j%3===2?'\n':'   ')).join(''),['Top','Middle','Bottom','Left','Center','Right'],!dust&&n<=3,3)
  }
  // Laboratory — instrument readings and experiments.
  case 30:{
   const p=14-3*a+b,t=2+a-b
   return show('Stabilize pressure at 8 and temperature at 4.','Pressure '+p+' · Temp '+t,['Bleed −3 / +1','Chill +1 / −1'],p===8&&t===4)
  }
  case 31:{
   const [x,y]=h.reduce(([x,y],k)=>k===0?[5,y]:k===1?[x,0]:[x-Math.min(x,3-y),Math.min(3,x+y)],[0,0])
   return show('Measure 4 ml in flask A using a 3 ml flask B.','A '+x+' / 5 ml   ·   B '+y+' / 3 ml',['Fill A','Empty B','Pour A → B'],x===4,3)
  }
  case 32:{
   const bins=[1,2,4,8,16,32],value=flip(bins)
   return show('Repair the register. Set its decimal output to 43.',value+' / 43',bins.map(bit=>(value&bit?'ON ':'OFF ')+bit),value===43,3)
  }
  case 33:{
   const growth=h.reduce(([water,leaves],k)=>k===0?[water+2,leaves]:[water-1,leaves+1],[0,0])
   return show('Grow four leaves. Each light cycle consumes one drop.','💧 '+growth[0]+'   🌱 '+growth[1]+' / 4',[growth[0]<2?'Mist +2':'',growth[0]?'Light cycle':''],growth[1]===4)
  }
  case 34:{
   const mag=[1,2,4][a%3],focus=1+b-c
   return show('Find the sharp image at 4× and focal depth 3.',mag+'×   '+(focus===3?'◉':'◎')+'   Depth '+focus,['Lens','Depth +','Depth −'],mag===4&&focus===3,3)
  }
  case 35:{
   const charge=h.reduce((v,k)=>k===0?Math.floor(v/2):v-3,29)
   return show('Ground the coil at exactly 0 in four pulses or fewer. Halves round down.',charge+' kV · '+n+' / 4',['Split ÷2','Vent −3'],charge===0&&n<=4)
  }
  case 36:{
   const phase=(a*2+5*b)%9
   return show('Shift the scan peak onto sample 6. Pulses wrap at 9.',grid(9,j=>j===phase?'▲':j===6?'◇':'·').join('  '),['Short +2','Long +5'],phase===6)
  }
  case 37:{
   const ports=flip([1,2,4]),vac=h.includes(3)
   return show('Isolate B. Evacuate A and C together, then seal all three.',vac?'Vacuum held':'Awaiting vacuum',[...chips(ports,3,'Open','Shut').map((v,j)=>'ABC'[j]+' '+v),ports===5&&!vac?'Evacuate':''],vac&&ports===0)
  }
  case 38:{
   const rates=[68,74,114,82,49,90]
   return show('Flag readings outside 60–100 bpm.',n+' alarms marked',rates.map((v,j)=>h.includes(j)?'':v+' bpm'),n===2&&h.includes(2)&&h.includes(4),3)
  }
  case 39:{
   const occupied=[0,2,...h]
   return show('Slots 1 and 3 are filled. Load their opposites on the six-slot rotor.',occupied.length+' / 4 loaded',grid(6,j=>occupied.includes(j)?'':'Slot '+(j+1)),n===2&&h.includes(3)&&h.includes(5),3)
  }
  case 40:{
   const base='GATTAC',mutant='GCTTGC'
   return show('Mark the two changed letters.',base.split('').join('   ')+'  reference',grid(6,j=>h.includes(j)?'':mutant[j]+' · '+(j+1)),n===2&&h.includes(1)&&h.includes(4),3)
  }
  case 41:{
   const temp=h.reduce((v,k)=>k===0?v-8:-v,6)
   return show('Reach −22°C. Each coolant capsule lowers the chamber by 8°C.',temp+' °C',['Cool −8','Invert sign'],temp===-22)
  }
  case 42:{
   const filter=h.reduce((v,k)=>k===0?v-2:v*2,7)
   return show('Remove particles in pairs. Duplicate the final odd particle to catch it.',filter+' particles',[filter>1?'Filter pair':'',!b?'Duplicate':''],filter===0&&b===1)
  }
  case 43:{
   const trays=[a+b,b+c,c+a]
   return show('Warm trays A, B, C to 3, 2, 3 heat units.',trays.join('    ·    '),['A+C','A+B','B+C'],trays.join()==='3,2,3',3)
  }
  case 44:{
   const cells=h.reduce((v,k)=>k===0?v*2:v+1,1)
   return show('Grow 10 cells in four cycles.',cells+' cells · '+n+' / 4',['Divide ×2','Seed +1'],cells===10&&n<=4)
  }
  // Cruise ship — chart work, passenger service and deck operations.
  case 45:{
   const signal=h.map(k=>['•','—',' / '][k]).join('')
   return show('Transmit OK in Morse. O = ——— and K = —•—. Separate the letters.',signal||'Radio ready',['Dot •','Dash —','Letter gap'],signal==='——— / —•—',3)
  }
  case 46:{
   const stock=['Fish','Cream','Fruit','Juice']
   const bins=['Ice','Chill','Cool']
   return show('Ice the fish, chill dairy and drinks, and keep fruit cool.',stock[n]||'Pantry sorted',bins,path([0,1,2,1]),3)
  }
  case 47:{
   const circuit=h.reduce((v,k)=>k===2?v.slice().reverse():v.map((x,j)=>j===k?1-x:x),[0,0])
   return show('Start the port pump, cross the leads, then power both. The starboard fuse is missing.',circuit.map(x=>x?'⚡':'○').join('       '),['Port fuse','', 'Cross leads'],circuit.every(Boolean),3)
  }
  case 48:{
   const dish=['Rice','Fish','Herb','Lemon']
   return show('Build a rice base, lay the fish on top, then add both garnishes.',h.map(k=>dish[k]).join(' + ')||'Empty plate',dish.map((v,j)=>h.includes(j)||j>n&&n<2?'':v),n===4)
  }
  case 49:{
   const passes=['B-14 · Aft','A-14 · Bow','B-12 · Aft','A-12 · Aft']
   return show('Board deck B, aft cabins only. Reject the others.',passes[n]||'Manifest closed',['Board','Reject'],path([0,1,0,1]))
  }
  case 50:{
   const grate=h.reduce((r,k)=>r.map((v,j)=>j===k?v-1:v),[3,1,2])
   return show('Clear seaweed from the tallest pile first to prevent a backflow.',grate.map(x=>'≋'.repeat(x)||'✓').join('     '),grate.map((v,j)=>v&&v===Math.max(...grate)?'Rake '+(j+1):''),grate.every(x=>!x),3)
  }
  case 51:{
   const angle=(a+3*b)%8,found=h.reduce(([p,f],k)=>k===2?[p,f|(1<<p)]:[(p+(k?3:1))%8,f],[0,0])[1]
   return show('Record echoes NE, S and NW. The scanner turns clockwise.', ['N','NE','E','SE','S','SW','W','NW'][angle]+' · '+c+' echoes',['+45°','+135°',[1,4,7].includes(angle)&&!(found&(1<<angle))?'Record':''],found===146,3)
  }
  case 52:{
   const [pool,tank]=h.reduce(([x,y],k)=>k===0?[x-1,y+1]:k===1?[x,y-1]:[x+2,y],[4,0])
   return show('Drain all four units through the filter. The filter holds two.','Pool '+pool+'   ·   Filter '+tank,[pool&&tank<2?'Pump':'',tank?'Clean filter':''],!pool&&!tank)
  }
  case 53:{
   const left=6-a-2*b,right=6-2*c
   return show('Give each boat 6 rations. A serves one, B and C serve two. Alternate boats.', 'Port needs '+left+' · Starboard needs '+right,[last===2||!n?'A → Port':'',last===2||!n?'B → Port':'',last!==2?'C → Starboard':''],!left&&!right,3)
  }
  case 54:{
   const [x,y,d]=h.reduce(([x,y,d],k)=>k===2?[x+[0,1,0,-1][d],y+[-1,0,1,0][d],d]:[x,y,(d+(k?1:3))%4],[0,2,0])
   const chart=grid(9,j=>j===3*y+x?'↑→↓←'[d]:j===2?'⚑':j===4?'✖':'·')
   const nx=x+[0,1,0,-1][d],ny=y+[-1,0,1,0][d]
   return show('Pilot the ship to the flag. Avoid the reef.',chart.map((v,j)=>v+(j%3===2?'\n':'    ')).join(''),['Port ↶','Right ↷',nx>=0&&ny>=0&&nx<3&&ny<3&&!(nx===1&&ny===1)?'Sail':''],x===2&&y===0,3)
  }
  case 55:{
   const flavors=['🍓','🍋','🍫']
   return show('Plate a mirrored fruit fan with chocolate in the middle. Use each fruit twice.',h.map(k=>flavors[k]).join(' ')||'Fruit · Fruit · Chocolate · Fruit · Fruit',flavors,n===5&&h[0]===h[4]&&h[1]===h[3]&&a===2&&b===2&&h[2]===2,3)
  }
  case 56:{
   const pressure=3*a-2*b
   return show('Give the turbine three strokes. Never exceed pressure 5.',pressure+' bar · '+b+' / 3 strokes',[pressure<=2?'Stoke +3':'',pressure>=2?'Drive −2':''],b===3&&!pressure)
  }
  case 57:{
   const colors=['Red','White','Orange']
   return show('Load two red flares separated by white. Finish with orange.',h.map(k=>colors[k]).join(' · ')||'Four empty slots',colors.map((v,j)=>last===j?'':v),path([0,1,0,2]),3)
  }
  case 58:{
   const keys=['C','D','E','F','G','A','B']
   return show('Play a C major chord. Start at C and skip one key between notes.',h.map(k=>keys[k]).join('    ')||'♪',keys,path([0,2,4]),4)
  }
  case 59:{
   const drop=[a+2*c,b+2*c]
   return show('Lower both hooks to mark 5. The shared crank lowers both by 2 and works twice.',drop.map(x=>'│'.repeat(x)+'⚓ '+x).join('\n'),[a<=b?'Bow +1':'',b<=a?'Stern +1':'',c<2?'Crank':''],drop.every(x=>x===5),3)
  }
  // Toy factory — moving belts, molds, stitching and assembly.
  case 60:{
   const bots=h.reduce((v,k)=>k===0?((v<<1)|(v>>3))&15:v|1,0)
   return show('Wake the four robots. The charger reaches only the first slot.',chips(bots,4,'🤖','○').join(' '),['Rotate belt','Charge slot 1'],bots===15)
  }
  case 61:{
   const pigments=['Red','Blue','White','Yellow']
   return show('Make lavender. Mix one red drop, one blue and two white.',h.map(k=>['🔴','🔵','⚪','🟡'][k]).join(' ')||'4 drops',pigments,n===4&&a===1&&b===1&&c===2)
  }
  case 62:{
   const plugs=h.reduce((v,k)=>k===0?[v[1],v[2],v[0]]:v.map(x=>-x),[-1,1,-1])
   return show('Fit the socket  +  +  − . Move the harness or reverse all polarities.',plugs.map(v=>v>0?'⊕':'⊖').join('     '),['Shift pins','Reverse'],plugs.join()==='1,1,-1')
  }
  case 63:{
   const ribbon=['Cross','Loop','Wrap','Pull']
   return show('Cross the ribbons. Make a loop, wrap it, make a second loop and pull.',h.map(j=>ribbon[j]).join(' › ')||'🎀',ribbon,path([0,1,2,1,3]))
  }
  case 64:{
   const toys=['🐼','🐰','🐻'],pairs=['🐰','🐻','🐼']
   return show('Move the right-hand rack to match the three plushies.',toys.map((v,j)=>v+'  ↔  '+pairs[(j+a)%3]).join('\n'),['Shift rack','Pack sets'],a%3===2&&last===1)
  }
  case 65:{
   const teeth=[3,1,4,2],held=teeth.filter((_,i)=>!h.includes(i))
   return show('Free the gears from the outside in. Only exposed end gears move.',held.join('   ⚙   '),teeth.map((v,j)=>held.includes(v)&&(held[0]===v||held.at(-1)===v)?'Gear '+v:''),!held.length)
  }
  case 66:{
   const pitch=h.reduce((v,k)=>k===0?v*2:v-1,3)
   return show('Tune the music reed from 3 to 9 with a doubler and a file.',pitch+' ♪',['Double pitch','File −1'],pitch===9)
  }
  case 67:{
   const state=h.reduce((v,k)=>k===0?v|1:k===1?v|2:k===2?v|4:v|8,0)
   return show('Seat both halves of the mold, clamp it, then release steam.',(state&4?'Clamped':'Open')+' · '+(a+b)+' halves',[!a?'Left mold':'',!b?'Right mold':'',a&&b&&!c?'Clamp':'',c?'Steam':''],state===15)
  }
  case 68:{
   const queue=h.reduce((v,k)=>k===0?v.slice(1)+v[0]:v.slice(1),'BACD')
   const packed=h.reduce(([line,log],k)=>k===0?[line.slice(1)+line[0],log]:[line.slice(1),log+line[0]],['BACD',''])[1]
   return show('Ship the crates A B C D. Pack only from the front of the belt.',queue+' → '+(packed||'Empty'),['Send to back','Pack front'],packed==='ABCD')
  }
  case 69:{
   const l=(a*2+b)%6,r=(36-a+2*b)%6
   return show('Set the large gear to 5 and the small gear to 0. Both cycle 0–5.','⚙ '+l+'   ⚙ '+r,['Large +2 / −1','Small +1 / +2'],l===5&&r===0)
  }
  case 70:{
   const seam='╲╱╲╱╲╱'
   return show('Repair the seam. Alternate stitches from left to right, starting with ╲.',h.map(k=>k?'╱':'╲').join('')+'·'.repeat(Math.max(0,6-n)),['╲','╱'],h.map(k=>k?'╱':'╲').join('')===seam)
  }
  case 71:{
   const fill=h.reduce(([x,y],k)=>k===0?[x+3,y]:[x-1,y+1],[0,0])
   return show('Stuff the cloud to 4 and transfer 2 to the tail.', '☁ '+fill[0]+'   Tail '+fill[1],[a<2?'Fill +3':'',fill[0]?'Push to tail':''],fill[0]===4&&fill[1]===2)
  }
  case 72:{
   const code='▏▏█▏██',scan=h.map(k=>k?'█':'▏').join('')
   return show('Read the parcel code from right to left.',code+'\n'+(scan||'Scan here'),['Thin ▏','Wide █'],scan===[...code].reverse().join(''))
  }
  case 73:{
   const folded=h.reduce((v,k)=>k===0?[v[0]/2,v[1]]:k===1?[v[0],v[1]/2]:[v[1],v[0]],[8,6])
   return show('Fold a gift sheet into a 3 × 2 carton.',folded.join(' × '),[folded[0]%2===0?'Fold width':'',folded[1]%2===0?'Fold height':'','Turn'],folded[0]===3&&folded[1]===2,3)
  }
  // Snowy Base. The visible ice, cargo and equipment are derived from the same move history as verification.
  case 75:{
   const ice=3-a,charge=b*4
   return show('Thaw all 3 ice seals. Charge the core to 8, then start it.',ice+' frozen seals · '+charge+'/8 power',[ice?'Thaw seal':'',!ice&&charge<8?'Crystal +4':'',charge===8?'Start core':''],c===1,3)
  }
  case 76:{
   const gifts=['Red','Blue','Gold','Green']
   return show('Pack the gifts in sleigh order. Gold, Green, Red, Blue.',h.map(i=>gifts[i]).join(' › ')||'Empty sleigh',gifts.map((v,i)=>count(i)?'':v),path([2,3,0,1]))
  }
  case 77:{
   const parts=['Small','Large','Carrot','Medium']
   return show('Build from the largest snowball up. Add the carrot last.',h.map(i=>parts[i]).join(' › ')||'Fresh powder',parts.map((v,i)=>count(i)?'':v),path([1,3,0,2]))
  }
  case 78:{
   const bands=flip([3,6,4])
   return show('Light the entire aurora. Each lens toggles its listed bands.',chips(bands,3,'ON','off').join('  ·  '),['1 + 2','2 + 3','3'],bands===7,3)
  }
  case 79:return show('Warm the frozen rescue packs from −8°C to 2°C. Use both settings.',(-8+6*a-2*b)+'°C',['Heat +6','Snow −2'],6*a-2*b===10&&b>0)
  case 80:{
   const frozen=rocketIce(h)
   return show('Clear the rocket fins. A snow gust refreezes the left fin after the first spray. Launch when both are clear.', ['Left','Right'].map((v,j)=>v+(frozen&(1<<j)?' icy':' clear')).join(' · '),[frozen&1?'Spray left':'',frozen&2?'Spray right':'',!frozen?'Launch':''],last===2,3)
  }
  case 81:return show('Balance the supply sled with 13 kg on each runner.',(a*3+c)+' kg  ↔  '+(b*4+c)+' kg',['Left +3','Right +4','Both +1'],a*3+c===13&&b*4+c===13&&a>0,3)
  case 82:return show('Cross the frozen lake with 5 ice slabs spanning exactly 13 m.',n+'/5 slabs · '+(a+3*b)+'/13 m',['1 m ice','3 m ice'],n===5&&a+3*b===13)
  case 83:return show('Make polar cocoa with 2 milk, 1 cocoa and 3 marshmallows.',a+' milk · '+b+' cocoa · '+c+' mallows',['Milk','Cocoa','Mallow'],a===2&&b===1&&c===3,3)
  case 84:{
   const mask=flip([3,7,6],5)
   return show('Guide the snow patrol home. Light all 3 beacons. Each tap flips that beacon and its neighbours.',chips(mask,3,'Lit','Dark').join('  ·  '),['West','Ridge','East'],mask===7,3)
  }
  case 85:return show('Ring the frost bells. Low, Mid, High, Mid, Low.',h.map(i=>['High','Low','Mid'][i]).join(' · ')||'Bells ready',['High','Low','Mid'],path([1,2,0,2,1]),3)
  case 86:{
   const letters=['Polar bear','Penguin','Penguin','Reindeer','Penguin']
   return show('Sort sleigh mail. Bears and reindeer go north. Penguins go south.',n<5?'Letter '+(n+1)+'/5 · '+letters[n]:'Mail sorted',['North Pole','South Pole'],path([0,1,1,0,1]))
  }
  case 87:{
   const ready=a===2&&b===2
   return show('Wax both skis twice. Alternate sides starting on the right, then polish.', 'Left '+a+'/2 · Right '+b+'/2',[ready?'':'Left',ready?'':'Right',ready?'Polish':''],path([1,0,1,0,2]),3)
  }
  case 88:return show('Trace opposite snowflake tips in pairs. Start each pair with N, SE, then NE.',h.map(j=>['N','NE','SE','S','SW','NW'][j]).join(' · ')||'Six ice tips',['N','NE','SE','S','SW','NW'].map((v,i)=>count(i)?'':v),path([0,3,2,5,1,4]),3)
  case 89:{
   const pressure=40-7*a-2*b
   return show('Vent the cryo tank to 17 kPa in four releases, then seal it against frost.',pressure+' kPa · '+(a+b)+'/4 vents',[n<4?'Vent 7':'',n<4?'Bleed 2':'',n===4&&pressure===17?'Seal':''],c===1,3)
  }
  case 74:{
   const bounce=h.reduce(([t,y],k)=>k===0?[t+1,y]:[0,y+t*t],[0,0])
   return show('Bounce to 13 in two jumps. Height equals compression squared.', 'Spring '+bounce[0]+' · Height '+bounce[1]+' · Jumps '+b,[bounce[0]<4?'Compress':'',bounce[0]&&b<2?'Jump':''],bounce[1]===13&&b===2)
  }
 }
}
function checkWorkshop(kind,moves){
 if(!Array.isArray(moves)||!moves.length||moves.length>32)return false
 const history=[]
 for(const k of moves){
  const board=workshop(kind,history)
  if(!Number.isInteger(k)||!board||board.won||!board.keys[k])return false
  history.push(k)
 }
 return workshop(kind,history).won
}
function pipePorts(kind,rot){
 const r=((rot%4)+4)%4
 if(kind==='straight')return r%2===0?[1,0,1,0]:[0,1,0,1]
 return [[1,1,0,0],[0,1,1,0],[0,0,1,1],[1,0,0,1]][r]
}
function pipeFlow(layout,rot){
 const lit=Array(9).fill(false),q=[]
 if(pipePorts(layout[0][0],rot[0])[3]){lit[0]=true;q.push(0)}
 const dirs=[[-3,0,2],[1,1,3],[3,2,0],[-1,3,1]]
 while(q.length){
  const u=q.shift(),r=Math.floor(u/3),c=u%3,pu=pipePorts(layout[u][0],rot[u])
  for(const [d,o,op] of dirs){
   if(!pu[o])continue
   const v=u+d,nr=Math.floor(v/3),nc=v%3
   if(v<0||v>8||(Math.abs(nr-r)+Math.abs(nc-c))!==1||lit[v])continue
   if(pipePorts(layout[v][0],rot[v])[op]){lit[v]=true;q.push(v)}
  }
 }
 return {lit,solved:lit[8]&&!!pipePorts(layout[8][0],rot[8])[1]}
}
function buildChallenge(m,i,stage=0,randFn=n=>Math.floor(Math.random()*n)){
 const spot=maps[m]?.[4]?.[i]
 if(!spot)return null
 const kind=spot[4]
 if(kind>=15)return {i,kind,m,stage:0,minMs:1600}
 if(kind>=8){
  const n=[6,4,9,1,6,4,5][kind-8]
  let seq=Array.from({length:n},()=>randFn(4))
  if(kind===8||kind===14){
   seq=seq.map((_,j)=>j)
   for(let j=n-1;j>0;j--){
    const k=randFn(j+1)
    ;[seq[j],seq[k]]=[seq[k],seq[j]]
   }
  }
  if(kind===10||kind===12){seq=seq.map(x=>x%2);seq[0]=1;seq[1]=0}
  if(kind===11)seq=[7+randFn(9)]
  return {i,kind,m,stage:0,seq,minMs:2200}
 }
 if(kind===3){
  const seq=Array.from({length:4},()=>randFn(4))
  return {i,kind,m,stage:stage===1?1:0,seq,minMs:1600}
 }
 if(kind===0){
  const seq=Array.from({length:5},()=>randFn(4))
  const locks=Array.from({length:3},()=>1+randFn(3))
  return {i,kind,m,stage:0,seq,locks,minMs:2200}
 }
 if(kind===1){
  const seq=Array.from({length:4},()=>randFn(4))
  return {i,kind,m,stage:0,seq,holdMs:1600,minMs:2200}
 }
 if(kind===2){
  const seq=Array.from({length:4},()=>randFn(4))
  const relay=[1,0,1,0,1,0,1,0,1]
  return {i,kind,m,stage:0,seq,relay,minMs:2200}
 }
 if(kind===4){
  const syms=[0,0,1,1,2,2,3,3]
  for(let k=syms.length-1;k>0;k--){const j=randFn(k+1);[syms[k],syms[j]]=[syms[j],syms[k]]}
  const seq=Array.from({length:4},()=>randFn(4))
  return {i,kind,m,stage:0,syms,seq,minMs:2200}
 }
 if(kind===6){
  const seq=Array.from({length:3},()=>randFn(4))
  const bands=seq.map(v=>18+v*18)
  return {i,kind,m,stage:0,seq,bands,minMs:2200}
 }
 if(kind===7){
  const seq=Array.from({length:4},()=>randFn(4))
  // 3x3 pipe solution: (0,0)E -> (0,1)EW -> (0,2)SW -> (1,2)NS -> (2,2)NW -> (2,1)EW -> (2,0)N? Let's make path corners from top-left (in W) to bottom-right (out E)
  // Valid solution rotations mod 4: straight(NS=0,EW=1), bend(NE=0,ES=1,SW=2,NW=3)
  const layout=[['straight',1],['straight',1],['bend',2],['bend',1],['straight',1],['bend',3],['bend',0],['straight',1],['straight',1]]
  const rot=layout.map(([,sol])=>(sol+1+randFn(3))%4)
  return {i,kind,m,stage:0,seq,layout,rot,minMs:2200}
 }
 const seq=Array.from({length:6},()=>randFn(6))
 return {i,kind,m,stage:0,seq,holdMs:1400,minMs:2200}
}
function verifyChallengeAnswer(challenge,answer){
 if(!challenge||!answer||typeof answer!=='object')return false
 if(challenge.kind>=15)return checkWorkshop(challenge.kind,answer.seq)
 if(JSON.stringify(answer.seq)!==JSON.stringify(challenge.seq))return false
 if(challenge.kind===0)return answer.locksDone===true
 if(challenge.kind===1)return answer.held===true
 if(challenge.kind===2)return answer.relayDone===true
 if(challenge.kind===3||challenge.kind>=8)return true
 if(challenge.kind===4)return answer.pairsDone===true
 if(challenge.kind===6)return answer.syncDone===true
 if(challenge.kind===7)return answer.pathDone===true&&Array.isArray(answer.rot)&&answer.rot.length===9&&Array.from(answer.rot).every(v=>Number.isInteger(v)&&v>=0&&v<4)&&pipeFlow(challenge.layout,answer.rot).solved
 return answer.purged===true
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
function validateRoomName(raw,fallback='Puffy Party'){
 if(raw===undefined||raw===null||String(raw).trim()==='')return fallback
 check(typeof raw==='string','Enter a valid room name')
 const name=raw.replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g,'').trim().replace(/\s+/g,' ')
 check(name.length>=3,'Room name must be at least 3 characters')
 check(name.length<=28,'Room name must be 28 characters or fewer')
 check(/^[A-Za-z0-9 '!._-]+$/.test(name),"Use letters, numbers, spaces, or ' ! . _ -")
 return name
}
const randomSalt=()=>randomBytes(16).toString('hex')
const hashSecret=(salt,secret)=>createHash('sha256').update(String(salt)+':'+String(secret)).digest('hex')
const log=e=>{pushServerLog('error','firebase',e?.code||e?.message||'Firebase operation error',e,'firebase');console.error('Firebase operation:',e.code||e.message)}
async function login(user){
 const {uid,firebase:{sign_in_provider:provider}}=user,ref=profiles.doc(uid)
 check(!sessions.has(uid)||now()-sessions.get(uid).login>250,'Please reconnect in a moment')
 const profile=await db.runTransaction(async tx=>{
  let snap=await tx.get(ref)
  if(snap.exists){
   const p=snap.data()
   check(p.uid===uid&&p.provider===provider,'Account type mismatch. Sign out and use a separate account.')
   const patch={lastLoginAt:now()}
   if(typeof p.totalKills!=='number')patch.totalKills=0
   if(typeof p.totalDeaths!=='number')patch.totalDeaths=0
   if(typeof p.totalPlayTimeMs!=='number')patch.totalPlayTimeMs=0
   tx.update(ref,patch)
   return {...p,...patch}
  }
  const guest=provider==='anonymous'
  const p={uid,provider,accountType:guest?'Guest':'Google',displayName:guest?'Puff '+randomInt(1000,10000):clean(user.name).slice(0,16)||'Cloud friend',nameSet:false,createdAt:now(),lastLoginAt:now(),level:1,xp:0,totalMatches:0,wins:0,losses:0,imposterWins:0,goodTeamWins:0,tasksCompleted:0,totalKills:0,totalDeaths:0,totalPlayTimeMs:0,achievements:[],equippedItems:{...basic,color:6,species:randomInt(6)},cosmetics:unlocks(1)}
  tx.create(ref,p);return p
 })
 sessions.set(uid,{profile,seen:now(),login:now(),requests:[],lastAction:0,badPass:0,badPassUntil:0})
 return {room:members.get(uid)?.id||null}
}
function unlocks(level){return Object.fromEntries(Object.entries(closet).map(([k,v])=>[k,v.map((_,i)=>i).filter(i=>need(k,i)<=level)]))}
function outfit(o,p){
 check(o&&typeof o==='object'&&Object.keys(o).every(k=>Object.hasOwn(closet,k)||['hero','coat','extra','tool','prop','charm'].includes(k)))
 for(let k in closet)check(Number.isInteger(o[k])&&p.cosmetics[k].includes(o[k]),'Item locked')
 return {...Object.fromEntries(Object.keys(closet).map(k=>[k,o[k]])),...collectionLook(o,p.winterOwned)}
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
  let record={code:r.s.code,roomName:r.s.roomName||'Puffy Party',hostName:r.s.hostName||'',phase:r.s.phase,map:r.s.map,public:r.s.public,passProtected:Boolean(r.s.passProtected),jester:Boolean(r.s.jester),count:roster(r).length,maxPlayers:r.s.maxPlayers||MAX_PLAYERS,updatedAt:now()}
  r.meta=r.meta.then(()=>metadata.doc(r.id).set(record)).catch(log)
 }
}
function create(pub,map,opts={}){
 const isPub=Boolean(pub)
 const maxP=opts.maxPlayers===undefined?MAX_PLAYERS:Number(opts.maxPlayers)
 check(Number.isInteger(maxP)&&maxP>=MIN_PLAYERS&&maxP<=MAX_PLAYERS,'Max players must be 3–10')
 const roomName=validateRoomName(opts.roomName,isPub?'Public Party':'Private Party')
 const rawPass=typeof opts.passkey==='string'?opts.passkey.replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g,'').trim():''
 check(!(isPub&&rawPass),'Public rooms cannot have a passkey')
 if(rawPass)check(rawPass.length>=4&&rawPass.length<=24,'Passkey must be 4–24 characters')
 const passSecret=rawPass?(()=>{const salt=randomSalt();return {enabled:true,salt,hash:hashSecret(salt,rawPass)}})():{enabled:false,salt:'',hash:''}
 let code=''
 do{code=Array.from({length:6},()=>'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[randomInt(32)]).join('')}while(rooms.has(code))
 const id=randomUUID(),ref=rt.ref('ppLive/'+id)
 const r={s:{code,roomName,hostName:clean(opts.hostName||''),phase:'lobby',public:isPub,passProtected:passSecret.enabled,map,maxPlayers:maxP,players:{},jester:Boolean(opts.jester),matchKills:{},matchDeaths:{},acFlags:{},acLog:[]},id,ref,a:{},passSecret,retired:new Set(),meta:Promise.resolve(),seq:0,born:now()}
 rooms.set(code,r)
 ref.onDisconnect().remove().catch(log)
 return r
}
function add(r,p){
 const s=r.s,u=p.uid,cap=s.maxPlayers||MAX_PLAYERS
 check(!members.has(u)&&s.phase==='lobby'&&roster(r).length<cap,'Room full or already started')
 s.players[u]={name:p.displayName,look:p.equippedItems,ready:false,connected:true,dead:false,x:0,z:0,yaw:0,anim:'idle'}
 r.a[u]={provider:p.provider,last:now()};members.set(u,r)
 if(!s.host){s.host=u;s.hostName=p.displayName}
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
 }
 if(!roster(r).some(v=>!r.a[v].left))return closeRoom(r)
 if(s.host===u){s.host=active(r)[0]||roster(r).find(v=>!r.a[v].left);s.hostName=s.players[s.host]?.name||s.hostName||''}
 victory(r)
 if(s.phase==='meeting'&&s.meetPhase==='voting'){
  const live=alive(r)
  if(live.length&&live.every(v=>s.voted?.[v]))return startProcessing(r)
 }
 publish(r,true)
}
const crew=a=>!['Imposter','Jester'].includes(a.role)
function start(r){
 const s=r.s,us=roster(r),n=us.length,cap=s.maxPlayers||MAX_PLAYERS
 check(n>=MIN_PLAYERS&&n<=cap&&us.every(u=>s.players[u].ready&&s.players[u].connected),'Everyone must be ready • 3–10 players')
 const roles=dealRoles(n,Boolean(s.jester),randomInt)
 const assigned=dealMissions(s.map,us,randomInt)
 const t=now(),playAt=t+REVEAL_MS
 Object.assign(s,{phase:'play',total:0,progress:0,unlocked:0,started:t,revealUntil:playAt,matchRemaining:mapDuration(s.map),playResumedAt:playAt,bodies:{},voted:{},playerDone:{},chat:[],dark:0,event:'',jesterEjected:'',alarm:playAt+12000,round:1,meetPhase:'',meetMeta:null,voteResult:null,matchKills:{},matchDeaths:{},acFlags:{},acLog:[]})
 r.votes={};r.dirty?.clear()
 const imposterUids=[]
 us.forEach((u,i)=>{
  const role=roles[i]
  if(role==='Imposter')imposterUids.push(u)
 })
 us.forEach((u,i)=>{
  const a=r.a[u],role=roles[i]
  const missions=assigned[u]||[]
  const allies=role==='Imposter'?imposterUids.filter(v=>v!==u):[]
  Object.assign(a,{role,allies,missions,done:[],carrying:null,lastVote:null,calls:1,next:playAt+12000,sabotage:playAt+15000,shield:0,guardedBy:'',guardedUntil:0,revived:false,clues:{},hackScan:null,acStrikes:0,acUntil:0,acLastStrike:0})
  if(crew(a)){s.total+=missions.length;s.playerDone[u]=0}
  spawn(r,u,i)
 })
 publish(r,true)
}
function spawn(r,u,i){
 const t=i*2*Math.PI/roster(r).length
 Object.assign(r.s.players[u],{x:+(1.35*Math.sin(t)).toFixed(3),z:+(1.35*Math.cos(t)).toFixed(3),yaw:+t.toFixed(3),anim:'idle',mvAt:now()})
 Object.assign(r.a[u],{moving:now(),credit:.85,acStrikes:0,acUntil:0,challenge:null})
}
function secret(r,u){
 const {role,allies,missions,done,carrying,lastVote,next,sabotage,calls,revived,shield,guardedBy,guardedUntil,clues,hackScan}=r.a[u]
 return {role,allies:allies||[],missions:missions||[],done:done||[],carrying:carrying??null,lastVote:lastVote??null,next,sabotage,calls,revived,shield,guardedBy:guardedBy||'',guardedUntil:guardedUntil||0,clues:clues||{},hackScan:hackScan||null}
}
function crewMissionStats(r,workers){
 let completed=0,total=0
 for(const v of workers){
  const a=r.a[v],mLen=(a.missions||[]).length
  const dLen=(a.done||[]).filter(id=>(a.missions||[]).includes(id)).length
  completed+=dLen
  total+=mLen
 }
 return {completed,total,allComplete:workers.length>0&&workers.every(v=>{
  const a=r.a[v],ms=a.missions||[]
  return ms.length>0&&ms.every(id=>(a.done||[]).includes(id))
 })}
}
function victory(r){
 const s=r.s
 if(!['play','meeting'].includes(s.phase))return
 if(s.jesterEjected)return finish(r,'Jester',(s.players[s.jesterEjected]?.name||'Jester')+' tricked everyone!')
 const us=alive(r),bad=us.filter(v=>r.a[v].role==='Imposter'),nonBad=us.filter(v=>r.a[v].role!=='Imposter')
 if(!bad.length)return finish(r,'Crew','All Imposters removed')
 if(!nonBad.length)return finish(r,'Imposter',bad.length>=2?'Only Imposters remain':'Last player standing')
 const workers=us.filter(v=>crew(r.a[v]))
 const stats=crewMissionStats(r,workers)
 s.progress=stats.completed
 s.total=stats.total
 if(stats.allComplete)return finish(r,'Crew','All missions complete')
}
function finish(r,winner,reason){
 const s=r.s
 if(s.phase==='end')return
 const us=roster(r),t=now()
 if(s.playResumedAt){s.matchRemaining=Math.max(0,(s.matchRemaining??MATCH_DURATION_MS)-Math.max(0,t-s.playResumedAt));s.playResumedAt=0}
 const playTimeMs=Math.max(0,Math.min(2100000,s.started?(t-s.started):0))
 Object.assign(s,{phase:'end',winner,reason,ended:t,roles:Object.fromEntries(us.map(u=>[u,r.a[u].role])),awards:{},saved:false,meetPhase:'',voteResult:s.voteResult||null})
 const records={}
 for(const u of us){
  const a=r.a[u]
  const won=!a.left&&(a.role==='Jester'?(winner==='Jester'&&s.jesterEjected===u):(winner==='Crew'?a.role!=='Imposter':(winner==='Imposter'&&a.role==='Imposter')))
  const tasks=crew(a)?(a.done||[]).length:0
  const kills=s.matchKills?.[u]||0,deaths=s.matchDeaths?.[u]||0
  const xp=a.left?0:20+tasks*5+(won?40:0)
  records[u]={at:s.ended,role:a.role,map:s.map,won,winner,xp,tasks,kills,deaths,playTimeMs,abandoned:!!a.left}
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
     const delta={xp,level,cosmetics:unlocks(level),totalMatches:(p.totalMatches||0)+1,wins:(p.wins||0)+Number(h.won),losses:(p.losses||0)+Number(!h.won),tasksCompleted:(p.tasksCompleted||0)+h.tasks,imposterWins:(p.imposterWins||0)+Number(h.won&&h.role==='Imposter'&&winner==='Imposter'),goodTeamWins:(p.goodTeamWins||0)+Number(h.won&&winner==='Crew'),totalKills:(p.totalKills||0)+h.kills,totalDeaths:(p.totalDeaths||0)+h.deaths,totalPlayTimeMs:(p.totalPlayTimeMs||0)+h.playTimeMs,achievements:[...new Set([...(p.achievements||[]),'First flight',...(h.won?['Winner']:[]),...(h.tasks>=4?['All systems go']:[])])]}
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
 const s=r.s,t=now()
 if(s.playResumedAt){s.matchRemaining=Math.max(0,(s.matchRemaining??MATCH_DURATION_MS)-Math.max(0,t-s.playResumedAt));s.playResumedAt=0}
 Object.assign(s,{
  phase:'meeting',meetPhase:'discussion',caller:u,reported:body||'',
  meetMeta:{reason:body?'body':'alarm',caller:u,reported:body||'',startedAt:t,discUntil:t+MEET_DISC_MS,voteUntil:t+MEET_DISC_MS+MEET_VOTE_MS},
  until:t+MEET_DISC_MS,dark:0,voted:{},chat:[],bodies:{},voteResult:null
 })
 r.votes={};r.dirty?.clear()
 for(const v of roster(r)){r.a[v].challenge=null;r.a[v].lastVote=null}
}
function startVoting(r){
 const s=r.s,t=now()
 if(s.phase!=='meeting'||s.meetPhase!=='discussion')return
 s.meetPhase='voting'
 s.until=t+MEET_VOTE_MS
 if(s.meetMeta)s.meetMeta.voteUntil=s.until
 publish(r)
}
function startProcessing(r){
 const s=r.s,t=now()
 if(s.phase!=='meeting'||s.meetPhase!=='voting')return
 s.meetPhase='processing'
 s.until=t+MEET_PROC_MS
 publish(r)
}
function showResults(r){
 const s=r.s,t=now(),live=alive(r)
 if(s.phase!=='meeting'||s.meetPhase!=='processing')return
 const vr=voteTarget(live,r.votes)
 const ejectedName=vr.ejected?s.players[vr.ejected]?.name:'Someone'
 const wasImposter=Boolean(vr.ejected&&r.a[vr.ejected]?.role==='Imposter')
 vr.ejectedName=vr.ejected?ejectedName:''
 vr.wasImposter=wasImposter
 vr.summary=vr.outcome==='ejected'?(ejectedName+' was '+(wasImposter?'an Imposter':'NOT an Imposter')):vr.outcome==='tie'?'Tie vote — nobody was ejected':'No votes cast — nobody was ejected'
 s.meetPhase='results'
 s.voteResult=vr
 s.until=t+MEET_RES_MS
 publish(r)
}
function resolve(r){
 const s=r.s,t=now(),vr=s.voteResult||voteTarget(alive(r),r.votes)
 const top=vr.ejected,eject=Boolean(top&&s.players[top]&&!s.players[top].dead)
 s.event=vr.summary||(eject?s.players[top].name+' was ejected':'Nobody was ejected')
 s.eventAt=t
 if(eject){
  s.players[top].dead=true
  s.matchDeaths=s.matchDeaths||{};s.matchDeaths[top]=(s.matchDeaths[top]||0)+1
  if(r.a[top].role==='Jester'){
   s.jesterEjected=top
   victory(r);publish(r);return
  }
 }
 s.phase='play';s.meetPhase='';s.round++;s.alarm=t+20000;s.chat=[];s.voted={};s.playResumedAt=t;r.dirty?.clear()
 roster(r).forEach((u,i)=>{spawn(r,u,i);r.a[u].lastVote=null;r.a[u].next=Math.max(r.a[u].next,t+10000)})
 victory(r);publish(r)
}
function advanceMeeting(r,t=now()){
 const s=r.s
 if(s.phase!=='meeting'||t<s.until)return false
 if(s.meetPhase==='discussion')startVoting(r)
 else if(s.meetPhase==='voting')startProcessing(r)
 else if(s.meetPhase==='processing')showResults(r)
 else resolve(r)
 return true
}
function game(r,u,b){
 const s=r.s,a=r.a[u],p=s.players[u],t=now(),{op,target,i}=b
 if(s.phase==='play'&&s.playResumedAt&&t>=s.playResumedAt+(s.matchRemaining??MATCH_DURATION_MS)){
  victory(r);if(s.phase==='play')finish(r,'Imposter','Time ran out')
 }
 const near=(q,d)=>q&&inSight(s.map,p,q,d)
 if(op==='self')return secret(r,u)
 if(s.phase==='lobby'){
  if(op!=='start'&&op!=='closeRoom'){check(t-(a.edit||0)>300,'Slow down');a.edit=t}
  if(op==='ready')p.ready=!p.ready
  else{
   check(s.host===u,'Only the host can do that')
   if(op==='start'){start(r);return}
   if(op==='closeRoom'){closeRoom(r);return {closed:true}}
   if(op==='kick'){
    check(typeof target==='string'&&target!==u&&s.players[target]&&r.a[target]&&!r.a[target].left,'Player unavailable')
    const kickedName=s.players[target].name||'Player'
    s.event=kickedName+' was removed by the host';s.eventAt=t
    leave(r,target);return
   }
   check(op==='config'&&Number.isInteger(i)&&maps[i]&&typeof b.jester==='boolean')
   const maxP=b.maxPlayers===undefined?(s.maxPlayers||MAX_PLAYERS):Number(b.maxPlayers)
   const minCap=Math.max(MIN_PLAYERS,roster(r).length)
   check(Number.isInteger(maxP)&&maxP>=minCap&&maxP<=MAX_PLAYERS,'Max players must be '+minCap+'–'+MAX_PLAYERS)
   s.map=i;s.jester=b.jester;s.maxPlayers=maxP
   for(const k of roster(r))s.players[k].ready=false
  }
  publish(r,op==='config');return
 }
 if(s.phase==='meeting'){
  check(!p.dead,'Ghosts cannot act during meetings')
  if(op==='chat'){
   check(['discussion','voting'].includes(s.meetPhase),'Chat closed during results')
   const msg=clean(b.msg)
   check(msg.length>0&&msg.length<=150&&t-(a.chat||0)>800,'Check message length or slow down')
   a.chat=t;s.chat.push({u,msg});if(s.chat.length>36)s.chat.shift()
  }else{
   check(op==='vote'&&s.meetPhase==='voting'&&t<s.until,'Voting is not open right now')
   check(!s.voted[u]&&!a.lastVote,'Vote already submitted')
   check(target!==u&&alive(r).includes(target),'Vote for another living player')
   r.votes[u]=target;s.voted[u]=true;a.lastVote=target
   if(alive(r).every(v=>s.voted[v])){startProcessing(r);return secret(r,u)}
  }
  publish(r);return secret(r,u)
 }
 check(s.phase==='play'&&b.round===s.round,'Round changed')
 if(s.revealUntil&&t<s.revealUntil){
  if(op==='move')return {correct:{x:p.x,z:p.z,yaw:p.yaw}}
  check(false,'Role reveal in progress')
 }
 if(op==='bonk'){
  const hit=planBonk(s,u,target,t)
  check(hit,'Move closer or wait for cooldown')
  s.bonks={...s.bonks,[u]:hit}
  publish(r)
  return {queued:true}
 }
 if(op==='portal'){
  const trip=portalTrip(s.map,p,b.to,t,roster(r).sort().indexOf(u),cleared(s))
  check(trip,'Stand on a ready portal and choose another room')
  Object.assign(p,trip)
  Object.assign(a,{moving:t,credit:.65,challenge:null})
  r.dirty?.delete(u)
  publish(r)
  return trip
 }
 if(op==='move'){
  if(a.acUntil&&t<a.acUntil)return {correct:{x:p.x,z:p.z,yaw:p.yaw},cooldownUntil:a.acUntil}
  const {x,z,yaw}=b,d=dist(p,b),budget=Math.min(3.2,a.credit+Math.max(0,t-a.moving)*.0065)
  if(![x,z,yaw].every(Number.isFinite)||Math.abs(yaw)>7||d>budget+.02||!accessible(s.map,b,cleared(s))||!clearMove(s.map,p,b,cleared(s))){
   a.acStrikes=(a.acStrikes||0)+1;a.acLastStrike=t
   if(a.acStrikes>=5){
    a.acUntil=t+(a.acStrikes>=8?9000:3500)
    s.acFlags=s.acFlags||{};s.acFlags[u]={strikes:a.acStrikes,until:a.acUntil}
    s.acLog=s.acLog||[];s.acLog.unshift({u,op:'move',reason:d>budget+.02?'speed':'solid',at:t});if(s.acLog.length>20)s.acLog.length=20
   }
   return {correct:{x:p.x,z:p.z,yaw:p.yaw},...(a.acUntil>t?{cooldownUntil:a.acUntil}:{})}
  }
  if(a.acStrikes>0&&(d>.01||t-(a.acLastStrike||0)>3000))a.acStrikes=Math.max(0,a.acStrikes-1)
  const anim=!b.stopped&&d>.01?'walk':'idle'
  const jump=b.jump===true&&!p.dead&&t-(p.jumpAt||0)>=600
  if(jump)p.jumpAt=t
  const changed=jump||d>.004||Math.abs(yaw-p.yaw)>.02||p.anim!==anim
  a.moving=t;a.credit=Math.max(0,budget-d)
  if(changed){
   Object.assign(p,{x,z,yaw,anim,mvAt:t})
   r.dirty?.add(u)
  }
  return
 }
 if(op==='begin'||op==='stage'||op==='task'){
  check(Number.isInteger(i)&&Array.isArray(a.missions)&&a.missions.includes(i)&&!a.done.includes(i),'Mission not assigned or already finished')
  const spot=maps[s.map][4][i]
  check(spot&&(!p.dead||crew(a)),'Mission unavailable')
  check(missionCost(s.map,i)<=cleared(s),'This room is still locked')
  const isDelivery=spot[4]===3
  if(op==='begin'){
   const step=isDelivery&&a.carrying===i?1:0
   const targetPos=step===1?maps[s.map][4][spot[5]]:spot
   const targetZone=step===1?maps[s.map][4][spot[5]][6]:spot[6]
   check(zoneAt(s.map,p)===targetZone&&dist(p,{x:targetPos[1],z:targetPos[2]})<3.4,'Move closer to your mission objective')
   const ch=buildChallenge(s.map,i,step,randomInt)
   a.challenge={...ch,t,round:s.round}
   return {...ch,sequence:ch.seq}
  }
  const c=a.challenge
  check(c&&c.i===i&&c.round===s.round&&t-c.t>=(c.minMs||1600)&&t-c.t<120000,'Complete all mission steps carefully')
  if(op==='stage'){
   check(isDelivery&&c.stage===0&&verifyChallengeAnswer(c,b.answer),'Retry the pickup step')
   a.challenge=null
   a.carrying=i
   return secret(r,u)
  }
  if(isDelivery)check(c.stage===1&&a.carrying===i&&zoneAt(s.map,p)===maps[s.map][4][spot[5]][6],'Deliver the item to the destination first')
  else check(zoneAt(s.map,p)===spot[6],'Stay near the mission station')
  check(verifyChallengeAnswer(c,b.answer),'Verify the calibration and try again')
  a.challenge=null
  a.done.push(i)
  if(a.carrying===i)a.carrying=null
  if(crew(a)){if(!p.dead)s.unlocked=cleared(s)+1;s.playerDone[u]=a.done.length;victory(r)}
 }else{
  check(!p.dead)
  if(op==='report'){
   check(Object.hasOwn(s.bodies,target)&&near(s.bodies[target],3.5)&&alive(r).length>1)
   meet(r,u,target)
  }else if(op==='alarm'){
   check(alive(r).length>1&&t>=s.alarm,'Wait for the report cooldown')
   meet(r,u)
  }else if(op==='dark'){
   check(a.role==='Imposter'&&t>=a.sabotage)
   s.dark=t+12000;a.sabotage=t+40000
  }else if(op==='hack'){
   check(a.role==='Hacker'&&t>=a.next,'Hack ability cooling down')
   s.dark=0
   a.next=t+30000
   const counts={}
   for(const v of alive(r)){
    const zid=zoneAt(s.map,s.players[v])
    const zname=maps[s.map][6].zones.find(z=>z.id===zid)?.name||'Corridor'
    counts[zname]=(counts[zname]||0)+1
   }
   a.hackScan={at:t,rooms:Object.entries(counts).map(([name,count])=>({name,count}))}
  }else{
   check(t>=a.next&&target!==u&&roster(r).includes(target),'Ability unavailable or cooling down')
   const q=s.players[target],other=r.a[target]
   if(op==='revive'){
    check(a.role==='Reviver'&&!a.revived&&q.dead&&q.connected!==false&&Object.hasOwn(s.bodies,target)&&near(s.bodies[target],3))
    Object.assign(q,s.bodies[target],{dead:false});delete s.bodies[target];a.revived=true;other.shield=t+6000;a.next=t+12000;victory(r)
   }else{
    check(!q.dead&&near(q,2.9),'Get closer to a living player')
    if(op==='protect'){
     check(a.role==='Doctor');other.shield=t+16000;a.next=t+28000
    }else if(op==='guard'){
     check(a.role==='Bodyguard');other.guardedBy=u;other.guardedUntil=t+25000;a.next=t+30000
    }else if(op==='inspect'){
     check(a.role==='Detective');a.next=t+24000
     a.clues=a.clues||{};a.clues[target]={suspicious:other.role==='Imposter',at:t,round:s.round,name:q.name}
    }else{
     check(op==='kill'&&a.role==='Imposter'&&other.role!=='Imposter','Cannot target fellow Imposter')
     a.next=t+23000
     if(other.shield>t){other.shield=0;return {...secret(r,u),blocked:true}}
     if(other.guardedUntil>t&&other.guardedBy&&s.players[other.guardedBy]&&!s.players[other.guardedBy].dead&&s.players[other.guardedBy].connected!==false){
      other.guardedUntil=0;other.guardedBy=''
      s.event=q.name+' was saved by a Bodyguard!';s.eventAt=t
      publish(r);return {...secret(r,u),blocked:true,bodyguardBlocked:true}
     }
     q.dead=true;other.challenge=null;s.bodies[target]={x:q.x,z:q.z}
     s.matchKills=s.matchKills||{};s.matchKills[u]=(s.matchKills[u]||0)+1
     s.matchDeaths=s.matchDeaths||{};s.matchDeaths[target]=(s.matchDeaths[target]||0)+1
     victory(r)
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
  const key=closetKey(p.equippedItems)
  const patch={equippedItems:look}
  if(key!==closetKey(look))patch.loadouts={...p.loadouts,[key]:p.equippedItems}
  await profiles.doc(u).update(patch);Object.assign(p,patch);return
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
 if(op==='inspectCode'){
  const code=typeof b.code==='string'?b.code.trim().toUpperCase():''
  check(/^[A-HJ-NP-Z2-9]{6}$/.test(code),'Enter a valid 6-character room code')
  const target=rooms.get(code)
  check(target&&active(target).length,'Room not found or expired')
  const ts=target.s
  return {room:{roomId:target.id,code:ts.code,roomName:ts.roomName||'Puffy Party',hostName:ts.hostName||'',map:ts.map,count:roster(target).length,maxPlayers:ts.maxPlayers||MAX_PLAYERS,phase:ts.phase,public:ts.public,passProtected:Boolean(ts.passProtected),jester:Boolean(ts.jester)}}
 }
 if(['public','create','join'].includes(op)){
  if(!r){
   check(t-session.lastAction>900,'Try again in a moment');session.lastAction=t
   if(op==='join'){
    const code=typeof b.code==='string'?b.code.trim().toUpperCase():''
    const byId=typeof b.roomId==='string'?[...rooms.values()].find(x=>x.id===b.roomId):null
    r=byId||(code?rooms.get(code):null)
    check(r&&active(r).length,'Room not found or expired')
    check(r.s.phase==='lobby','Match already started')
    check(roster(r).length<(r.s.maxPlayers||MAX_PLAYERS),'Room is full')
    if(r.passSecret?.enabled){
     check(t>=(session.badPassUntil||0),'Too many wrong passkeys. Wait '+Math.ceil(((session.badPassUntil||0)-t)/1000)+'s')
     const pass=typeof b.passkey==='string'?b.passkey.trim():''
     if(!pass||hashSecret(r.passSecret.salt,pass)!==r.passSecret.hash){
      session.badPass=(session.badPass||0)+1
      if(session.badPass>=4){
       const waitMs=session.badPass>=6?30000:session.badPass>=5?15000:5000
       session.badPassUntil=t+waitMs
      }
      check(false,'Incorrect passkey')
     }
     session.badPass=0;session.badPassUntil=0
    }
   }else if(op==='public'){
    r=[...rooms.values()].find(x=>x.s.public&&x.s.phase==='lobby'&&roster(x).length<(x.s.maxPlayers||MAX_PLAYERS)&&active(x).length)||create(true,randomInt(maps.length),{hostName:p.displayName})
   }else{
    check(Number.isInteger(b.i)&&maps[b.i],'Choose a valid map')
    r=create(Boolean(b.pub),b.i,{roomName:b.roomName,maxPlayers:b.maxPlayers,jester:b.jester,passkey:b.passkey,hostName:p.displayName})
   }
   r.dirty??=new Set()
   add(r,p)
  }
  await r.pending;return {room:r.id}
 }
 check(r&&r.id===b.room,'Room expired')
 const a=r.a[u],q=r.s.players[u]
 a.last=t
 if(!q.connected){q.connected=true;if(!active(r).includes(r.s.host)){r.s.host=u;r.s.hostName=q.name}publish(r)}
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
     if(p.jumpAt)delta['players/'+u+'/jumpAt']=p.jumpAt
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
  if(s.phase==='meeting')advanceMeeting(r,t)
  if(s.phase==='play'){
   const rem=(s.matchRemaining??MATCH_DURATION_MS)-Math.max(0,t-(s.playResumedAt||s.started))
   if(rem<=0){victory(r);if(s.phase==='play')finish(r,'Imposter','Time ran out')}
  }
 }
 for(const [uid,s] of sessions)if(t-s.seen>7200000&&!members.has(uid))sessions.delete(uid)
 if(!useFirebase)for(const [tok,u] of localTokens)if(t-(u.at||0)>86400000)localTokens.delete(tok)
},500)
const icon=fs.readFileSync(__dirname+'/puff.png')
const manifest=fs.readFileSync(__dirname+'/manifest.webmanifest')
const small=fs.readFileSync(__dirname+'/small.png')
const versionBuf=fs.existsSync(__dirname+'/version.json')?fs.readFileSync(__dirname+'/version.json'):Buffer.from(JSON.stringify(versionInfo))
const firebaseMeta={projectId,databaseURL:hasFirebaseUrl?databaseURL:'',rtdbConfigured:hasFirebaseUrl,adminConfigured:activeFirebase,webConfigPresent:Boolean(firebaseConfig)}
let diskCfg=null
try{diskCfg=JSON.parse(fs.readFileSync(__dirname+'/server-config.json','utf8'))}catch{}
const diskWebCfg=diskCfg?.firebaseConfig&&diskCfg.firebaseConfig.apiKey&&diskCfg.firebaseConfig.messagingSenderId&&diskCfg.firebaseConfig.appId?{
 apiKey:String(diskCfg.firebaseConfig.apiKey),
 authDomain:String(diskCfg.firebaseConfig.authDomain||projectId+'.firebaseapp.com'),
 databaseURL:String(diskCfg.firebaseConfig.databaseURL||diskCfg.firebaseDatabaseUrl||databaseURL||'').replace(/\/+$/,''),
 projectId:String(diskCfg.firebaseConfig.projectId||projectId),
 storageBucket:String(diskCfg.firebaseConfig.storageBucket||projectId+'.firebasestorage.app'),
 messagingSenderId:String(diskCfg.firebaseConfig.messagingSenderId),
 appId:String(diskCfg.firebaseConfig.appId),
 ...(diskCfg.firebaseConfig.measurementId?{measurementId:String(diskCfg.firebaseConfig.measurementId)}:{})
}:null
const serverConfigPayload=JSON.stringify(diskWebCfg?{
 mode:'firebase-direct',
 selfHosted:false,
 firebaseProjectId:diskWebCfg.projectId,
 firebaseDatabaseUrl:diskWebCfg.databaseURL,
 firebaseConfig:diskWebCfg,
 transport:'firebase-rtdb'
}:{authorityServerUrl:'',selfHosted:true,firebaseProjectId:projectId,firebaseDatabaseUrl:hasFirebaseUrl?databaseURL:'',transport:'sse+http'})
const runtimePayload=JSON.stringify(activeFirebase?{mode:'firebase',transport:'firebase-rtdb+http',databaseURL,firebaseConfig,firebase:firebaseMeta,version:versionInfo.currentVersion,minSupportedVersion:versionInfo.minSupportedVersion}:{mode:'local',transport:'sse+http',databaseURL:'',firebase:firebaseMeta,version:versionInfo.currentVersion,minSupportedVersion:versionInfo.minSupportedVersion})
const files={'/sw.js':['application/javascript; charset=utf-8',worker],'/':['text/html; charset=utf-8',html],'/index.html':['text/html; charset=utf-8',html],'/server-config.json':['application/json; charset=utf-8',serverConfigPayload],'/runtime':['application/json; charset=utf-8',runtimePayload],'/version.json':['application/json; charset=utf-8',versionBuf],'/puff.png':['image/png',icon],'/small.png':['image/png',small],'/manifest.webmanifest':['application/manifest+json; charset=utf-8',manifest]}
const allowedOrigins=new Set(['https://puffy-panic.vercel.app',...(process.env.ALLOWED_ORIGINS||'').split(',').map(x=>x.trim().replace(/\/+$/,'')).filter(Boolean)])
const isAllowedOrigin=o=>Boolean(o&&(allowedOrigins.has(o)||/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o)))
const isLoopback=addr=>addr==='127.0.0.1'||addr==='::1'||addr==='::ffff:127.0.0.1'
const buckets=new Map()
setInterval(()=>buckets.clear(),60000).unref()
const readJson=async req=>{let body='';for await(const chunk of req){body+=chunk;check(body.length<4096)}return JSON.parse(body||'{}')}
const isJson=req=>(req.headers['content-type']||'').split(';')[0].trim().toLowerCase()==='application/json'
const bearer=req=>(req.headers.authorization||'').replace(/^Bearer /,'')
http.createServer(async(req,res)=>{
 res.setHeader('Cache-Control','no-store')
 res.setHeader('X-Content-Type-Options','nosniff')
 res.setHeader('Referrer-Policy','strict-origin-when-cross-origin')
 const origin=req.headers.origin||''
 if(isAllowedOrigin(origin)){
  res.setHeader('Access-Control-Allow-Origin',origin)
  res.setHeader('Vary','Origin')
  res.setHeader('Access-Control-Allow-Methods','GET, POST, HEAD, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers','Content-Type, Authorization')
 }
 if(req.method==='OPTIONS'){res.statusCode=isAllowedOrigin(origin)?204:403;res.end();return}
 const url=new URL(req.url,'http://localhost'),path=url.pathname
 if((req.method==='GET'||req.method==='HEAD')&&path==='/health'){
  const health=JSON.stringify({ok:true,version:versionInfo.currentVersion,minSupportedVersion:versionInfo.minSupportedVersion,mode:activeFirebase?'firebase':'local',transport:activeFirebase?'firebase-rtdb+http':'sse+http',uptimeSec:Math.floor((Date.now()-startedAt)/1000),rooms:rooms.size,activePlayers:members.size,firebaseConfigured:activeFirebase,firebaseUrl:hasFirebaseUrl?databaseURL:'',firebase:firebaseMeta,startedAt:new Date(startedAt).toISOString()})
  res.setHeader('Content-Type','application/json; charset=utf-8')
  if(req.method==='HEAD'){res.end();return}
  res.end(health);return
 }
 if(req.method==='GET'&&path==='/diagnostics'){
  res.setHeader('Content-Type','application/json; charset=utf-8')
  let allowed=isLoopback(req.socket.remoteAddress||'')
  if(!allowed){
   try{await admin.auth().verifyIdToken(bearer(req));allowed=true}catch{}
  }
  if(!allowed){res.statusCode=401;res.end(JSON.stringify({error:'Authentication required for server diagnostics'}));return}
  res.end(JSON.stringify({ok:true,version:versionInfo.currentVersion,mode:useFirebase?'firebase':'local',uptimeSec:Math.floor((Date.now()-startedAt)/1000),logs:serverLogs}))
  return
 }
 if((req.method==='GET'||req.method==='HEAD')&&Object.hasOwn(files,path)){let [mime,data]=files[path];res.setHeader('Content-Type',mime);if(path==='/sw.js')res.setHeader('Service-Worker-Allowed','/');if(req.method==='HEAD'){res.end();return}res.end(data);return}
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
   const docs=profiles.doc(u.uid).collection('history').list().sort((a,b)=>(b.at||0)-(a.at||0)).slice(0,12)
   res.end(JSON.stringify({docs}))
   return
  }
  if(!useFirebase&&path==='/local/public'&&req.method==='GET'){
   const u=localTokens.get(bearer(req));check(u,'Authentication failed')
   const list=[...rooms.values()].filter(x=>x.s.public&&x.s.phase!=='end'&&active(x).length>0).map(x=>({
    roomId:x.id,code:x.s.code,roomName:x.s.roomName||'Public Party',hostName:x.s.hostName||'',
    map:x.s.map,count:roster(x).length,maxPlayers:x.s.maxPlayers||MAX_PLAYERS,
    jester:Boolean(x.s.jester),phase:x.s.phase,updatedAt:x.born
   })).sort((a,b)=>(b.count-a.count)||(b.updatedAt-a.updatedAt))
   res.end(JSON.stringify({rooms:list}))
   return
  }
  if(!useFirebase&&path==='/local/inspect'&&req.method==='POST'&&isJson(req)){
   const u=localTokens.get(bearer(req));check(u,'Authentication failed')
   const b=await readJson(req)
   const code=typeof b.code==='string'?b.code.trim().toUpperCase():''
   check(/^[A-HJ-NP-Z2-9]{6}$/.test(code),'Enter a valid 6-character room code')
   const target=rooms.get(code)
   check(target&&active(target).length,'Room not found or expired')
   const ts=target.s
   res.end(JSON.stringify({room:{roomId:target.id,code:ts.code,roomName:ts.roomName||'Puffy Party',hostName:ts.hostName||'',map:ts.map,count:roster(target).length,maxPlayers:ts.maxPlayers||MAX_PLAYERS,phase:ts.phase,public:ts.public,passProtected:Boolean(ts.passProtected),jester:Boolean(ts.jester)}}))
   return
  }
  if(!useFirebase&&path==='/local/ranks'&&req.method==='GET'){
   const u=localTokens.get(bearer(req));check(u,'Authentication failed')
   const by=url.searchParams.get('by')||'wins'
   const limit=Math.min(100,Math.max(10,Number(url.searchParams.get('limit')||25)))
   check(['wins','totalMatches','xp','level','imposterWins','goodTeamWins','tasksCompleted'].includes(by),'Invalid rank category')
   const all=profiles.list().filter(p=>p&&p.nameSet&&(p.totalMatches||0)>0).map(p=>({
    uid:p.uid,displayName:p.displayName,species:p.equippedItems?.species||0,color:p.equippedItems?.color||0,
    wins:p.wins||0,totalMatches:p.totalMatches||0,xp:p.xp||0,level:p.level||1,
    imposterWins:p.imposterWins||0,goodTeamWins:p.goodTeamWins||0,tasksCompleted:p.tasksCompleted||0
   })).sort((a,b)=>(b[by]-a[by])||(b.xp-a.xp))
   const myIndex=all.findIndex(r=>r.uid===u.uid)
   res.end(JSON.stringify({rows:all.slice(0,limit),total:all.length,myRank:myIndex>=0?myIndex+1:null}))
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
}).on('error',e=>{pushServerLog('critical','server','Server listen failed: '+(e.code||e.message),e);console.error('Server listen failed:',e.code||e.message);process.exit(1)}).listen(Number(process.env.PORT||3000),process.env.HOST||'0.0.0.0',()=>{const msg='Puffy Panic authority v'+versionInfo.currentVersion+' ready on http://'+(process.env.HOST||'0.0.0.0')+':'+(process.env.PORT||3000)+' ('+(useFirebase?'firebase':'local')+')';pushServerLog('info','server',msg);console.log(msg)})

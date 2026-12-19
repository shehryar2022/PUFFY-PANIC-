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
let versionInfo={currentVersion:'1.7.0',latestVersion:'1.7.0',minSupportedVersion:'1.7.0',mandatory:false,releaseNotes:'',updateUrl:'/',publishedAt:''}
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
const MATCH_DURATION_MS=600000,REVEAL_MS=10000
const MEET_DISC_MS=12000,MEET_VOTE_MS=30000,MEET_PROC_MS=1500,MEET_RES_MS=7500
const MISSIONS_PER_PLAYER=4,MAX_PLAYERS=10,MIN_PLAYERS=3,portalCooldown=4000,hubId=0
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
function makeMap({name,accent,w,h,style,hubName,zones,lines,obstacles,spots,links,voids=[]}){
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
 for(const [axis,pos,a,b,gaps] of lines)wallWithDoors(axis==='v',pos,a,b,gaps)
 for(const z of zones){
  if(z.pad===false)continue
  const px=z.px??z.cx,pz=z.pz??z.cz
  pads.push({id:z.id,number:z.number,name:z.name,cx:z.cx,cz:z.cz,x:px,z:pz,yaw:Math.atan2(-px,-pz),links:links[z.id]||[]})
 }
 return [name,accent,w,h,spots,walls,{pads,zones,doors,obstacles,voids,style,hubName,gates:[],screens:[]}]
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
function accessible(m,p){
 return zoneAt(m,p)>=0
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
function portalTrip(m,p,to,t,seat=0){
 const from=padAt(m,p,2.35),pad=Number.isInteger(to)&&maps[m]?.[6]?.pads?.find(q=>q.id===to)
 if(!from||!pad||!linked(from,pad)||t<(p.warpAt||0)+portalCooldown||solid(m,pad.x,pad.z))return null
 for(let k=0;k<MAX_PLAYERS;k++){
  const angle=((seat+k)%MAX_PLAYERS)*Math.PI*2/MAX_PLAYERS
  const x=pad.x+1.24*Math.sin(angle),z=pad.z+1.24*Math.cos(angle)
  if(!solid(m,x,z))return {x:+(x.toFixed(3)),z:+(z.toFixed(3)),yaw:+(Math.atan2(pad.cx-x,pad.cz-z).toFixed(3)),anim:'idle',mvAt:t,warpAt:t}
 }
 return {x:+(pad.x.toFixed(3)),z:+(pad.z.toFixed(3)),yaw:+pad.yaw.toFixed(3),anim:'idle',mvAt:t,warpAt:t}
}
const maps=[
 // 0: Space Station — Asymmetric cross-wing orbital deck (52 x 44) with ring maintenance spines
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
   {id:8,number:8,name:'Security',x1:-26,z1:15,x2:-12,z2:22,cx:-19,cz:18.5,px:-15.8,pz:18.5},
   {id:9,number:9,name:'Medical',x1:14,z1:-11,x2:26,z2:2,cx:20,cz:-4.5,px:16.5,pz:-4.5},
   {id:10,number:10,name:'Solar Array',x1:14,z1:2,x2:26,z2:13,cx:20,cz:7.5,px:17.2,pz:7.5},
   {id:11,number:11,name:'Cargo Bay',x1:-12,z1:13,x2:4,z2:22,cx:-4,cz:17.5,px:-4,pz:15.8},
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
   ['v',-14,-22,15,[[-17.5,1.85],[-9.5,1.85],[2.5,1.85],[10.5,1.85]]],
   ['v',0,-22,-13,[]],
   ['v',14,-22,13,[[-17.5,1.85],[-9.5,1.85],[-2,1.85],[9.5,1.85]]],
   ['h',-11,14,26,[[20,1.85]]],
   ['h',-2,-26,-14,[[-20,1.85]]],
   ['h',7,-26,-14,[[-20,1.85]]],
   ['h',15,-26,-14,[[-20,1.85]]],
   ['h',2,14,26,[[20,1.85]]],
   ['h',13,-14,26,[[-7,1.85],[9,1.85],[20,1.85]]],
   ['v',-12,15,22,[[18.5,1.85]]],
   ['v',-14,13,15,[]],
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
   ['Reactor',-11.2,-15.5,'Reboot Reactor Core',0,-1,1,'Stabilize the fusion core sequence and lock pressure rings'],
   ['Reactor',-3.4,-19.8,'Deliver Fuel Cell',3,9,1,'Encode fuel canister here, then carry it to Medical'],
   ['Thrusters',-23.4,-15.2,'Calibrate Thruster Nozzles',1,-1,2,'Match exhaust pressure across 4 gauges and hold steady'],
   ['Thrusters',-16.5,-19.8,'Purge Ion Exhaust',5,-1,2,'Clear plasma build-up nodes in sequence before ignition'],
   ['Botany Lab',2.5,-19.8,'Sample Oxygen Spores',4,-1,3,'Match botanical DNA pairs and enter strain code'],
   ['Botany Lab',11.4,-15.5,'Rewire Grow Lamps',2,-1,3,'Route UV spectrum wires and toggle power relays'],
   ['Oxygen Control',23.2,-19.2,'Balance O2 Mix',1,-1,4,'Set scrubber mix dials and hold master valve open'],
   ['Oxygen Control',22.8,-13.8,'Deliver O2 Filter',3,11,4,'Pack clean filter here, then transport it to Cargo Bay'],
   ['Observatory',-23.5,-10.2,'Align Deep-Space Lens',0,-1,5,'Record star bearing sequence and lock gyroscope'],
   ['Observatory',-16.4,-10.4,'Decode Star Chart',4,-1,5,'Pair nebula glyphs and confirm sector coordinates'],
   ['Comms',-23.4,.5,'Route Subspace Relay',2,-1,6,'Wire signal channels and balance comms matrix'],
   ['Comms',-22.8,4.6,'Scrub Beacon Static',5,-1,6,'Tap distorted frequencies cleanly and flush transceiver'],
   ['Electrical',-23.4,9.2,'Rebalance Bus Grid',2,-1,7,'Patch color conduits and flip grid breaker relays'],
   ['Electrical',-16.4,13.2,'Deliver Power Fuse',3,0,7,'Charge reserve fuse here, then bring it to Reactor'],
   ['Security',-23.2,17.2,'Decrypt Camera Logs',4,-1,8,'Match encrypted frames and verify security token'],
   ['Security',-21.5,19.8,'Verify Hull Sensors',0,-1,8,'Confirm perimeter scan pattern and arm bulkhead lock'],
   ['Medical',23.4,-8.2,'Synthesize Antidote',1,-1,9,'Dial centrifuge settings and stabilize vial temperature'],
   ['Solar Array',23.4,4.8,'Purge Solar Dust',5,-1,10,'Clear charged panels rapidly and vent collector array'],
   ['Cargo Bay',-.8,19.6,'Manifest Cargo Crates',4,-1,11,'Match freight seals and confirm manifest cipher'],
   ['Airlock & Docking',22.5,19.2,'Seal Outer Clamps',1,-1,12,'Tune hydraulic clamp gauges and hold pressure seal'],
   ['Reactor',-11.2,-20.2,'Harmonic Plasma Sync',6,-1,1,'Align three harmonic reactor waves inside green bands'],
   ['Thrusters',-23.8,-20.4,'Route Coolant Pipes',7,-1,2,'Rotate coolant manifold tiles into an unbroken loop'],
   ['Botany Lab',9.6,-20.4,'Synchronize Hydro Mist',6,-1,3,'Lock spore chamber frequencies across three channels'],
   ['Oxygen Control',16.2,-20.4,'Connect O2 Ductwork',7,-1,4,'Rotate oxygen conduit joints from scrubber to deck'],
   ['Observatory',-17.8,-3.8,'Sweep Pulsar Band',6,-1,5,'Lock telescope receivers onto three pulsar windows'],
   ['Comms',-15.8,-.2,'Patch Orbital Uplink',7,-1,6,'Rotate microwave waveguide joints to antenna dish'],
   ['Electrical',-18.8,8.8,'Sync Auxiliary Inverter',6,-1,7,'Match phase-lock frequencies across backup inverters'],
   ['Security',-13.8,19.8,'Lock Vault Override',7,-1,8,'Align armored power bus conduits to security mainframe'],
   ['Medical',15.8,-1.2,'Sync Biometric Scanner',6,-1,9,'Align pulse wave monitors to clear quarantine check'],
   ['Medical',23.4,0.2,'Deliver Med Kit',3,22,9,'Seal med pack here, then carry it to Botany Lab'],
   ['Solar Array',15.8,10.8,'Route Photovoltaic Bus',7,-1,10,'Connect solar collector lines into main station grid'],
   ['Solar Array',23.4,11.0,'Balance Wing Panels',1,-1,10,'Adjust solar azimuth dials and lock tracking brakes'],
   ['Cargo Bay',-9.8,19.8,'Verify Manifest Beacon',0,-1,11,'Enter freight docking sequence and unlock hoist'],
   ['Cargo Bay',1.8,15.2,'Stack Zero-G Crates',5,-1,11,'Tap drifting magnetic latches before cargo drifts'],
   ['Airlock & Docking',10.6,15.2,'Pressurize Docking Ring',6,-1,12,'Synchronize outer seal pressure gauges cleanly'],
   ['Airlock & Docking',10.6,20.2,'Wire Airlock Interlock',2,-1,12,'Connect hatch interlock wires and arm docking relays'],
   ['North Concourse',-.2,-8.2,'Route Spine Power',7,-1,100,'Rotate concourse conduit joints between core wings'],
   ['South Concourse',8.2,8.2,'Clean Corridor Filters',5,-1,101,'Purge dust vents rapidly along south deck spine'],
   ['West Spine',-8.2,1.2,'Calibrate Bulkhead Valves',1,-1,102,'Balance spine airlock dials and hold bulkhead lock'],
   ['East Spine',7.6,1.2,'Deliver Telemetry Core',3,24,103,'Pull telemetry chip here, carry it to Observatory']
  ]
 }),

 // 1: Haunted Mansion — Gothic Manor (48 x 52) with Secret Passage behind Library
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
   {id:8,number:8,name:'Attic Stairs',x1:-14,z1:7,x2:-6,z2:15,cx:-10,cz:11,px:-8.8,pz:10},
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
   ['h',7,-14,14,[[-10,1.85],[0,1.95],[10.5,1.9]]],
   ['v',-7,-15,7,[[-11,1.85],[0,1.95]]],
   ['v',7,-7,15,[[0,1.95],[11,1.85]]],
   ['h',-15,-24,24,[[-19,1.85],[0,1.95],[16,1.85]]],
   ['v',-8,-26,-15,[[-20.5,1.85]]],
   ['v',8,-26,-15,[[-20.5,1.85]]],
   ['v',-14,-15,-1,[[-11,1.85]]],
   ['v',-14,7,15,[]],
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
   [-8.4,-5.8,1.4,1.0,1.2,'table','#6c3a57','Velvet Settee'],
   [21.2,-6.5,1.8,1.8,2.5,'pillar','#5c3154','Sculpture Pedestal'],
   [-21,1.5,1.2,1.2,2.4,'crate','#3f2445','Dusty Chest'],
   [-15,21,2.0,2.0,2.7,'pillar','#442547','Cellar Vault Pillar'],
   [4,21.5,2.1,1.4,1.3,'crate','#4e2e52','Stone Sarcophagus'],
   [17.5,21.5,1.7,1.7,2.6,'shelf','#5b3054','Secret Archive']
  ],
  links:{0:[2,4,7,11],1:[0,2,4],2:[0,1,3],3:[2,6],4:[1,5,9],5:[0,4],6:[3,7],7:[0,6,12],8:[9,10],9:[4,8,10],10:[8,9,11],11:[0,10,12],12:[7,11]},
  spots:[
   ['Kitchen',-21.6,-18.2,'Brew Midnight Potion',1,-1,1,'Adjust cauldron dials to target runes and hold boil'],
   ['Kitchen',-11.2,-23.6,'Deliver Silver Chalice',3,2,1,'Polish chalice here, then set it in Dining Hall'],
   ['Dining Hall',-4.8,-17.8,'Align Haunted Candlesticks',0,-1,2,'Watch candle flicker order and light them back'],
   ['Dining Hall',5.2,-23.2,'Arrange Banquet Seals',4,-1,2,'Match family crest pairs and confirm seating key'],
   ['Chapel',21.4,-17.8,'Tune Organ Pipes',1,-1,3,'Calibrate 4 organ stops and hold harmonic chord'],
   ['Chapel',21.2,-23.4,'Banish Whispering Mist',5,-1,3,'Tap cursed wisps rapidly and ring sanctuary bell'],
   ['Library',-22.2,-12.5,'Sort Forbidden Tomes',4,-1,4,'Match arcane book spines and unlock index'],
   ['Library',-16.2,-3.6,'Deliver Dusty Grimoire',3,11,4,'Collect ancient tome here, then hide it in the Crypt'],
   ['Parlor',-12.2,-3.2,'Wind Grandfather Clock',0,-1,5,'Repeat pendulum chime sequence and lock gears'],
   ['Gallery',21.8,-11.5,'Restore Painted Frames',2,-1,6,'Wire hidden sconces and light gallery switches'],
   ['Gallery',21.4,-1.2,'Verify Velvet Seal',4,-1,6,'Match velvet portraits and enter curator cipher'],
   ['Portrait Hall',21.6,6.4,'Calm Moving Eyes',5,-1,7,'Tap glowing eyes before they close and seal frame'],
   ['Portrait Hall',21.4,12.5,'Route Chandelier Chain',2,-1,7,'Connect brass chains and balance candle relay'],
   ['Attic Stairs',-11.8,13.5,'Pry Open Cedar Trunk',1,-1,8,'Set 4 brass tumblers and pull trunk latch'],
   ['Secret Passage',-21,11.4,'Decode Shadow Runes',0,-1,9,'Trace stone rune sequence along hidden tunnel'],
   ['Basement',-21.5,19.2,'Light Furnace Pilot',5,-1,10,'Purge ash embers quickly and ignite boiler'],
   ['Basement',-7.8,23.4,'Deliver Boiler Key',3,1,10,'Forge iron key here, then carry it to Kitchen'],
   ['Crypt',-.8,23.2,'Unlock Marble Tomb',2,-1,11,'Route sarcophagus runes and toggle lock plates'],
   ['Study & Manor',14.5,23.4,'Inspect Occult Ledger',4,-1,12,'Match inked sigils and record witness note'],
   ['Study & Manor',21.4,17.8,'Seal Attic Vent',1,-1,12,'Dial brass damper vents and hold vacuum lock'],
   ['Kitchen',-18.8,-24.4,'Channel Hearth Chimney',7,-1,1,'Rotate iron flue dampers into an unbroken draft'],
   ['Dining Hall',-2.2,-24.4,'Sync Crystal Chimes',6,-1,2,'Match three spectral glass tones inside target bands'],
   ['Chapel',12.8,-20.8,'Channel Bell Rope',7,-1,3,'Align stone belfry conduits from altar to spire'],
   ['Chapel',10.2,-17.2,'Transcribe Choir Hymn',0,-1,3,'Repeat bell chord order and latch oak pew lock'],
   ['Library',-22.4,-4.8,'Align Brass Astrolabe',6,-1,4,'Synchronize three celestial brass rings in rhythm'],
   ['Parlor',-10.8,-5.4,'Connect Bell-Pull Wires',7,-1,5,'Route servant call conduits behind parlor wainscoting'],
   ['Gallery',15.6,-8.8,'Sync Spectral Lantern',6,-1,6,'Tune three stained-glass prism bands to clear fog'],
   ['Portrait Hall',15.6,5.2,'Patch Frame Hinges',7,-1,7,'Rotate gilded frame locks to silence creaking canvas'],
   ['Attic Stairs',-11.2,8.4,'Dust Cobweb Rafters',5,-1,8,'Clear spectral silk clusters cleanly along stairwell'],
   ['Secret Passage',-22.2,2.8,'Slide Bookcase Latch',6,-1,9,'Align three counterweight frequencies inside hidden wall'],
   ['Basement',-15.4,23.8,'Deliver Coal Bucket',3,25,10,'Load enchanted embers here, deliver to Parlor'],
   ['Crypt',7.2,16.8,'Seal Catacomb Niche',6,-1,11,'Match three echoing crypt chimes to seal tomb'],
   ['Crypt',8.8,23.4,'Trace Bone Sigils',4,-1,11,'Match carved crest pairs and seal iron gate'],
   ['Study & Manor',12.8,16.8,'Route Inked Cipher',7,-1,12,'Rotate brass desk gears into an unbroken seal'],
   ['North Foyer',7.2,-9.2,'Polish Foyer Mirror',5,-1,100,'Clear ghostly handprints swiftly across foyer glass'],
   ['West Hallway',-13.8,4.8,'Balance Sconce Flame',1,-1,101,'Dial gas sconce valves and hold steady candlelight'],
   ['East Hallway',8.6,-4.2,'Wire Bellboard Relay',2,-1,102,'Patch butler bell wires and toggle hallway switches'],
   ['South Gallery',4.2,8.8,'Deliver Wax Letter',3,18,103,'Stamp wax letter here, carry it to Study & Manor'],
   ['South-East Hall',8.8,10.2,'Sync Manor Pendulum',6,-1,104,'Match corridor chime waves inside three target rings'],
   ['West Foyer',-12.2,-12.2,'Reset Coat Rack Ward',0,-1,105,'Repeat guardian rune sequence near foyer door']
  ]
 }),

 // 2: Secret Laboratory — Twin-Spine Research Bunker (54 x 40)
 makeMap({
  name:'Secret Laboratory',accent:'#66ffd2',w:27,h:20,style:2,hubName:'Security Atrium',
  zones:[
   {id:1,number:1,name:'Chemical Lab',x1:-27,z1:-20,x2:-14,z2:-10,cx:-20.5,cz:-15,px:-17.5,pz:-12.8},
   {id:2,number:2,name:'Microscope Bay',x1:-14,z1:-20,x2:-1,z2:-10,cx:-7.5,cz:-15,px:-7.5,pz:-12.4},
   {id:3,number:3,name:'Computer Lab',x1:-1,z1:-20,x2:13,z2:-10,cx:6,cz:-15,px:6,pz:-12.8},
   {id:4,number:4,name:'Bio-Greenhouse',x1:13,z1:-20,x2:27,z2:-10,cx:20,cz:-15,px:17,pz:-12.8},
   {id:5,number:5,name:'Scanner Room',x1:-21,z1:-5,x2:-13,z2:5,cx:-17,cz:0,px:-17,pz:2.2},
   {id:6,number:6,name:'Centrifuge Bay',x1:-13,z1:-5,x2:-6,z2:5,cx:-9.5,cz:0,px:-9.5,pz:2.2},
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
   ['Chemical Lab',-24.2,-17.5,'Blend Volatile Reagents',1,-1,1,'Adjust beaker valves to target mix and stabilize'],
   ['Chemical Lab',-16.8,-17.8,'Deliver Acid Ampoule',3,9,1,'Seal acid vial here, then deliver to Freezer Vault'],
   ['Microscope Bay',-11.2,-17.6,'Focus Electron Lens',0,-1,2,'Match cellular pulse sequence and sharpen focus'],
   ['Microscope Bay',-3.6,-17.6,'Inspect Slide Array',4,-1,2,'Pair stained tissue cells and log specimen ID'],
   ['Computer Lab',1.8,-17.8,'Patch Kernel Matrix',2,-1,3,'Connect data ports and flip diagnostic relays'],
   ['Computer Lab',10.4,-17.6,'Purge Corrupted Cache',5,-1,3,'Clear rogue packets before buffer overflow'],
   ['Bio-Greenhouse',23.8,-17.6,'Balance Mist Nutrients',1,-1,4,'Set hydro mist gauges and hold irrigation valve'],
   ['Bio-Greenhouse',15.8,-17.6,'Deliver Seed Pod',3,10,4,'Pack mutant seed pod here, carry to Specimen Chamber'],
   ['Scanner Room',-17.2,-2.5,'Calibrate Bio-Scanner',0,-1,5,'Repeat wavelength sequence and verify scan lock'],
   ['Centrifuge Bay',-9.5,-2.5,'Spin Tube Array',5,-1,6,'Tap imbalanced vials rapidly and engage brake'],
   ['Medical Lab',10,-2.5,'Read Vital Telemetry',4,-1,7,'Match heart-wave pairs and log patient hash'],
   ['Air Filter',17.5,-2.5,'Flush Bio-Vents',2,-1,8,'Route intake ducts and open HEPA bypass matrix'],
   ['Freezer Vault',-24.2,17.5,'Cool Cryo Samples',1,-1,9,'Tune cryo thermostats and hold sub-zero seal'],
   ['Specimen Chamber',-11.2,17.6,'Stabilize Pod Zero',0,-1,10,'Repeat containment chime and lock magnetic seal'],
   ['Specimen Chamber',-3.0,17.6,'Log Mutated Strain',4,-1,10,'Decrypt DNA strand pairs and confirm sequence'],
   ['Incubator Vault',3.2,17.6,'Warm Culture Trays',1,-1,11,'Adjust thermal heaters and hold steady temperature'],
   ['Incubator Vault',11.0,17.6,'Deliver Serum Flask',3,7,11,'Synthesize serum here, carry it to Medical Lab'],
   ['Generator Core',24.2,17.6,'Charge Plasma Coils',2,-1,12,'Wire phase conduits and balance reactor breakers'],
   ['Generator Core',16.8,17.6,'Vent Arc Overload',5,-1,12,'Tap arc surges rapidly and discharge capacitor'],
   ['Computer Lab',10.6,-12.4,'Verify Firewall Key',0,-1,3,'Enter encryption tone sequence to arm security door'],
   ['Chemical Lab',-21.2,-12.2,'Route Glass Pipettes',7,-1,1,'Rotate condenser tubing into an unbroken reagent loop'],
   ['Microscope Bay',-11.2,-12.2,'Sync Laser Interferometer',6,-1,2,'Align three laser wavelengths inside calibration bands'],
   ['Computer Lab',2.6,-12.2,'Route Fiber Backplane',7,-1,3,'Rotate optical fiber switches between server racks'],
   ['Bio-Greenhouse',21.2,-12.2,'Sync UV Canopy Pulse',6,-1,4,'Lock grow-light frequencies across three spectrum zones'],
   ['Scanner Room',-19.2,3.0,'Align MRI Harmonics',6,-1,5,'Match magnetic resonance waves inside green bands'],
   ['Centrifuge Bay',-11.4,3.0,'Route Vacuum Manifold',7,-1,6,'Connect centrifuge suction manifolds and seal chamber'],
   ['Medical Lab',7.6,3.0,'Deliver Blood Vial',3,20,7,'Label plasma sample here, bring to Chemical Lab'],
   ['Air Filter',15.6,3.0,'Sync Ion Scrubber',6,-1,8,'Tune electrostatic filter frequencies cleanly'],
   ['Freezer Vault',-15.6,11.8,'Clear Frost Coils',5,-1,9,'Tap ice crystals swiftly before cryo lock freezes'],
   ['Freezer Vault',-25.2,12.2,'Route Liquid Nitrogen',7,-1,9,'Rotate insulated cryo pipes into storage manifold'],
   ['Specimen Chamber',-11.4,11.8,'Balance Bio Pressure',1,-1,10,'Tune containment pressure sliders and hold seal'],
   ['Incubator Vault',2.2,11.8,'Sync Warmth Pulse',6,-1,11,'Match incubator thermal waves inside three bands'],
   ['Incubator Vault',11.8,11.8,'Check Embryo Culture',4,-1,11,'Pair bio-sample dishes and enter growth log code'],
   ['Generator Core',21.2,11.8,'Deliver Fusion Cell',3,26,12,'Charge core cell here, bring to Scanner Room'],
   ['North Research Spine',.2,-7.6,'Scrub Overhead Sensors',5,-1,100,'Clear dust spores quickly along research spine'],
   ['North Research Spine',-14.2,-7.6,'Wire Corridor Locks',2,-1,100,'Connect bulkhead security wires and balance relays'],
   ['South Containment Spine',.2,7.4,'Seal Hatch Telemetry',0,-1,101,'Repeat containment code along south corridor'],
   ['South Containment Spine',13.6,7.4,'Route Coolant Bypass',7,-1,101,'Rotate corridor coolant pipes toward Generator Core'],
   ['West Airlock Hall',-24.2,5.6,'Test Airlock Seals',1,-1,102,'Calibrate outer pressure gauges and lock vestibule'],
   ['East Reactor Hall',24.2,5.6,'Sync Radiation Monitor',6,-1,103,'Align dosimeter wavelengths across three bands']
  ]
 }),

 // 3: Luxury Cruise Ship — Ocean Vessel Hull (60 x 36) with Tapered Bow & Sunlit Pool Deck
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
   {id:8,number:8,name:'Galley Kitchen',x1:10,z1:-18,x2:21,z2:-5,cx:15.5,cz:-11.5,px:15.5,pz:-8.5},
   {id:9,number:9,name:'Lifeboats',x1:10,z1:5,x2:21,z2:18,cx:15.5,cz:11.5,px:15.5,pz:8.5},
   {id:10,number:10,name:'Engine Room',x1:21,z1:-18,x2:30,z2:-2,cx:25.5,cz:-10,px:23.4,pz:-10},
   {id:11,number:11,name:'Water Pump',x1:21,z1:-2,x2:30,z2:8,cx:25.5,cz:3,px:23.5,pz:3},
   {id:12,number:12,name:'Propeller Deck',x1:21,z1:8,x2:30,z2:18,cx:25.5,cz:13,px:23.5,pz:13},
   {id:0,number:0,name:'Ship Atrium',x1:-6,z1:-6,x2:8,z2:6,cx:1,cz:0,px:0,pz:0},
   {id:100,number:0,name:'Fore Deck',x1:-19,z1:-6,x2:-6,z2:6,cx:-12.5,cz:0,pad:false},
   {id:101,number:0,name:'Aft Deck',x1:8,z1:-5,x2:21,z2:5,cx:14.5,cz:0,pad:false}
  ],
  lines:[
   ['v',-24,-18,-11,[]],['h',-11,-30,-24,[]],
   ['v',-24,11,18,[]],['h',11,-30,-24,[]],
   ['v',-19,-11,11,[[0,1.95]]],
   ['h',-11,-24,-14,[[-21.5,1.85]]],
   ['h',11,-24,-14,[[-21.5,1.85]]],
   ['v',-14,-18,-6,[[-14.5,1.85]]],
   ['v',-14,6,18,[[14.5,1.85]]],
   ['h',-6,-19,10,[[-9,1.85],[2,1.95]]],
   ['h',6,-19,10,[[-9,1.85],[2,1.95]]],
   ['v',-6,-6,6,[[0,1.95]]],
   ['v',8,-6,6,[[0,1.95]]],
   ['v',-4,-18,-6,[[-12,1.85]]],
   ['v',-4,6,18,[[12,1.85]]],
   ['v',10,-18,-5,[[-12,1.85]]],
   ['v',10,5,18,[[12,1.85]]],
   ['h',-5,8,21,[[14.5,1.85]]],
   ['h',5,8,21,[[14.5,1.85]]],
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
   ['Control Bridge',-27.5,-6.2,'Plot Ocean Heading',0,-1,1,'Repeat sonar beacon pattern and lock autopilot'],
   ['Control Bridge',-27.5,6.2,'Deliver Captain Log',3,7,1,'Verify logbook here, then deliver to Dining Hall'],
   ['Radar Deck',-20.8,-15.2,'Scan Horizon Sweep',5,-1,2,'Clear weather blips swiftly and reset radar dish'],
   ['Radio Room',-20.8,15.2,'Transmit SOS Test',2,-1,3,'Wire radio jacks and set distress relay switches'],
   ['VIP Cabins',-11.5,-15.6,'Check Boarding Passes',4,-1,4,'Match suite keycard pairs and enter cabin code'],
   ['VIP Cabins',-6.2,-15.4,'Balance Cabin AC',1,-1,4,'Tune 4 deck climate dials and hold airflow valve'],
   ['Lounge',-11.8,15.4,'Tune Grand Piano',0,-1,5,'Listen and replay melody keys for tonight’s show'],
   ['Lounge',-6.2,15.4,'Mix Mocktail Tray',4,-1,5,'Match citrus garnish pairs and log order code'],
   ['Swimming Pool',-1.2,-15.6,'Clean Pool Skimmer',5,-1,6,'Skim floating leaves quickly and flush pump filter'],
   ['Swimming Pool',7.2,-15.4,'Deliver Towel Stack',3,4,6,'Collect warm towels here, bring to VIP Cabins'],
   ['Dining Hall',-1.2,15.4,'Plate Captain Dessert',4,-1,7,'Match pastry orders and confirm table ticket'],
   ['Dining Hall',7.2,15.4,'Set Chandelier Dimmer',2,-1,7,'Wire brass sconces and balance ballroom relays'],
   ['Galley Kitchen',12.4,-15.6,'Check Pantry Fridge',1,-1,8,'Adjust 4 freezer thermostats and seal door'],
   ['Galley Kitchen',18.8,-15.2,'Deliver Gourmet Dish',3,5,8,'Plate entrée here, then carry it to Lounge'],
   ['Lifeboats',12.4,15.6,'Load Flare Packs',2,-1,9,'Connect safety beacons and verify launch matrix'],
   ['Lifeboats',18.8,15.4,'Check Davit Winches',1,-1,9,'Calibrate pulley tension gauges and lock brake'],
   ['Engine Room',27.2,-14.8,'Prime Steam Turbines',0,-1,10,'Repeat pressure sequence and engage drive shaft'],
   ['Engine Room',27.2,-5.2,'Vent Boiler Steam',5,-1,10,'Tap red steam valves rapidly and flush manifold'],
   ['Water Pump',27.4,3.0,'Drain Bilge Tank',1,-1,11,'Tune pump flow sliders and hold valve seal'],
   ['Propeller Deck',27.2,14.8,'Clear Intake Grate',5,-1,12,'Clear kelp clogs quickly and restart stern prop'],
   ['Control Bridge',-21.2,-3.2,'Sync Gyro Stabilizers',6,-1,1,'Align three ship roll gyro waves within safe arcs'],
   ['Control Bridge',-21.2,3.2,'Route Helm Hydraulics',7,-1,1,'Rotate rudder hydraulic conduits from bridge to stern'],
   ['Radar Deck',-16.2,-12.8,'Sync Doppler Sweep',6,-1,2,'Match three coastal radar pulse frequencies'],
   ['Radio Room',-16.2,12.8,'Log Morse Dispatch',0,-1,3,'Repeat marine distress tone sequence into radio'],
   ['VIP Cabins',-11.8,-7.8,'Route Suite Plumbing',7,-1,4,'Rotate hot water supply pipes across VIP deck'],
   ['Lounge',-8.8,7.8,'Sync Stage Spotlights',6,-1,5,'Tune three dimmer waves for the ballroom show'],
   ['Swimming Pool',3.2,-7.8,'Route Pool Circulation',7,-1,6,'Rotate deck filter conduits from skimmer to pump'],
   ['Dining Hall',3.2,7.8,'Deliver Gala Menu',3,20,7,'Print dinner menu here, deliver to Control Bridge'],
   ['Galley Kitchen',11.8,-7.6,'Route Dishwater Line',7,-1,8,'Connect copper galley steam lines cleanly'],
   ['Galley Kitchen',17.8,-7.6,'Sync Oven Thermals',6,-1,8,'Lock convection oven waves across three bake zones'],
   ['Lifeboats',11.8,7.2,'Inventory Rations',4,-1,9,'Pair emergency ration seals and confirm locker ID'],
   ['Engine Room',22.4,-7.4,'Sync Piston Timing',6,-1,10,'Align three marine diesel cylinder timings'],
   ['Engine Room',22.4,-14.8,'Route Fuel Manifold',7,-1,10,'Rotate bunker fuel valves to starboard turbine'],
   ['Water Pump',22.4,-0.2,'Route Ballast Pipes',7,-1,11,'Rotate starboard ballast conduits and balance trim'],
   ['Water Pump',22.4,6.2,'Wire Pump Relays',2,-1,11,'Patch bilge switch wires and toggle pump breakers'],
   ['Propeller Deck',22.4,9.8,'Balance Shaft Bearing',1,-1,12,'Tune stern bearing oil gauges and hold seal'],
   ['Propeller Deck',22.4,15.8,'Deliver Drive Bolt',3,31,12,'Inspect drive bolt here, carry to Engine Room'],
   ['Fore Deck',-9.8,0.2,'Check Bow Mooring',0,-1,100,'Repeat deck winch whistle order and lock capstan'],
   ['Aft Deck',10.6,0.2,'Wash Aft Promenade',5,-1,101,'Clear sea spray puddles swiftly along aft walkway'],
   ['Aft Deck',16.8,0.2,'Align Sun Loungers',4,-1,101,'Pair umbrella tags and confirm promenade count']
  ]
 }),

 // 4: Toy Factory — Conveyor Ring + Warehouse Maze (50 x 50)
 makeMap({
  name:'Toy Factory',accent:'#ff9d79',w:25,h:25,style:4,hubName:'Clock Plaza',
  zones:[
   {id:1,number:1,name:'Control Centre',x1:-25,z1:-25,x2:-9,z2:-16,cx:-17,cz:-20.5,px:-14,pz:-18.2},
   {id:2,number:2,name:'Paint Shop',x1:-9,z1:-25,x2:8,z2:-16,cx:-.5,cz:-20.5,px:-.5,pz:-18.2},
   {id:3,number:3,name:'Mold Press',x1:8,z1:-25,x2:25,z2:-16,cx:16.5,cz:-20.5,px:13.5,pz:-18.2},
   {id:4,number:4,name:'Workshop',x1:16,z1:-16,x2:25,z2:0,cx:20.5,cz:-8,px:18.2,pz:-8},
   {id:5,number:5,name:'Stuffing Bay',x1:16,z1:0,x2:25,z2:14,cx:20.5,cz:7,px:18.2,pz:7},
   {id:6,number:6,name:'Dispatch Dock',x1:14,z1:14,x2:25,z2:25,cx:19.5,cz:19.5,px:17,pz:17},
   {id:7,number:7,name:'Packaging Room',x1:-2,z1:16,x2:14,z2:25,cx:6,cz:20.5,px:6,pz:18.2},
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
   ['v',16,-16,14,[[-8,1.85],[7,1.85]]],
   ['h',16,-25,14,[[-11,1.85],[6,1.85]]],
   ['h',14,14,25,[[19.5,1.85]]],
   ['v',14,14,25,[[19.5,1.85]]],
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
   ['Control Centre',-22.2,-22.2,'Boot Factory Console',0,-1,1,'Repeat chime sequence to wake assembly robots'],
   ['Control Centre',-11.8,-22.4,'Sync Master Clock',2,-1,1,'Wire gear relays and flip master clock switches'],
   ['Paint Shop',-6.2,-22.4,'Mix Pastel Glazes',1,-1,2,'Calibrate 4 pigment sliders and hold vat blend'],
   ['Paint Shop',5.4,-22.4,'Deliver Spray Nozzle',3,4,2,'Clean paint nozzle here, deliver to Workshop'],
   ['Mold Press',11.6,-22.4,'Shape Plush Molds',5,-1,3,'Clear excess plastic flash swiftly and stamp mold'],
   ['Mold Press',22.2,-22.2,'Warm Press Heaters',1,-1,3,'Dial press temperatures and hold lock pressure'],
   ['Workshop',22.2,-12.5,'Tune Clockwork Bots',2,-1,4,'Patch servo ports and toggle bot calibration matrix'],
   ['Workshop',22.2,-3.2,'Calibrate Spring Gears',0,-1,4,'Match wind-up sequence and test gear torque'],
   ['Stuffing Bay',22.2,3.4,'Fill Cloud Plushies',5,-1,5,'Tap fluff pods quickly and puff stitch seam'],
   ['Stuffing Bay',22.2,11.2,'Deliver Ribbon Box',3,7,5,'Pack satin ribbons here, bring to Packaging Room'],
   ['Dispatch Dock',22.4,16.4,'Scan Parcel Barcodes',4,-1,6,'Match shipping label pairs and confirm route ID'],
   ['Packaging Room',1.2,22.4,'Fold Gift Cartons',4,-1,7,'Match box pattern pairs and lock flap seal'],
   ['Packaging Room',11.2,22.4,'Deliver Gift Tag',3,6,7,'Print gift tag here, carry it to Dispatch Dock'],
   ['Storage Warehouse',-22.4,18.2,'Index Crate Shelves',2,-1,8,'Route inventory wires and balance shelf relays'],
   ['Storage Warehouse',-14.2,22.4,'Organize Toy Bins',4,-1,8,'Pair mismatched toy icons and save stock log'],
   ['Quality Lab',-22.2,6.4,'Test Bounce Springs',1,-1,9,'Tune compression testers and hold stress gauge'],
   ['Quality Lab',-22.2,13.4,'Inspect Stitch Seams',5,-1,9,'Tap loose threads cleanly before inspection ends'],
   ['Production Floor',-22.2,-12.5,'Assemble Toy Heads',0,-1,10,'Repeat assembly signal and snap plush head on'],
   ['Production Floor',-22.2,-2.5,'Deliver Plush Core',3,5,10,'Stamp toy heart here, bring it to Stuffing Bay'],
   ['North Conveyor Line',4.2,-11,'Sync North Belt Drive',1,-1,100,'Match conveyor motor speeds and engage clutch'],
   ['Control Centre',-17.2,-17.8,'Sync Robot Telemetry',6,-1,1,'Align three automation signals across conveyor bays'],
   ['Paint Shop',-2.8,-17.8,'Route Paint Tubes',7,-1,2,'Rotate pastel pigment pipes from vat to sprayers'],
   ['Paint Shop',2.2,-17.8,'Match Enamel Sheen',6,-1,2,'Synchronize three drying lamp frequency bands'],
   ['Mold Press',17.2,-17.8,'Route Steam Press Line',7,-1,3,'Connect cast-iron steam conduits to mold cavity'],
   ['Workshop',17.4,-5.4,'Sync Music Box Reed',6,-1,4,'Match three music-box chime bands cleanly'],
   ['Workshop',17.4,-13.6,'Oil Winding Gears',5,-1,4,'Tap squeaky brass gears swiftly to lubricate axle'],
   ['Stuffing Bay',17.4,1.6,'Route Fluff Chutes',7,-1,5,'Rotate overhead cotton blower chutes to hoppers'],
   ['Stuffing Bay',17.4,9.4,'Check Voice Boxes',0,-1,5,'Repeat squeaker chime order before sealing plush'],
   ['Dispatch Dock',19.2,23.2,'Deliver Toy Manifest',3,20,6,'Seal manifest clipboard here, deliver to Control Centre'],
   ['Dispatch Dock',15.6,15.6,'Route Loading Ramp',7,-1,6,'Align hydraulic dock lift pipes into locked flow'],
   ['Packaging Room',8.2,17.4,'Sync Shrink Tunnel',6,-1,7,'Lock three heat-shrink belt waves inside green zone'],
   ['Storage Warehouse',-6.4,17.4,'Pair Plush Stock',4,-1,8,'Match boxed plushie tags and log shelf inventory'],
   ['Storage Warehouse',-4.2,22.8,'Wire Forklift Charger',2,-1,8,'Connect charger leads and toggle warehouse breakers'],
   ['Quality Lab',-17.8,5.2,'Sync Squeaker Pitch',6,-1,9,'Align acoustic test waves inside three toy pitch bands'],
   ['Quality Lab',-17.8,12.2,'Stress-Test Button Eyes',1,-1,9,'Dial pull-gauge sliders and hold safety check'],
   ['Production Floor',-17.8,-8.8,'Route Sewing Power',7,-1,10,'Rotate floor conduit elbows to stitcher station'],
   ['Production Floor',-17.8,1.2,'Clear Jammed Gears',5,-1,10,'Tap snagged ribbon scraps rapidly off main spool'],
   ['North Conveyor Line',-8.8,-7.8,'Align Diverter Gate',0,-1,100,'Repeat gate switch order along north assembly belt'],
   ['East Conveyor Line',7.6,4.2,'Sync East Belt Rollers',6,-1,101,'Lock three roller speed waves along east line'],
   ['South Conveyor Line',-5.2,7.6,'Route South Pneumatic',7,-1,102,'Rotate air-tube junctions along south conveyor belt']
  ]
 })
]
const colors=['#ff9ec4','#89c4ff','#a5efc5','#ffe078','#bfa2ff','#4c475a','#fff8f4','#ff9d76'];
const closet={species:['Bunny','Panda','Cat','Bear','Duck','Sheep'],color:colors,pattern:['Plain','Snow bib','Freckles','Blaze'],eyes:['Sparkle','Ocean','Starry','Happy'],face:['Smile','Cat smile','Wink joy','Playful'],hat:['None','Sprout','Cap','Crown','Halo'],glasses:['None','Round','Shades','Stardust'],accessory:['None','Scarf','Bow tie','Backpack','Headphones'],outfit:['Signature','Pink Hoodie','Sky Hoodie','Royal Cape','Star Hoodie']};
const basic=Object.fromEntries(Object.keys(closet).map(k=>[k,0]));
function need(k,i){return ['hat','glasses','accessory','outfit'].includes(k)&&i>=3?i-1:1}
const dist=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
function solid(m,x,z,pad=.57){
 const map=maps[m];if(!map)return false
 const [,,w,h,spots,walls,meta]=map
 if(Math.abs(x)>w-pad||Math.abs(z)>h-pad)return true
 for(const [x1,z1,x2,z2] of meta.voids)if(x>x1-pad&&x<x2+pad&&z>z1-pad&&z<z2+pad)return true
 for(const [a,c,u,v] of walls)if(Math.abs(x-a)<u/2+pad&&Math.abs(z-c)<v/2+pad)return true
 for(const [ox,oz,ow,od] of meta.obstacles)if(Math.abs(x-ox)<ow/2+pad&&Math.abs(z-oz)<od/2+pad)return true
 for(const [,a,c] of spots)if(Math.hypot(x-a,z-c)<.92+pad)return true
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
function clearLine(m,a,b,pad=.57){
 const dx=b.x-a.x,dz=b.z-a.z,d=Math.hypot(dx,dz)
 const n=Math.max(1,Math.ceil(d*6))
 for(let i=1;i<=n;i++){
  const f=i/n,x=a.x+dx*f,z=a.z+dz*f
  if(pad>0?solid(m,x,z,pad):sightBlocked(m,x,z))return false
 }
 return true
}
function clearMove(m,a,b){
 if(clearLine(m,a,b,.555))return true
 if(clearLine(m,a,{x:b.x,z:a.z},.555)&&clearLine(m,{x:b.x,z:a.z},b,.555))return true
 if(clearLine(m,a,{x:a.x,z:b.z},.555)&&clearLine(m,{x:a.x,z:b.z},b,.555))return true
 return false
}
function dealMissions(m,uids,randFn){
 const total=maps[m][4].length
 const deck=Array.from({length:total},(_,i)=>i)
 for(let i=deck.length-1;i>0;i--){
  const j=randFn(i+1)
  ;[deck[i],deck[j]]=[deck[j],deck[i]]
 }
 const assigned={},used=new Set()
 uids.forEach((uid,idx)=>{
  const slice=[]
  for(let k=0;k<MISSIONS_PER_PLAYER;k++){
   const mid=deck[idx*MISSIONS_PER_PLAYER+k]
   if(Number.isInteger(mid)&&!used.has(mid)){used.add(mid);slice.push(mid)}
  }
  assigned[uid]=slice
 })
 return assigned
}
function buildChallenge(m,i,stage=0,randFn=n=>Math.floor(Math.random()*n)){
 const spot=maps[m]?.[4]?.[i]
 if(!spot)return null
 const kind=spot[4]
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
 if(JSON.stringify(answer.seq)!==JSON.stringify(challenge.seq))return false
 if(challenge.kind===0)return answer.locksDone===true
 if(challenge.kind===1)return answer.held===true
 if(challenge.kind===2)return answer.relayDone===true
 if(challenge.kind===3)return true
 if(challenge.kind===4)return answer.pairsDone===true
 if(challenge.kind===6)return answer.syncDone===true
 if(challenge.kind===7)return answer.pathDone===true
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
 Object.assign(s,{phase:'play',total:0,progress:0,started:t,revealUntil:playAt,matchRemaining:MATCH_DURATION_MS,playResumedAt:playAt,bodies:{},voted:{},playerDone:{},chat:[],dark:0,event:'',jesterEjected:'',alarm:playAt+12000,round:1,meetPhase:'',meetMeta:null,voteResult:null,matchKills:{},matchDeaths:{},acFlags:{},acLog:[]})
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
 Object.assign(r.a[u],{moving:now(),credit:.65,challenge:null})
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
 if(!nonBad.length||(bad.length>=2&&bad.length>=nonBad.length))return finish(r,'Imposter',bad.length>=2?'Imposters hold the majority':'Last player standing')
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
 const playTimeMs=Math.max(0,Math.min(660000,s.started?(t-s.started):0))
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
 if(op==='portal'){
  const trip=portalTrip(s.map,p,b.to,t,roster(r).sort().indexOf(u))
  check(trip,'Stand on a ready portal and choose another room')
  Object.assign(p,trip)
  Object.assign(a,{moving:t,credit:.65,challenge:null})
  r.dirty?.delete(u)
  publish(r)
  return trip
 }
 if(op==='move'){
  if(a.acUntil&&t<a.acUntil)return {correct:{x:p.x,z:p.z,yaw:p.yaw},cooldownUntil:a.acUntil}
  const {x,z,yaw}=b,d=dist(p,b),budget=Math.min(2.6,a.credit+(t-a.moving)*.0056)
  if(![x,z,yaw].every(Number.isFinite)||Math.abs(yaw)>7||d>budget+.01||!accessible(s.map,b)||!clearMove(s.map,p,b)){
   a.acStrikes=(a.acStrikes||0)+1;a.acLastStrike=t
   if(a.acStrikes>=3){
    a.acUntil=t+(a.acStrikes>=6?10000:4000)
    s.acFlags=s.acFlags||{};s.acFlags[u]={strikes:a.acStrikes,until:a.acUntil}
    s.acLog=s.acLog||[];s.acLog.unshift({u,op:'move',reason:d>budget+.01?'speed':'solid',at:t});if(s.acLog.length>20)s.acLog.length=20
   }
   return {correct:{x:p.x,z:p.z,yaw:p.yaw},...(a.acUntil>t?{cooldownUntil:a.acUntil}:{})}
  }
  if(a.acStrikes>0&&t-(a.acLastStrike||0)>6000)a.acStrikes=Math.max(0,a.acStrikes-1)
  const anim=d>.01?'walk':'idle'
  const changed=d>.004||Math.abs(yaw-p.yaw)>.02||p.anim!==anim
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
  const isDelivery=spot[4]===3
  if(op==='begin'){
   const step=isDelivery&&a.carrying===i?1:0
   const targetPos=step===1?maps[s.map][4][spot[5]]:spot
   const targetZone=step===1?maps[s.map][4][spot[5]][6]:spot[6]
   check(zoneAt(s.map,p)===targetZone&&dist(p,{x:targetPos[1],z:targetPos[2]})<3.4,'Move closer to your mission objective')
   const ch=buildChallenge(s.map,i,step,randomInt)
   a.challenge={...ch,t,round:s.round}
   return ch
  }
  const c=a.challenge;a.challenge=null
  check(c&&c.i===i&&c.round===s.round&&t-c.t>=(c.minMs||1600)&&t-c.t<120000,'Complete all mission steps carefully')
  if(op==='stage'){
   check(isDelivery&&c.stage===0&&verifyChallengeAnswer(c,b.answer),'Retry the pickup step')
   a.carrying=i
   return secret(r,u)
  }
  if(isDelivery)check(c.stage===1&&a.carrying===i&&zoneAt(s.map,p)===maps[s.map][4][spot[5]][6],'Deliver the item to the destination first')
  else check(zoneAt(s.map,p)===spot[6],'Stay near the mission station')
  check(verifyChallengeAnswer(c,b.answer),'Verify the calibration and try again')
  a.done.push(i)
  if(a.carrying===i)a.carrying=null
  if(crew(a)){s.playerDone[u]=a.done.length;victory(r)}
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
    check(a.role==='Reviver'&&!a.revived&&Object.hasOwn(s.bodies,target)&&near(s.bodies[target],3))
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
     if(other.guardedUntil>t&&other.guardedBy&&s.players[other.guardedBy]&&!s.players[other.guardedBy].dead){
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
   if(rem<=0)finish(r,'Imposter','Time ran out')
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

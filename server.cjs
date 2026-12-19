// PUFFY PANIC | run a single authority process behind HTTPS.
'use strict'
const http=require('node:http'),fs=require('node:fs'),{randomInt,randomUUID}=require('node:crypto')
const projectId=process.env.FIREBASE_PROJECT_ID||'puffy-panic',databaseURL=(process.env.FIREBASE_DATABASE_URL||process.env.DATABASE_URL||'').trim().replace(/\/+$/,'')
const startedAt=Date.now()
const redact=v=>String(v??'').replace(/Bearer\s+[A-Za-z0-9._-]+/gi,'Bearer [REDACTED]').replace(/(token|password|secret|apiKey|credential|authorization)=[^&\s"']+/gi,'$1=[REDACTED]').replace(/AIza[0-9A-Za-z_-]{20,}/g,'[REDACTED_KEY]').replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,'[REDACTED_EMAIL]').replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,'[REDACTED_JWT]').slice(0,1200)
const serverLogs=[]
const pushServerLog=(severity,category,message,err=null,component='server.cjs',meta={})=>{
 const msg=redact(message),ts=new Date().toISOString(),urlStr=meta.url?redact(meta.url):''
 const existing=serverLogs.find(x=>x.state==='active'&&x.severity===severity&&x.category===category&&x.message===msg&&(x.url||'')===urlStr)
 if(existing){existing.count=(existing.count||1)+1;existing.lastTs=ts;existing.ts=ts;return}
 const entry={id:'srv_'+Date.now()+'_'+Math.random().toString(36).slice(2,6),ts,firstTs:ts,lastTs:ts,count:1,severity,category,message:msg,component,version:versionInfo.currentVersion,sourceSide:'server',state:'active',...(meta.status?{status:meta.status}:{}),...(urlStr?{url:urlStr}:{}),...(err?.stack?{stack:redact(String(err.stack).split('\n').slice(0,6).join('\n'))}:{})}
 serverLogs.unshift(entry);if(serverLogs.length>60)serverLogs.length=60
}
let versionInfo={currentVersion:'1.5.0',latestVersion:'1.5.0',minSupportedVersion:'1.5.0',mandatory:false,releaseNotes:'',updateUrl:'/',publishedAt:''}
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
// Only explicit ballots count. A tied lead or a winning skip leaves the roster intact.
function voteTarget(living,votes){
 const tally=new Map()
 for(const uid of living){
  const target=votes[uid]
  if(target==='skip'||living.includes(target))tally.set(target,(tally.get(target)||0)+1)
 }
 const [[top,count]=[],second]=[...tally].sort((a,b)=>b[1]-a[1])
 return top&&top!=='skip'&&count!==second?.[1]?top:null
}
// Perimeter rooms have walkable doors to their neighbours and to the inner hall.
// The same geometry drives movement, sight, portal placement and both transports.
const deckCells=[0,1,2,3,7,11,15,14,13,12,8,4]
const hubId=12,portalCooldown=4000
function buildDeck(name,accent,tasks,order,style){
 const walls=[],doors=[],pads=[],spots=[],cells=Array(16).fill(hubId)
 const size=11,half=22
 for(let k=0;k<12;k++){
  const cell=deckCells[k],i=order[k],col=cell%4,row=cell>>2
  const cx=(col-1.5)*size,cz=(row-1.5)*size
  const sx=Math.sign(cx),sz=Math.sign(cz)
  cells[cell]=i
  spots[i]=[tasks[i][0],cx-1.8*sx,cz-1.8*sz,tasks[i][1]]
  pads[i]={id:i,number:(k+11)%12+1,name:tasks[i][0],cell,cx,cz,x:cx+2.35*sx,z:cz+2.35*sz,yaw:Math.atan2(-sx,-sz)}
 }
 pads.push({id:hubId,number:0,name:['Launch Hall','Grand Hall','Atrium','Promenade','Clock Plaza'][style],cell:-1,cx:0,cz:0,x:0,z:0,yaw:0})
 function divider(x,z,vertical,length,open,offset=0){
  const axis=(shift,len)=>walls.push(vertical?[x,z+shift,.42,len]:[x+shift,z,len,.42])
  if(!open){axis(0,length);return}
  const gap=1.85
  const left=length/2+offset-gap,right=length/2-offset-gap
  axis((left-length)/2,left);axis((length-right)/2,right)
  doors.push([x+(vertical?0:offset),z+(vertical?offset:0),vertical,gap])
 }
 for(let i=1;i<=3;i++)for(let j=0;j<4;j++){
  const rim=j===0||j===3
  if(!rim&&i===2)continue
  const line=i*size-half,mid=(j-1.5)*size
  const offset=((i+j+style)%2?1:-1)*.65
  divider(line,mid,true,size,!rim||i!==2||style%2===0,offset)
  divider(mid,line,false,size,!rim||i!==2||style%2===1,-offset)
 }
 // Sheltered hub with four archways and an outer walkway.
 for(const side of [-6,6]){
  divider(side,0,true,12,true)
  divider(0,side,false,12,true)
 }
 // A doorway belongs to the later of the two rooms it touches.
 const numberAt=(x,z)=>pads[cells[Math.floor((z+half)/size)*4+Math.floor((x+half)/size)]].number
 const gates=[]
 for(const [x,z,vertical,gap] of doors){
  const dx=vertical?.5:0,dz=vertical?0:.5
  const number=Math.max(numberAt(x-dx,z-dz),numberAt(x+dx,z+dz))
  if(number>4)gates.push({x,z,vertical,gap,number})
 }
 const screens=[]
 for(const {cx,cz,number} of pads){
  if(!number)continue
  // A curved alcove shelters the station, leaving two clear routes around it.
  const side=(style+number)%2===0
  screens.push([cx+(side?2.55:-2.55)*Math.sign(cx),cz+(side?-2.55:2.55)*Math.sign(cz),1.1,number])
 }
 return [name,accent,half,half,spots,walls,{pads,cells,doors,gates,screens}]
}
function openRooms(progress){
 return Math.min(12,4+2*Math.floor(Math.max(0,progress||0)/2))
}
function accessible(m,p,progress){
 const id=zoneAt(m,p)
 return id===13||id>=0&&maps[m][6].pads[id].number<=openRooms(progress)
}
function blocked(m,x,z,pad,progress){
 const {screens,gates,pads}=maps[m][6]
 const roomPad=pads[zoneAt(m,{x,z})]
 if(roomPad?.number){
  const dx=Math.max(0,Math.abs(x-roomPad.cx)-3.1),dz=Math.max(0,Math.abs(z-roomPad.cz)-3.1)
  if(dx&&dz&&dx*dx+dz*dz>(2.25-pad)**2)return true
 }
 for(const [cx,cz,r] of screens)if((x-cx)**2+(z-cz)**2<(r+pad)**2)return true
 const limit=openRooms(progress)
 if(limit<12)for(const door of gates){
  if(door.number<=limit)continue
  const dx=Math.abs(x-door.x),dz=Math.abs(z-door.z)
  if((door.vertical?dx:dz)<.23+pad&&(door.vertical?dz:dx)<door.gap+pad)return true
 }
 return false
}
function zoneAt(m,p){
 const col=Math.floor((p.x+22)/11),row=Math.floor((p.z+22)/11)
 if(col<0||col>3||row<0||row>3)return -1
 const id=maps[m][6].cells[row*4+col]
 return id===hubId&&Math.max(Math.abs(p.x),Math.abs(p.z))>6?13:id
}
function sameZone(m,a,b){
 const zone=zoneAt(m,a)
 return zone>=0&&zone===zoneAt(m,b)
}
function inSight(m,a,b,range){
 const x=a.x-b.x,z=a.z-b.z
 return x*x+z*z<=range*range&&sameZone(m,a,b)&&clearLine(m,a,b,0)
}
function padAt(m,p,radius=2){
 const pad=maps[m][6].pads[zoneAt(m,p)]
 return pad&&Math.hypot(pad.x-p.x,pad.z-p.z)<=radius?pad:null
}
function linked(from,to){
 return to.number>0&&Math.abs(from.number-to.number)===1
}
function portalTrip(m,p,to,t,seat=0,progress=0){
 const from=padAt(m,p,2.35),pad=Number.isInteger(to)&&maps[m][6].pads[to]
 if(!from||!pad||Math.max(from.number,pad.number)>openRooms(progress)||!linked(from,pad)||t<(p.warpAt||0)+portalCooldown||solid(m,pad.x,pad.z))return null
 const angle=seat*Math.PI*2/5
 const x=pad.x+1.24*Math.sin(angle),z=pad.z+1.24*Math.cos(angle)
 if(solid(m,x,z))return null
 return {x,z,yaw:Math.atan2(pad.cx-x,pad.cz-z),anim:'idle',mvAt:t,warpAt:t}
}
const maps=[
 buildDeck("Space Station","#72e9ff",[
  ["Reactor","Restart core"],
  ["Medical","Scan vitals"],
  ["Security","Decrypt footage"],
  ["Electrical","Route power"],
  ["Oxygen Control","Balance oxygen"],
  ["Airlock","Seal hatch"],
  ["Observatory","Align telescope"],
  ["Docking Bay","Secure clamps"],
  ["Cargo Bay","Index cargo"],
  ["Thrusters","Balance thrust"],
  ["Comms","Tune beacon"],
  ["Solar Array","Track sunlight"]
 ],[1,5,0,6,2,11,8,4,10,9,3,7],0),
 buildDeck("Haunted Mansion","#fcb1da",[
  ["Library","Sort volumes"],
  ["Basement","Light candles"],
  ["Bedrooms","Seal nightmares"],
  ["Kitchen","Mix potion"],
  ["Secret Laboratory","Decode runes"],
  ["Attic","Open trunk"],
  ["Chapel","Tune chimes"],
  ["Portrait Hall","Restore portraits"],
  ["Gallery","Match frames"],
  ["Parlor","Wind clock"],
  ["Dining Room","Set table"],
  ["Crypt","Unlock tomb"]
 ],[0,5,4,6,2,8,10,3,11,1,9,7],1),
 buildDeck("Secret Laboratory","#66ffd2",[
  ["Chemical Lab","Blend reagents"],
  ["Specimen Room","Stabilize pods"],
  ["Medical","Read pulse"],
  ["Generator","Charge coils"],
  ["Computer Lab","Patch system"],
  ["Freezer","Cool samples"],
  ["Scanner","Calibrate scanner"],
  ["Air Filter","Flush vents"],
  ["Centrifuge","Spin tubes"],
  ["Greenhouse","Water sprouts"],
  ["Incubator","Warm cultures"],
  ["Microscope","Focus lens"]
 ],[6,2,7,3,8,4,11,10,1,9,5,0],2),
 buildDeck("Luxury Cruise Ship","#ffd36c",[
  ["Passenger Deck","Check tickets"],
  ["Kitchen","Plate dessert"],
  ["Swimming Pool","Clean filter"],
  ["Engine Room","Prime turbines"],
  ["Control Bridge","Plot course"],
  ["Radio Room","Transmit signal"],
  ["Radar","Scan horizon"],
  ["Lifeboats","Load supplies"],
  ["Galley","Stock pantry"],
  ["Laundry","Sort linens"],
  ["Propeller","Clear intake"],
  ["Water Pump","Drain bilge"]
 ],[0,5,4,6,1,8,11,3,10,9,2,7],3),
 buildDeck("Toy Factory","#ff9d79",[
  ["Production Floor","Assemble toys"],
  ["Packaging","Wrap gifts"],
  ["Conveyor Room","Sync belt"],
  ["Workshop","Tune robots"],
  ["Control Centre","Boot console"],
  ["Storage","Sort crates"],
  ["Paint Shop","Mix colors"],
  ["Mold Press","Shape blocks"],
  ["Assembly","Fit wheels"],
  ["Quality Lab","Test springs"],
  ["Stuffing","Fill plushies"],
  ["Dispatch","Scan parcels"]
 ],[0,8,1,9,2,7,11,5,4,3,10,6],4)
];
const colors=['#ff9ec4','#89c4ff','#a5efc5','#ffe078','#bfa2ff','#4c475a','#fff8f4','#ff9d76'];
const closet={species:['Bunny','Panda','Cat','Bear','Duck','Sheep'],color:colors,pattern:['Plain','Snow bib','Freckles','Blaze'],eyes:['Sparkle','Ocean','Starry','Happy'],face:['Smile','Cat smile','Wink joy','Playful'],hat:['None','Sprout','Cap','Crown','Halo'],glasses:['None','Round','Shades','Stardust'],accessory:['None','Scarf','Bow tie','Backpack','Headphones'],outfit:['Signature','Pink Hoodie','Sky Hoodie','Royal Cape','Star Hoodie']};
const basic=Object.fromEntries(Object.keys(closet).map(k=>[k,0]));
function need(k,i){return ['hat','glasses','accessory','outfit'].includes(k)&&i>=3?i-1:1}
const dist=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
function solid(m,x,z,pad=.57,progress=8){
 if(blocked(m,x,z,pad,progress))return true
 let [,,w,h,s,b]=maps[m];
 return Math.abs(x)>w-pad||Math.abs(z)>h-pad||b.some(([a,c,u,v])=>Math.abs(x-a)<u/2+pad&&Math.abs(z-c)<v/2+pad)||s.some(([,a,c])=>Math.hypot(x-a,z-c)<1.05+pad)
}
function clearLine(m,a,b,pad=.57,progress=8){
 let n=Math.max(1,Math.ceil(dist(a,b)*6));
 for(let i=1;i<=n;i++)if(solid(m,a.x+(b.x-a.x)*i/n,a.z+(b.z-a.z)*i/n,pad,progress))return false;
 return true
}
function clearMove(m,a,b,progress){
 if(clearLine(m,a,b,.555,progress))return true
 if(clearLine(m,a,{x:b.x,z:a.z},.555,progress)&&clearLine(m,{x:b.x,z:a.z},b,.555,progress))return true
 if(clearLine(m,a,{x:a.x,z:b.z},.555,progress)&&clearLine(m,{x:a.x,z:b.z},b,.555,progress))return true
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
const log=e=>{pushServerLog('error','firebase',e?.code||e?.message||'Firebase operation error',e,'firebase');console.error('Firebase operation:',e.code||e.message)}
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
  const p={uid,provider,accountType:guest?'Guest':'Google',displayName:guest?'Puff '+randomInt(1000,10000):clean(user.name).slice(0,16)||'Cloud friend',nameSet:false,createdAt:now(),lastLoginAt:now(),level:1,xp:0,totalMatches:0,wins:0,losses:0,imposterWins:0,goodTeamWins:0,tasksCompleted:0,achievements:[],equippedItems:{...basic,color:6,species:randomInt(6)},cosmetics:unlocks(1)}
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
 if(us.length===1)return finish(r,'Imposter','Last player standing')
 const workers=us.filter(v=>crew(r.a[v]))
 s.total=s.progress+workers.reduce((n,v)=>n+maps[s.map][4].length-r.a[v].done.length,0)
 if(workers.length&&s.progress===s.total)return finish(r,'Crew','All missions complete')
}
function finish(r,winner,reason){
 const s=r.s
 if(s.phase==='end')return
 const us=roster(r)
 Object.assign(s,{phase:'end',winner,reason,ended:now(),roles:Object.fromEntries(us.map(u=>[u,r.a[u].role])),awards:{},saved:false})
 const records={}
 for(const u of us){
  const a=r.a[u],won=!a.left&&(s.jesterEjected===u||(winner==='Crew'?a.role!=='Imposter':a.role===winner)),tasks=crew(a)?a.done.length:0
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
     const delta={xp,level,cosmetics:unlocks(level),totalMatches:(p.totalMatches||0)+1,wins:(p.wins||0)+Number(h.won),losses:(p.losses||0)+Number(!h.won),tasksCompleted:(p.tasksCompleted||0)+h.tasks,imposterWins:(p.imposterWins||0)+Number(h.won&&h.role==='Imposter'&&winner==='Imposter'),goodTeamWins:(p.goodTeamWins||0)+Number(h.won&&winner==='Crew'),achievements:[...new Set([...(p.achievements||[]),'First flight',...(h.won?['Winner']:[]),...(h.tasks>=5?['All systems go']:[])])]}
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
 const top=voteTarget(live,r.votes),eject=!!top
 s.event=eject?s.players[top].name+' was voted out':'No one was voted out'
 s.eventAt=now()
 if(eject){s.players[top].dead=true;if(r.a[top].role==='Jester')s.jesterEjected=top}
 s.phase='play';s.round++;s.alarm=now()+20000;s.chat=[];s.voted={};r.dirty?.clear()
 roster(r).forEach((u,i)=>{spawn(r,u,i);r.a[u].next=Math.max(r.a[u].next,now()+10000)})
 victory(r);publish(r)
}
function game(r,u,b){
 const s=r.s,a=r.a[u],p=s.players[u],t=now(),{op,target,i}=b
 const near=(q,d)=>q&&inSight(s.map,p,q,d)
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
 if(op==='portal'){
  const trip=portalTrip(s.map,p,b.to,t,roster(r).sort().indexOf(u),s.progress)
  check(trip,'Stand on a ready portal and choose another room')
  Object.assign(p,trip)
  Object.assign(a,{moving:t,credit:.65,challenge:null})
  r.dirty?.delete(u)
  publish(r)
  return trip
 }
 if(op==='move'){
  const {x,z,yaw}=b,d=dist(p,b),budget=Math.min(2.6,a.credit+(t-a.moving)*.0056)
  if(![x,z,yaw].every(Number.isFinite)||Math.abs(yaw)>7||d>budget+.01||!accessible(s.map,b,s.progress)||!clearMove(s.map,p,b,s.progress))return {correct:{x:p.x,z:p.z,yaw:p.yaw}}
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
  check(Number.isInteger(i)&&station&&accessible(s.map,p,s.progress)&&zoneAt(s.map,p)===i&&!a.done.includes(i)&&dist(p,{x:station[1],z:station[2]})<3.2&&(!p.dead||crew(a)),'Move closer to an unfinished mission')
  if(op==='begin'){
   const sequence=Array.from({length:5},()=>randomInt(4))
   a.challenge={i,t,sequence,round:s.round}
   return {sequence}
  }
  const c=a.challenge;a.challenge=null
  check(c&&c.i===i&&c.round===s.round&&t-c.t>1450&&t-c.t<90000&&JSON.stringify(b.answer)===JSON.stringify(c.sequence),'Retry the mission')
  a.done.push(i)
  if(crew(a)&&!p.dead){s.progress++;victory(r)}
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
  }else{
   check(t>=a.next&&target!==u&&roster(r).includes(target))
   const q=s.players[target],other=r.a[target]
   if(op==='revive'){
    check(a.role==='Reviver'&&!a.revived&&Object.hasOwn(s.bodies,target)&&near(s.bodies[target],3))
    Object.assign(q,s.bodies[target],{dead:false});delete s.bodies[target];a.revived=true;other.shield=t+6000;victory(r)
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
const icon=fs.readFileSync(__dirname+'/puff.png')
const manifest=fs.readFileSync(__dirname+'/manifest.webmanifest')
const small=fs.readFileSync(__dirname+'/small.png')
const versionBuf=fs.existsSync(__dirname+'/version.json')?fs.readFileSync(__dirname+'/version.json'):Buffer.from(JSON.stringify(versionInfo))
const firebaseMeta={projectId,databaseURL:hasFirebaseUrl?databaseURL:'',rtdbConfigured:hasFirebaseUrl,adminConfigured:activeFirebase,webConfigPresent:Boolean(firebaseConfig)}
let diskCfg=null
try{diskCfg=JSON.parse(fs.readFileSync(__dirname+'/server-config.json','utf8'))}catch{}
const diskWebCfg=diskCfg?.firebaseConfig&&diskCfg.firebaseConfig.apiKey&&diskCfg.firebaseConfig.appId?{
 apiKey:String(diskCfg.firebaseConfig.apiKey),
 authDomain:String(diskCfg.firebaseConfig.authDomain||projectId+'.firebaseapp.com'),
 databaseURL:String(diskCfg.firebaseConfig.databaseURL||diskCfg.firebaseDatabaseUrl||databaseURL||'').replace(/\/+$/,''),
 projectId:String(diskCfg.firebaseConfig.projectId||projectId),
 storageBucket:String(diskCfg.firebaseConfig.storageBucket||projectId+'.firebasestorage.app'),
 messagingSenderId:String(diskCfg.firebaseConfig.messagingSenderId||''),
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
}).on('error',e=>{pushServerLog('critical','server','Server listen failed: '+(e.code||e.message),e);console.error('Server listen failed:',e.code||e.message);process.exit(1)}).listen(Number(process.env.PORT||3000),process.env.HOST||'0.0.0.0',()=>{const msg='Puffy Panic authority v'+versionInfo.currentVersion+' ready on http://'+(process.env.HOST||'0.0.0.0')+':'+(process.env.PORT||3000)+' ('+(useFirebase?'firebase':'local')+')';pushServerLog('info','server',msg);console.log(msg)})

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
 for(const [role,winner,xp,won,tasks] of [['Citizen','Crew',65,true,1],['Jester','Crew',20,false,0],['Imposter','Imposter',60,true,0],['Doctor','Imposter',25,false,1]]){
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

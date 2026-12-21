const SW_VERSION='1.14.1'
const CACHE_NAME='pp-shell-'+SW_VERSION
const BYPASS_PATHS=['/version.json','/server-config.json','/runtime','/health','/diagnostics','/api','/local/','/__/auth/']
const STATIC_ASSETS=['/small.png','/puff.png','/manifest.webmanifest']
self.addEventListener('install',e=>{
 e.waitUntil(caches.open(CACHE_NAME).then(c=>c.addAll(STATIC_ASSETS).catch(()=>{})).then(()=>self.skipWaiting()))
})
self.addEventListener('activate',e=>e.waitUntil(
 caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('pp-shell-')&&k!==CACHE_NAME).map(k=>caches.delete(k)))).then(()=>self.clients.claim())
))
self.addEventListener('message',e=>{
 if(e.data?.type==='SKIP_WAITING')self.skipWaiting()
})
self.addEventListener('fetch',e=>{
 if(e.request.method!=='GET')return
 const url=new URL(e.request.url)
 if(url.origin!==self.location.origin)return
 if(BYPASS_PATHS.some(p=>url.pathname===p||url.pathname.startsWith(p))){
  e.respondWith(fetch(e.request,{cache:'no-store'}))
  return
 }
 if(STATIC_ASSETS.includes(url.pathname)){
  e.respondWith(caches.open(CACHE_NAME).then(c=>c.match(e.request).then(hit=>{
   const net=fetch(e.request,{cache:'reload'}).then(res=>{if(res&&res.ok)c.put(e.request,res.clone());return res}).catch(()=>hit)
   return hit||net
  })))
  return
 }
 if(e.request.mode==='navigate'){
  e.respondWith(fetch(e.request,{cache:'no-store'}).catch(()=>new Response('<meta name="viewport" content="width=device-width"><body style="font:20px Liberation Sans,Arial,Roboto,sans-serif;text-align:center;padding:10vh 10%;background:#e9ddff;color:#45347d"><img alt="" width="110" height="110" src="/small.png"><h1>Puffy Panic</h1><p>Reconnect to the Internet to join your room.</p><a href="/">Try again</a></body>',{headers:{'Content-Type':'text/html'}})))
 }
})

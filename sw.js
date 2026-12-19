self.addEventListener('install',e=>e.waitUntil(self.skipWaiting()))
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()))
self.addEventListener('fetch',e=>{
 if(e.request.mode==='navigate'&&new URL(e.request.url).origin===self.location.origin){
  e.respondWith(fetch(e.request).catch(()=>new Response('<meta name="viewport" content="width=device-width"><body style="font:20px system-ui;text-align:center;padding:10vh 10%;background:#e9ddff;color:#45347d"><h1>Puffy Panic</h1><p>Reconnect to the Internet to join your room.</p><a href="/">Try again</a></body>',{headers:{'Content-Type':'text/html'}})))
 }
})

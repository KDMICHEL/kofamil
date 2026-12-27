// KOFAMIL : service worker. Réseau d'abord, la page enregistrée ne sert qu'hors ligne.
// Changez le numéro de version à chaque mise en ligne pour forcer la mise à jour.
const C='kofamil-v66';
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.add('/')).catch(()=>{}))});
self.addEventListener('message',e=>{if(e.data==='SKIP_WAITING')self.skipWaiting()});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==C).map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{
 const r=e.request;
 if(r.method!=='GET'||new URL(r.url).origin!==location.origin)return;
 if(r.mode==='navigate'){
  e.respondWith(fetch(r).then(res=>{if(res.ok&&new URL(r.url).pathname==='/'){const cp=res.clone();caches.open(C).then(c=>c.put('/',cp)).catch(()=>{})}return res}).catch(()=>caches.match('/')));
 }
});

self.addEventListener('push',e=>{let d={};try{d=e.data.json()}catch(x){}
 const o={body:d.body||'',icon:'/icon-192.png',badge:'/icon-192.png'};
 if(d.appel)Object.assign(o,{tag:'appel-'+d.appel,renotify:true,requireInteraction:true,vibrate:[500,250,500,250,500,250,500],data:{appel:d.appel}});
 e.waitUntil(Promise.all([self.registration.showNotification(d.title||'KOFAMIL',o),self.navigator.setAppBadge?self.navigator.setAppBadge().catch(()=>{}):0]))});
self.addEventListener('notificationclick',e=>{e.notification.close();const a=e.notification.data&&e.notification.data.appel;
 e.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(l=>{if(l.length){if(a)l[0].postMessage({appel:a});return l[0].focus()}return clients.openWindow(a?'/?appel='+a:'/')}))});

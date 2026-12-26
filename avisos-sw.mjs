// Este service worker solo controla /plan/avisos/. No lee ni almacena el diario.
export const alertsWorker=String.raw`
self.addEventListener('install',e=>e.waitUntil(self.skipWaiting()));
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('push',e=>{
    const tips={
        water:'Pausa para tomar agua y estirarte un momento.',
        lunch:'Un momento para almorzar con calma.',
        night:'¿Cómo te sentiste hoy? Tómate un minuto para ti.',
        test:'¡Todo listo! Este es tu aviso de prueba.'
    };
    let items=[];
    try{items=e.data.json().items.filter(k=>Object.hasOwn(tips,k))}catch{}
    const body=items.map(k=>tips[k]).join(' ')||'Tienes un recordatorio de Mi Plan.';
    e.waitUntil(self.registration.showNotification('Mi Plan',{body,icon:'/plan/july.png',tag:'july-'+items.join('-')}));
});
self.addEventListener('notificationclick',e=>{
    e.notification.close();
    e.waitUntil((async()=>{
        const pages=await self.clients.matchAll({type:'window'});
        const diary=pages.find(p=>new URL(p.url).pathname==='/plan/');
        if(diary)return diary.focus();
        return self.clients.openWindow('/plan/avisos/#recordatorio');
    })());
});`;

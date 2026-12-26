// Los avisos están separados del Coach. Solo se envían temas predefinidos.
import {buildPushPayload} from '@block65/webcrypto-web-push';
import {uint8ArrayToBase64,base64ToUint8Array} from 'uint8array-extras';

const topics=['water','lunch','night'];
const day=86400000;
const subject='https://coach-july.dearme-july.workers.dev/plan/avisos/';
const json=(obj,status=200)=>Response.json(obj,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const err=(code,status=400)=>json({error:code},status);

// Tres horas del calendario de Colombia (UTC−5). Coincidencias en un solo aviso.
export function nextAlert(times,now){
    const midnight=Math.floor((now-18000000)/day)*day+18000000;
    let at=Infinity,items=[];
    for(const name of topics){
        if(!times[name])continue;
        const [h,m]=times[name].split(':').map(Number);
        let t=midnight+(60*h+m)*60000;
        if(t<=now)t+=day;
        if(t<at){at=t;items=[]}
        if(t===at)items.push(name);
    }
    return {at,items};
}
function schedule(t){
    if(!t||typeof t!=='object'||Array.isArray(t))return null;
    const times={};
    for(const name of topics){
        if(t[name]==null||t[name]==='')continue;
        if(typeof t[name]!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(t[name]))return null;
        times[name]=t[name];
    }
    return Object.keys(times).length?times:null;
}
function validSubscription(s){
    if(!s||typeof s.endpoint!=='string'||s.endpoint.length>2000)return null;
    // Nunca aceptar URLs arbitrarias, credenciales, parámetros ni redirecciones.
    if(!/^https:\/\/(?:web\.push\.apple\.com\/[A-Za-z0-9._~%:-]+|fcm\.googleapis\.com\/(?:fcm|wp)\/(?:send|push)\/[A-Za-z0-9_:%.-]+|updates\.push\.services\.mozilla\.com\/wpush\/v[12]\/[A-Za-z0-9_.-]+)$/.test(s.endpoint))return null;
    const {auth,p256dh}=s.keys||{};
    if(typeof auth!=='string'||typeof p256dh!=='string'||!/^[\w-]{22}$/.test(auth)||!/^[\w-]{87}$/.test(p256dh))return null;
    return {endpoint:s.endpoint,keys:{auth,p256dh},expirationTime:null};
}
async function createVapid(){
    const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
    const pub=new Uint8Array(await crypto.subtle.exportKey('raw',pair.publicKey));
    const priv=await crypto.subtle.exportKey('jwk',pair.privateKey);
    return {subject,publicKey:uint8ArrayToBase64(pub,{urlSafe:true}),privateKey:priv.d};
}
async function sendPush(subscription,keys,items){
    const trial=items[0]==='test';
    const payload=await buildPushPayload({
        data:{items},options:{ttl:trial?90:600,urgency:'normal',topic:trial?'prueba':items[0]}
    },subscription,keys);
    const r=await fetch(subscription.endpoint,{...payload,redirect:'manual',signal:AbortSignal.timeout(8000)});
    if(r.body)await r.body.cancel();
    return r.status;
}
export class DiarioAlerts {
    constructor(ctx){
        this.ctx=ctx;
        this.db=ctx.storage;
        ctx.blockConcurrencyWhile(async()=>{
            this.keys=await this.db.get('vapid');
            if(!this.keys){
                this.keys=await createVapid();
                await this.db.put('vapid',this.keys);
            }
        });
    }
    async write(rows){
        await this.db.transaction(async tx=>{
            await tx.put('devices',rows);
            if(rows.length)await tx.setAlarm(Math.min(...rows.map(r=>r.at)));
            else await tx.deleteAlarm();
        });
    }
    async fetch(request){
        if(request.method==='GET')return json({key:this.keys.publicKey});
        let input;
        try{input=await request.json()}catch{return err('formato')}
        const {op,id}=input||{};
        if(typeof id!=='string'||!/^[a-f0-9]{48}$/.test(id))return err('dispositivo');
        return this.ctx.blockConcurrencyWhile(async()=>{
            const rows=await this.db.get('devices')||[];
            const r=rows.find(d=>d.id===id),now=Date.now();
            if(op==='status')return json(r?{active:true,times:r.times,next:r.at}:{active:false});
            if(op==='stop'){
                if(r)await this.write(rows.filter(x=>x!==r));
                return json({active:false});
            }
            if(op==='save'){
                const times=schedule(input.times);
                const sub=validSubscription(input.subscription);
                if(!times||!sub)return err('datos');
                if(!r&&rows.length>=12)return err('capacidad',429);
                if(rows.some(d=>d.id!==id&&d.sub.endpoint===sub.endpoint))return err('duplicado',409);
                try{
                    await crypto.subtle.importKey('raw',base64ToUint8Array(sub.keys.p256dh),{name:'ECDH',namedCurve:'P-256'},false,[]);
                }catch{return err('datos')}
                const record={id,sub,times,...nextAlert(times,now),lastTest:r?.lastTest||0};
                await this.write([...rows.filter(x=>x!==r),record]);
                return json({active:true,times,next:record.at});
            }
            if(op!=='test'||!r)return err('inactivo',404);
            if(now-r.lastTest<30000)return err('espera',429);
            r.lastTest=now;
            await this.write(rows);
            let code;
            try{code=await sendPush(r.sub,this.keys,['test'])}catch{return err('envio',502)}
            if(code===404||code===410){
                await this.write(rows.filter(x=>x!==r));
                return err('caducado',410);
            }
            return code>=200&&code<300?json({accepted:true}):err('envio',502);
        });
    }
    async alarm(){
        await this.ctx.blockConcurrencyWhile(async()=>{
            const rows=await this.db.get('devices')||[],now=Date.now();
            const keep=await Promise.all(rows.map(async r=>{
                if(r.at>now)return r;
                const scheduled=r.scheduled||r.at;
                // Si pasó la hora, evitar avisos tardíos y nunca acumular varios días.
                if(now-scheduled<10*60000){
                    let status;
                    try{status=await sendPush(r.sub,this.keys,r.items)}catch{status=503}
                    if(status===404||status===410)return null;
                    if((status>=500||status===429)&&!r.scheduled){
                        const retry=now+60000, next=nextAlert(r.times,now);
                        if(retry<next.at)return {...r,scheduled,at:retry};
                    }
                }
                const {id,sub,times,lastTest}=r;
                return {id,sub,times,lastTest,...nextAlert(times,now)};
            }));
            await this.write(keep.filter(Boolean));
        });
    }
}

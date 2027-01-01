import type { DatabaseService } from '../../database/database.service';
import { expoToken } from './devices';
import { noticeChannels } from './notice-rules';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

type Models=DatabaseService['models'];
export type PushMessage={to:string;title:string;body:string;data?:{notificationId:string;periodId:string}};
export function linkedAlert(to:string,notificationId:string,periodId:string):PushMessage{
  return {to,title:'Notika',body:'Tienes un nuevo mensaje. Abre Notika para consultarlo.',
    data:{notificationId,periodId}};
}
export type PushTransport=(message:PushMessage)=>Promise<'simulated'|'DeviceNotRegistered'|'failed'|'accepted'|'uncertain'>;

type LabChannel={userId:string;deviceId:string;available:()=>boolean;send:PushTransport;verified?:boolean;gradePilot?:boolean};
const channels=new WeakMap<Models,LabChannel>();
export function configureLabPush(m:Models,channel:LabChannel){
  const db=m.users.db;
  if(db.name!=='notika_m16_local' || db.host!=='127.0.0.1' || db.port!==27616)
    throw new Error('Se requiere la base de prueba local');
  channels.set(m,channel);
}
export function labChannel(m:Models){return channels.get(m);}

export async function sendExpo(message:PushMessage,request=fetch):ReturnType<PushTransport>{
  try{
    const response=await request('https://exp.host/--/api/v2/push/send',{
      method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},
      signal:AbortSignal.timeout(10000),
      body:JSON.stringify([{...message,channelId:'notika',sound:'default',priority:'high',ttl:300}]),
    });
    if(!response.ok)return 'uncertain';
    const ticket=(await response.json()).data?.[0];
    if(ticket?.details?.error==='DeviceNotRegistered')return 'DeviceNotRegistered';
    if(ticket?.status==='error')return 'failed';
    return ticket?.status==='ok' && typeof ticket.id==='string' && ticket.id?'accepted':'uncertain';
  }catch{return 'uncertain';}
}

// Only the selected local development installation may enable this Android pilot.
export function configureVerifiedAndroid(m:Models){
  if(process.env.APP_ENV!=='development' || process.env.NODE_ENV==='production')return;
  try{
    const {userId,deviceId}=JSON.parse(readFileSync('.m16-local/verified-android.json','utf8'));
    if(![userId,deviceId].every(id=>typeof id==='string' && /^[a-f0-9]{24}$/.test(id)))return;
    channels.set(m,{userId,deviceId,verified:true,available:()=>m.users.db.name==='notika_dev',
      async send(message){
        if(createHash('sha256').update(message.to).digest('hex').slice(0,24)!==deviceId)return 'failed';
        return sendExpo(message);
      }});
  }catch{ /* No local opt-in. Leave the channel disabled. */ }
}

export async function availableAndroid(m:Models){
  const channel=channels.get(m);
  if(!channel?.available())return;
  if(!channel.verified)return channel;
  const {userId,deviceId}=channel;
  const active=await m.users.exists({_id:userId,active:true,'session.channel':'mobile',
    'session.pushDeviceId':deviceId,'session.refreshExpiresAt':{$gt:new Date()}});
  if(active && await m.devices.exists({_id:deviceId,userId,platform:'android',active:true,pushEnabled:true}))
    return channel;
}

// No external transport is used without explicit configuration.
const simulate:PushTransport=async()=>'simulated';

export async function deliverPush(m:Models,batchId:string,transport:PushTransport=simulate,onlyIds?:string[]){
  const filter={notificationBatchId:batchId,pushStatus:'pending',status:'delivered',
    ...(onlyIds?{_id:{$in:onlyIds}}:{})};
  const rows=await m.notifications.find(filter).select('userId classEnrollmentId deliveredAt');
  if(!rows.length)return;
  const now=new Date();
  const users=await m.users.find({_id:{$in:rows.map(r=>r.userId)},active:true,
    'session.channel':'mobile','session.refreshExpiresAt':{$gt:now},
    'session.pushDeviceId':{$exists:true}}).select('+session');
  const accounts=new Map(users.map(u=>[String(u._id),u.session]));
  const seats=await m.classEnrollments.find({_id:{$in:rows.map(r=>r.classEnrollmentId)},status:'active',
    startsAt:{$lte:now},$or:[{endsAt:null},{endsAt:{$gt:now}}]}).select('studentMembershipId');
  const members=new Map(seats.map(s=>[String(s._id),String(s.studentMembershipId)]));
  const memberships=await m.memberships.find({_id:{$in:seats.map(s=>s.studentMembershipId)},
    active:true,roles:'student'}).select('userId');
  const owners=new Map(memberships.map(member=>[String(member._id),String(member.userId)]));
  const devices=await m.devices.find({_id:{$in:users.map(u=>u.session.pushDeviceId)},
    active:true,pushEnabled:true}).select('+pushToken');
  const registered=new Map(devices.map(d=>[String(d._id),d]));
  const skipped=[];
  for(const row of rows){
    const session=accounts.get(String(row.userId));
    const device=registered.get(String(session?.pushDeviceId));
    if(!device?.registeredAt || device.registeredAt>row.deliveredAt || String(device.userId)!==String(row.userId) ||
      owners.get(String(session.membershipId))!==String(row.userId) ||
      members.get(String(row.classEnrollmentId))!==String(session.membershipId) ||
      !noticeChannels(true,{active:device.active,pushEnabled:device.pushEnabled,
        hasToken:expoToken.test(device.pushToken??'')}).push){
      skipped.push(row._id);
      continue;
    }
    const claim=await m.notifications.updateOne({...filter,_id:row._id},
      {$set:{pushStatus:'processing',pushAttemptedAt:new Date()}});
    if(!claim.modifiedCount)continue;
    let status:'failed'|'simulated'|'unregistered'|'skipped'|'accepted'|'uncertain'='failed';
    const binding={_id:device._id,userId:row.userId,active:true,pushEnabled:true,registeredAt:device.registeredAt};
    try{
      // Recheck the binding immediately before handing the generic alert to the transport.
      const active=await m.users.exists({_id:row.userId,active:true,'session.channel':'mobile',
        'session.pushDeviceId':device._id,'session.refreshExpiresAt':{$gt:new Date()}});
      const channel=labChannel(m);
      if(!active || !await m.devices.exists(binding) || (channel &&
        (!channel.available() || channel.userId!==String(row.userId) || channel.deviceId!==String(device._id) ||
        device.platform!=='android' || !await m.notifications.exists({...filter,_id:row._id,pushStatus:'processing',
          kind:channel.verified || channel.gradePilot ? {$in:['announcement','grades']} : 'announcement'}))))status='skipped';
      else{
        const batch=channel ? await m.notificationBatches.findOne({_id:batchId}).select('periodId') : null;
        if(channel && !batch?.periodId)throw Error('Missing period');
        const result=await (channel?.send ?? transport)(batch
          ? linkedAlert(device.pushToken,String(row._id),String(batch.periodId))
          : {to:device.pushToken,title:'Notika',body:'Tienes un nuevo mensaje. Abre Notika para consultarlo.'});
        if(result==='DeviceNotRegistered'){
          await m.devices.updateOne(binding,{$set:{active:false,pushEnabled:false},$unset:{pushToken:1}});
          status='unregistered';
        }else status=result;
      }
    }catch{
      // Never store provider exceptions: they can contain the device token.
      status=labChannel(m)?'uncertain':'failed';
    }
    await m.notifications.updateOne({_id:row._id,pushStatus:'processing'},{$set:{pushStatus:status}});
  }
  if(skipped.length)await m.notifications.updateMany({...filter,_id:{$in:skipped}},{$set:{pushStatus:'skipped'}});
}

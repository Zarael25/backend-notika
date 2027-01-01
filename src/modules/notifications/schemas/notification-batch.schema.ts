import { defineSchema } from '../../../database/define-schema';
import { text, date, choice, ref, list } from '../../../database/fields';
import { gradeNotice } from '../notice-rules';

export const notificationBatchSchema = defineSchema('notificationBatches', {
  // Keep adminId + requestId unique for both generations of batches.
  authorType:{...choice('owner'),required:false,immutable:true},
  adminId:{...ref('memberships'),immutable:true,ref:function(this:{authorType?:string}){
    return this.authorType==='owner'?'users':'memberships';
  }},
  requestId:{...text,immutable:true},
  confirmationHash:{type:String,match:/^[a-f0-9]{64}$/,immutable:true},
  classId:ref('classes',false),periodId:ref('periods',false),
  kind:{...choice('grades','announcement'),required:false},
  subject:{...text,required:false},title:{...text,required:false},
  channels:list(choice('inbox','push')),message:text,authorizedAt:date,
},(d,requireRule)=>{
  // Missing metadata identifies the original membership-based format only.
  if([d.authorType,d.periodId,d.kind,d.subject,d.title].every(v=>v===undefined))return;
  requireRule(d.authorType==='owner','authorType');
  for(const field of ['classId','periodId','kind','subject','title'])requireRule(d[field],field);
  requireRule(d.channels?.includes('inbox'),'channels');
  if(d.kind==='grades' && d.subject){
    const fixed=gradeNotice(d.subject);
    requireRule(d.title===fixed.title,'title');
    requireRule(d.message===fixed.message,'message');
  }
});

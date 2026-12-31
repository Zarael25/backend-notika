import {ConflictException} from '@nestjs/common';
import type {ClientSession} from 'mongoose';
import type {DatabaseService} from '../../database/database.service';
import {categoryControl} from '../grades/evaluation-rules';
import {syncPreview} from './preview';
import {approvedRows,checkApprovals} from './send';

type Models=DatabaseService['models'];
type Snapshot=Parameters<typeof syncPreview>;
type Book=Snapshot[2];

export async function publishVerified(m:Models,s:ClientSession,snapshot:Snapshot,keys:string[],owner:string){
  const [scope,roster,book,source,grids]=snapshot;
  const wanted=new Set(keys);
  const selected=book.students.flatMap(student=>student.cells.flatMap((g,i)=>
    g.draftStatus==='syncing' && g.approvalStamp && wanted.has(g.approvalStamp) && g.attemptId && g.gradeId?
      [{student,g,i}]:[]));
  const summary={published:0,retry:0,review:0,unresolved:wanted.size};
  if(!selected.length)return summary;
  const now=new Date();
  const attempts=await m.syncAttempts.find({_id:{$in:selected.map(x=>x.g.attemptId)},actorUserId:owner,
    status:{$in:['written','unknown','started']}}).session(s);
  const mappings=await m.sheetMappings.find({_id:{$in:attempts.map(a=>a.sheetMappingId)},classId:scope.classId,
    spreadsheetRef:scope.fileId}).session(s);
  const baseline=new Map<string,number|null>();
  const candidates=selected.flatMap(({student,g,i})=>{
    const a=attempts.find(t=>String(t._id)===g.attemptId);
    if(!a || !a.startedAt || !a.reauthenticatedAt || a.startedAt<a.reauthenticatedAt || a.startedAt>now ||
      (a.status==='started' && now.getTime()-a.startedAt.getTime()<180000) ||
      String(a.gradeId)!==g.gradeId || a.revision!==g.revision || String(a.reviewItemId)!==g.approvalId ||
      a.studentCode!==student.studentCode || a.sentScore!==g.draft || g.draftRevision!==g.revision)return [];
    // Rebuild the pre-write fingerprint, keeping the observed value separate.
    baseline.set(g.gradeId!,a.unchanged?a.sentScore:g.published??null);
    g.draftStatus='approved';
    return [{student,g,i,a}];
  });
  if(!candidates.length)return summary;
  const view=syncPreview(scope,roster,book,source,grids,baseline);
  const evidence=new Map<string,{at:Date;result?:string}>();
  const rows=candidates.flatMap(({g,a,student,i})=>{
    const cell=view.students[book.students.indexOf(student)].cells[i];
    if(!g.historyId || !g.approvalId || !student.seatId || !['graded','pendingDelivery'].includes(g.status) ||
      cell.syncKey!==g.approvalStamp || cell.address!==a.cell || !book.activities[i].linked)return [];
    evidence.set(g.gradeId!,{at:a.reauthenticatedAt});
    return approvedRows(scope,book,view,[g.approvalStamp!]);
  });
  const period=rows.length?await checkApprovals(m,s,scope,rows,owner,now,evidence):null;
  const lock=await m.classes.updateOne({_id:scope.classId,revision:scope.classRevision},{$inc:{revision:1}},{session:s});
  if(lock.matchedCount!==1)throw new ConflictException();
  const history=await m.gradeHistory.find({gradeId:{$in:candidates.map(c=>c.a.gradeId)}},'gradeId revision sequence').session(s);
  const entries=[],updates=[],outcomes=[];
  const changed=new Set<string>();
  for(const {student,g,i,a} of candidates){
    const row=rows.find(r=>r.gradeId===g.gradeId);
    const result=evidence.get(g.gradeId!)?.result;
    const map=mappings.find(x=>String(x._id)===String(a.sheetMappingId));
    const valid=row && result && result!=='pendingGrade' && (!g.draftResult || result===g.draftResult) &&
      map && map.version===a.mappingVersion && String(map.periodId)===String(period?._id) &&
      String(map.courseId)===row.courseId && map.sheetRef===String(row.tabId) && map.studentCodeColumn==='B' &&
      map.columns.some((c:{assessmentId:unknown;column:string;expectedHeader:string})=>
        String(c.assessmentId)===row.assessmentId && c.column===a.cell[0] && c.expectedHeader===row.expectedHeader);
    // For a lost acknowledgement, the read is the first confirmed observation.
    const writtenAt=a.writtenAt??now;
    const publish=valid && row.unchanged && writtenAt>=a.startedAt && writtenAt<=now;
    const retry=valid && !row.unchanged && !a.unchanged;
    const version=(g.publicationVersion??0)+1;
    const filter={_id:a.gradeId,revision:a.revision,latestSyncAttemptId:a._id,approvedReviewItemId:a.reviewItemId,
      assessmentId:book.activities[i].id,classEnrollmentId:student.seatId,approvalStamp:g.approvalStamp,
      'draft.gradeHistoryId':g.historyId,'draft.status':'syncing','draft.score':a.sentScore,'draft.revision':a.revision};
    const published={score:a.sentScore,result,revision:a.revision,version,syncAttemptId:a._id,publishedAt:now};
    const update=publish?{$set:{published},$unset:{draft:1,approvalStamp:1,approvedReviewItemId:1}}:
      retry?{$set:{'draft.status':'approved'}}:{$set:{'draft.status':'pending'},$unset:{approvalStamp:1,approvedReviewItemId:1}};
    updates.push({updateOne:{filter,update}});
    outcomes.push({updateOne:{filter:{_id:a._id,status:a.status},update:{$set:publish?
      {status:'verified',writtenAt,verifiedAt:now,readScore:row.score}:{status:retry?'failed':'mismatch'}}}});
    summary.unresolved--;
    if(!publish){if(retry)summary.retry++;else summary.review++;continue;}
    summary.published++;
    g.published=a.sentScore;
    g.publicationVersion=version;
    changed.add(student.seatId+':'+book.activities[i].category);
    const sequence=1+Math.max(0,...history.filter(h=>String(h.gradeId)===g.gradeId && h.revision===a.revision).map(h=>h.sequence));
    const base={gradeId:a.gradeId,revision:a.revision,score:a.sentScore,result,service:'sheets',createdAt:now,syncAttemptId:a._id};
    entries.push({...base,sequence,action:'verified',reason:'Destino y nota comprobados en Sheets'},
      {...base,sequence:sequence+1,action:'published',publicationVersion:version,reason:'Nota verificada y publicada'});
  }
  if((await m.syncAttempts.bulkWrite(outcomes,{session:s})).matchedCount!==outcomes.length ||
     (await m.grades.bulkWrite(updates,{session:s})).matchedCount!==updates.length)throw new ConflictException();
  if(entries.length){
    await m.gradeHistory.insertMany(entries,{session:s,ordered:true});
    await refreshAverages(m,s,book,period!._id,changed,now);
  }
  return summary;
}

async function refreshAverages(m:Models,s:ClientSession,book:Book,periodId:string,changed:Set<string>,publishedAt:Date){
  if(!Object.values(book.averageVisible).some(Boolean))return;
  const group=await m.classes.findOne({_id:book.classId}).session(s);
  const term=group?.gradingTerms.find((t:{periodId:unknown})=>String(t.periodId)===String(periodId));
  if(!term)throw new ConflictException();
  const prior=await m.averagePublications.find({classId:book.classId,periodId}).session(s);
  const next=[],replace=[];
  for(const student of book.students)for(const category of term.categories){
    if(!category.averageVisible || !changed.has(student.seatId+':'+category.code))continue;
    const grades=book.activities.flatMap((activity,i)=>{
      const g=student.cells[i];
      return activity.category===category.code && !g.localExcluded && g.status!=='unassigned' && g.published!=null &&
        g.gradeId && g.publicationVersion?[{assessmentId:activity.id,score:g.published,gradeId:g.gradeId,version:g.publicationVersion}]:[];
    });
    const control=categoryControl(grades.map(g=>({...g,status:'graded'})),category.maxPoints);
    if(control.average===null || control.review)throw new ConflictException();
    const previous=prior.filter(p=>String(p.classEnrollmentId)===student.seatId && String(p.categoryId)===String(category.categoryId));
    replace.push(...previous.filter(p=>!p.supersededAt).map(p=>p._id));
    next.push({classId:book.classId,periodId,categoryId:category.categoryId,classEnrollmentId:student.seatId,
      version:1+Math.max(0,...previous.map(p=>p.version)),score:control.average,maxPoints:category.maxPoints,
      gradeVersions:grades.map(({gradeId,version})=>({gradeId,version})),publishedAt});
  }
  if(replace.length)await m.averagePublications.updateMany({_id:{$in:replace}},{$set:{supersededAt:publishedAt}},{session:s});
  if(next.length)await m.averagePublications.insertMany(next,{session:s,ordered:true});
}

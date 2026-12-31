// One current cell per activity, within a single enrollment, period and category.
export type EvaluationCell={assessmentId:string} & (
  | {status:'graded';score:number}
  | {status:'notSubmitted';score:1}
  | {status:'copied';score:2;confirmed:true}
  | {status:'unassigned'|'pendingDelivery'|'pendingGrade'|'review'}
);

// The caller must obtain role and assignment from the authenticated server context.
export function confirmCopying(cell:EvaluationCell,role:string,confirmed:boolean):EvaluationCell {
  if(role!=='owner' || confirmed!==true || !['graded','pendingGrade'].includes(cell.status))
    throw new Error('Copying requires owner confirmation on an assigned submission');
  return {assessmentId:cell.assessmentId,status:'copied',score:2,confirmed:true};
}

// Use the decimal points as entered, so adding fractional scores cannot move a half down.
function roundedMean(scores:number[]) {
  if(!scores.length) return null;
  const parts=scores.map(score=>String(score).split('.'));
  const precision=parts.reduce((n,[,fraction])=>Math.max(n,fraction?.length??0),0);
  const total=parts.reduce((n,[whole,fraction=''])=>n+BigInt(whole+fraction.padEnd(precision,'0')),0n);
  const divisor=BigInt(scores.length)*10n**BigInt(precision);
  return Number((2n*total+divisor)/(2n*divisor));
}

export function categoryControl(cells:EvaluationCell[],max:number) {
  if(!Number.isSafeInteger(max) || max<1) throw new RangeError('Invalid category maximum');
  const seen=new Set<string>();
  const scores:number[]=[];
  const counts={unassigned:0,pendingDelivery:0,pendingGrade:0,review:0};
  for(const cell of cells){
    if(!cell.assessmentId || seen.has(cell.assessmentId)) throw new Error('Expected one cell per activity');
    seen.add(cell.assessmentId);
    switch(cell.status){
      case 'graded':
        if(cell.score===0) scores.push(1);
        else if(Number.isFinite(cell.score) && cell.score>=1 && cell.score<=max) scores.push(cell.score);
        else counts.review++;
        break;
      case 'notSubmitted':
        if(cell.score===1) scores.push(1);
        else counts.review++;
        break;
      case 'copied':
        if(cell.confirmed===true && cell.score===2 && max>=2) scores.push(2);
        else counts.review++;
        break;
      case 'pendingDelivery':
        counts.pendingDelivery++;
        scores.push(1);
        break;
      case 'pendingGrade': case 'unassigned':
        counts[cell.status]++;
        break;
      default: counts.review++;
    }
  }
  const incomplete=counts.pendingGrade+counts.pendingDelivery+counts.review>0;
  const average=roundedMean(scores);
  return {...counts,counted:scores.length,average,incomplete,provisional:incomplete && average!==null};
}

export function subtotalControl(practice:ReturnType<typeof categoryControl>,exam:ReturnType<typeof categoryControl>) {
  if(practice.average===null || exam.average===null) return null;
  return {points:practice.average+exam.average,provisional:practice.provisional || exam.provisional};
}

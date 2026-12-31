export const sheetsScope='https://www.googleapis.com/auth/spreadsheets';

export function spreadsheetId(value:unknown){
  if(typeof value!=='string' || value.length>2048)return;
  return /^(?:https:\/\/docs\.google\.com\/spreadsheets\/d\/)([a-zA-Z0-9_-]{20,128})(?:\/edit|\/)?(?:[?#].*)?$/.exec(value.trim())?.[1];
}

// Only inspect the header. Never return student rows or arbitrary cell text.
export async function inspectSheet(token:string,id:string,tab:string){
  const range=encodeURIComponent("'"+tab.replaceAll("'","''")+"'!A3:V5");
  const response=await fetch('https://sheets.googleapis.com/v4/spreadsheets/'+id+'/values/'+range,{
    headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(12000)
  });
  if(response.status===401)return {status:'expired'};
  if(response.status===404)return {status:'notFound'};
  if(response.status===400)return {status:'badTab'};
  if(response.status===403){
    const data=await response.json().catch(()=>null);
    return {status:data?.error?.details?.some((d:{reason?:string})=>d.reason==='SERVICE_DISABLED')?'disabled':'forbidden'};
  }
  if(!response.ok)throw new Error('Sheets unavailable');
  const data=await response.json();
  if(!data.range || !Array.isArray(data.values??[]))throw new Error('Invalid Sheets response');
  const header=data.values?.[0]??[];
  const matches=[[1,'SIGLA'],[2,'NOMBRE'],[6,'SABER'],[12,'HACER']] as const;
  return {status:'read',template:matches.every(([i,title])=>String(header[i]??'').trim().toUpperCase()===title)};
}

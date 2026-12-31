import {GoogleAccessError} from '../classroom/courses';

type Tab={sheetId:number;title:string;sheetType:string;hidden?:boolean};
export type Workbook={id:string;name:string;tabs:{tabId:number;title:string;headers:string[][]}[]};

export async function loadWorkbook(token:string,id:string):Promise<Workbook>{
  if(!/^[a-zA-Z0-9_-]{20,128}$/.test(id))throw new Error('Invalid file');
  async function read(path:string){
    const res=await fetch('https://sheets.googleapis.com/v4/spreadsheets/'+id+path,{
      headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(15000)
    });
    if(!res.ok)throw new GoogleAccessError(res.status);
    return res.json();
  }
  const file=await read('?fields=spreadsheetId,properties(title),sheets(properties(sheetId,title,sheetType,hidden))');
  if(file.spreadsheetId!==id || !file.properties?.title)throw new Error('Invalid workbook');
  const tabs:Tab[]=file.sheets.map((s:{properties:Tab})=>s.properties)
    .filter((t:Tab)=>t.sheetType==='GRID' && !t.hidden && /^\d+[A-Z0-9]+-/i.test(t.title));
  const result:Workbook={id,name:file.properties.title,tabs:[]};
  for(let start=0;start<tabs.length;start+=30){
    const chunk=tabs.slice(start,start+30);
    const params=new URLSearchParams();
    for(const t of chunk)params.append('ranges',"'"+t.title.replaceAll("'","''")+"'!A1:V4");
    const ranges=await read('/values:batchGet?'+params);
    if(ranges.spreadsheetId!==id || ranges.valueRanges?.length!==chunk.length)throw new Error('Incomplete workbook');
    chunk.forEach((t,i)=>result.tabs.push({tabId:t.sheetId,title:t.title,headers:ranges.valueRanges[i].values??[]}));
  }
  return result;
}

import {GoogleAccessError} from '../classroom/courses';

type Cell={formattedValue?:string;userEnteredValue?:{numberValue?:number;stringValue?:string;formulaValue?:string};
  effectiveFormat?:{numberFormat?:{type?:string}}};
type Merge={startRowIndex?:number;endRowIndex:number;startColumnIndex?:number;endColumnIndex:number};
type Sheet={properties:{sheetId:number;title:string};merges?:Merge[];data:{rowData?:{values?:Cell[]}[]}[]};
export type HeaderGrid={tabId:number;title:string;values:Cell[][];merges:Merge[]};
export type Change={tabId:number;column:string;row:4|5;value:string|number};

export async function readHeaders(token:string,id:string,tabs:{tabTitle:string}[]):Promise<HeaderGrid[]>{
  const q=new URLSearchParams({fields:'spreadsheetId,sheets(properties(sheetId,title),merges,data(rowData(values(formattedValue,userEnteredValue,effectiveFormat(numberFormat)))))'});
  for(const tab of tabs)q.append('ranges',"'"+tab.tabTitle.replaceAll("'","''")+"'!A1:T5");
  const result=await fetch('https://sheets.googleapis.com/v4/spreadsheets/'+id+'?'+q,{
    headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(20000),redirect:'error',cache:'no-store'});
  if(!result.ok)throw new GoogleAccessError(result.status);
  const body=await result.json();
  if(body.spreadsheetId!==id || body.sheets?.length!==tabs.length)throw new Error('Incomplete headers');
  return body.sheets.map((s:Sheet)=>({tabId:s.properties.sheetId,title:s.properties.title,
    values:(s.data[0].rowData??[]).map(r=>r.values??[]),merges:s.merges??[]}));
}

export async function writeHeaders(token:string,id:string,changes:Change[]){
  const seen=new Set<string>();
  const requests=changes.map(({tabId,column,row,value})=>{
    const key=tabId+':'+column+row;
    if(seen.has(key) || !/^[G-KM-S]$/.test(column) || !(row===4 && Number.isSafeInteger(value) ||
       row===5 && typeof value==='string' && value.trim()))throw new Error('Invalid target');
    seen.add(key);
    return {updateCells:{start:{sheetId:tabId,rowIndex:row-1,columnIndex:column.charCodeAt(0)-65},
      rows:[{values:[{userEnteredValue:typeof value==='number'?{numberValue:value}:{stringValue:value}}]}],fields:'userEnteredValue'}};
  });
  if(!requests.length)throw new Error('Empty batch');
  const res=await fetch('https://sheets.googleapis.com/v4/spreadsheets/'+id+':batchUpdate',{
    method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({requests}),
    signal:AbortSignal.timeout(20000),redirect:'error'});
  if(!res.ok)throw new GoogleAccessError(res.status);
}

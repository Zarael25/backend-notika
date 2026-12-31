// Run from the backend directory after authorizing Sheets in the panel.
// The only write creates a new workbook containing fictional data.
import {ClassroomService} from '../dist/modules/classroom/classroom.js';
import {inspectSheet,spreadsheetId} from '../dist/modules/sheets/connection.js';

async function main(){
  const id=spreadsheetId(process.argv[2]);
  if(!id)throw new Error('Invalid URL');
  const token=await new ClassroomService(null,null).accessToken();
  if(!token)throw new Error('Sign in');
  const result=await inspectSheet(token,id,'3A-D');
  console.log(result);
  if(!result.template || process.argv[3]!=='--create-test')return;
  const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
  const sample=['EST-000123','P1 Ejemplo',25];
  const base='https://sheets.googleapis.com/v4/spreadsheets';
  const options={headers,redirect:'error'};
  const response=await fetch(base,{...options,signal:AbortSignal.timeout(20000),method:'POST',
    body:JSON.stringify({properties:{title:'Notika M11.02 · Prueba ficticia'},
      sheets:[{properties:{title:'Control'},data:[{rowData:[{values:sample.map(v=>({
        userEnteredValue:typeof v==='number'?{numberValue:v}:{stringValue:v}
      }))}]}]}]})});
  if(!response.ok){console.log('Create',response.status);process.exitCode=1;return;}
  const {spreadsheetId:created}=await response.json();
  if(!/^[a-zA-Z0-9_-]{20,128}$/.test(created) || created===id)throw new Error();
  console.log('Test created',created);
  const read=await fetch(base+'/'+created+'/values/Control!A1:C1?valueRenderOption=UNFORMATTED_VALUE',
    {...options,signal:AbortSignal.timeout(15000)});
  if(!read.ok || JSON.stringify((await read.json()).values)!==JSON.stringify([sample]))throw new Error();
  console.log('Verified three test cells');
}
main().catch(()=>{console.error('Check failed. Verify connection and check Drive before retrying.');process.exitCode=1;});

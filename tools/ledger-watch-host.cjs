// Work-host adapter. All identifiers come from the private, approved task
// configuration. The independent checkpoint cannot point at an operational DB.
module.exports=async function runWatch({tools,save,input,checkpoint,routeId,folderId,codeDir,privateDir,transferHelper,watch,alerts}){
 const need=(x,m)=>{if(!x)throw Error(m)};
 const q=s=>"'"+s.replace(/'/g,"'\\''")+"'";
 const shell=async (cmd,max_output_tokens=2048)=>{
  const r=await tools.exec_command({cmd,max_output_tokens});
  need(r.exit_code===0,'private workspace unavailable');return r.output.trim();
 };
 const unpack=r=>{
  need(r&&!r.isError,'provider unavailable');
  const x=r.structuredContent?.structuredContent??r.structuredContent??JSON.parse(r.content[0].text);
  need(x&&!x.error&&x.success!==false,'provider unavailable');return x;
 };
 const readText=async(id,name)=>{
  const dir=await fresh(),p=dir+'/'+name;
  const x=unpack(await tools.mcp__codex_apps__library_prepare_materialize({items:[{library_file_id:id}],destination:{directory:dir}}));
  const data=x.result??x,r=data.transfers?.[0];
  need(data.transfers?.length===1&&!data.unavailable_items?.length&&r.library_file_id===id&&r.file_name===name&&
   Number.isSafeInteger(r.current_version_number)&&r.current_version_number>=0,'unverified private file');
  const local=r.workspace_path!=null;
  need(local?r.workspace_path===p:typeof r.download_url==='string','invalid transfer');
  need(await shell('python3 '+q(transferHelper)+' '+(local?'apply-xattrs':'materialize')+' '+q(p)+" <<'TRANSFER'\n"+JSON.stringify(r)+"\nTRANSFER")===p,'private file transfer failed');
  const script="import json,os,sys;p,i,v=json.load(sys.stdin);assert os.getxattr(p,'user.library-file-id').decode()==i and os.getxattr(p,'user.library-file-version').decode()==str(v);print(json.dumps(open(p,encoding='utf-8').read()))";
  return {text:JSON.parse(await shell('python3 -I -c '+q(script)+" <<'SOURCE'\n"+JSON.stringify([p,id,r.current_version_number])+"\nSOURCE",30000)),version:r.current_version_number};
 };
 need(typeof checkpoint==='string'&&typeof routeId==='string'&&typeof folderId==='string'&&folderId&&
  new Set([checkpoint,routeId,input.pins.org,input.pins.idx,input.ownerId]).size===5,'watch configuration');
 need(privateDir.startsWith('/')&&codeDir.startsWith('/')&&transferHelper.startsWith('/'),'private paths');
 const fresh=()=>shell('mktemp -d '+q(privateDir+'/watch-XXXXXXXX'));
 const local=async(dir,name,content)=>{
  const p=dir+'/'+name;
  await shell('python3 -I -c '+q("import sys,json,os;p,data=json.load(sys.stdin);fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600);f=os.fdopen(fd,'wb');f.write(data.encode());f.close()")+
   " <<'WATCH'\n"+JSON.stringify([p,content])+"\nWATCH");
  return p;
 };
 const receipt=(x,id)=>{const r=x.results?x.results.length===1&&x.results[0]:x;
  need(r&&r.library_file_id&&(!id||id===r.library_file_id)&&Number.isSafeInteger(r.current_version_number),'write uncertain');return r};
 const mark=async(p,r)=>shell('python3 -I -c '+q("import os,sys,json;p,r=json.load(sys.stdin);a={i['name']:str(i['value']) for i in r.get('xattrs',[])};a['user.library-file-id']=r['library_file_id'];assert not os.path.islink(p);[(os.setxattr(p,k,v.encode()),os.getxattr(p,k)==v.encode() or sys.exit(1)) for k,v in a.items()]")+
  " <<'MARK'\n"+JSON.stringify([p,{xattrs:r.xattrs,library_file_id:r.library_file_id}])+"\nMARK");
 const name='Kuranoe-Reservation-Watch.json';
 const load=async()=>{const x=await readText(checkpoint,name);return {state:JSON.parse(x.text),version:x.version}};
 const commit=async(state,version)=>{
  const data=JSON.stringify(state),p=await local(await fresh(),name,data);
  const r=receipt(unpack(await tools.mcp__codex_apps__library_replace_library_file({file:p,library_file_id:checkpoint,expected_current_version:version})),checkpoint);
  need(r.current_version_number===version+1,'checkpoint conflict');await mark(p,r);
  const check=await readText(checkpoint,name);
  need(check.version===version+1&&check.text.trimEnd()===data,'checkpoint readback');return check.version;
 };
 const signal=async event=>{
  const dir=await fresh(),owner=input.who;
  const at=new Date(event.detectedAt+9*3600000).toISOString().slice(0,16)+'+09:00';
  const reason=event.phase==='unavailable'?'unavailable':event.phase.includes('conflict')||event.phase.includes('drift')?'version':'unconfirmed';
  const step=event.phase.startsWith('directory')?'tree':event.phase==='all_saved'?'finish':'check';
  const made=await alerts.prepare({tools,codeDir,directory:dir,owner,reason,step,at});
  need(/^Kuranoe-Ledger-Alert-[a-f0-9]{24}\.json$/.test(made.local),'alert unavailable');
  const lookup=unpack(await tools.mcp__codex_apps__library_search({search_query:[{q:'"'+made.local+'"',search_title_only:true}],top_k:10}));
  need(!lookup.has_more&&!lookup.next_cursor,'incomplete alert lookup');
  const hits=lookup.results.filter(x=>x.name===made.local);need(hits.length<=1,'ambiguous alert');
  const p=dir+'/'+made.local;
  let id=hits[0]?.library_file_id;
  if(!id){
   const r=receipt(unpack(await tools.mcp__codex_apps__library_create_library_file({file:p,directory_id:folderId,library_artifact_type:'other'})));id=r.library_file_id;await mark(p,r);
  }
  const reread=await readText(id,made.local),download=await fresh();
  // Compare the exact persisted bytes before calling wake.
  const file=await local(download,made.local,reread.text);
  await shell('cmp -- '+q(file)+' '+q(p));
  if(hits.length)return 'existing';
  const route=await readText(routeId,'Kuranoe-Ledger-Notify.json');
  const config=await local(download,'Kuranoe-Ledger-Notify.json',route.text);
  await alerts({tools,codeDir,owner,file,route:config,created:true});return 'posted';
 };
 // The scheduler gets only a reader. Alerts and the checkpoint stay independent.
 const reader={observeReservation:request=>save.observeReservation(request)};
 return watch.tick({save:reader,input,load,commit,signal,observeOnly:true});
};

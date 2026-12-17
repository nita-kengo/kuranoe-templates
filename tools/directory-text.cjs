'use strict';

// R16 messages only identify the requested operation. The ledger verifies
// the user designation, receipt, publication and destination independently.
const reply='更新完了せり';
const instruction='代表の継続許可（R16）に基づき、組織図と索引への反映後、この依頼元の現行チャットへ「更新完了せり」と1回だけご返信ください。';
const handover='スレ、引継いたします。更新願います。';
const appointment='スレ、新規着任いたします。更新願います。';

function request(name,initial=false){
 return name+(initial?appointment:handover)+'\n'+instruction;
}

// Keep already dispatched one-line requests readable across the rollout.
function parse(body){
 if(typeof body!=='string'||body.length>500)return null;
 const lines=body.split(/\r?\n/u);
 if(lines.length>2||lines.length===2&&lines[1]!==instruction)return null;
 const first=lines[0],initial=first.endsWith(appointment);
 if(!initial&&!first.endsWith(handover))return null;
 const name=first.slice(0,-(initial?appointment:handover).length);
 if(name!==name.trim()||!/^[^。！？!?「」『』\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]{1,160}$/u.test(name))return null;
 return {name,initial,legacy:lines.length===1};
}

const isReply=body=>body===reply||body==='完了せり';
module.exports={request,parse,reply,instruction,isReply};

import assert from 'node:assert/strict';
import {hash} from './work-ledger.mjs';
import {validKey} from './sender-id.mjs';

const unavailable='指定便の受領履歴・自部署の送信控えを確認してください';

// Caller owns the transaction and verifies the current office and pinned database.
// Only selected originals enter the packet. One missing proof rejects the entire batch.
export function ownerEvidence(db,owner,keys){
 assert(Array.isArray(keys)&&keys.length>0&&keys.length<=100&&keys.every(validKey)&&new Set(keys).size===keys.length,unavailable);
 const rows=db.prepare(`select m.key,m.original,m.digest,
   exists(select 1 from history h where h.key=m.key and h.recipient=?) received,
   exists(select 1 from route r where r.key=m.key and r.direction='out' and m.sender=?) sent,
   (select json_group_array(parent) from
     (select distinct parent from edges where key=m.key order by parent)) parents
   from mail m where m.key in (${keys.map(()=>'?').join(',')})
    and (received or sent) and not exists(select 1 from inbox i where i.key=m.key and i.recipient=?)
   order by m.rowid`).all(owner,owner,...keys,owner);
 assert(rows.length===keys.length,unavailable);
 return rows.map(({key,original,digest,received,sent,parents})=>{
  assert(hash(original)===digest,unavailable);
  return {key,received:!!received,sentCopy:!!sent,parents:JSON.parse(parents),digest,original};
 });
}

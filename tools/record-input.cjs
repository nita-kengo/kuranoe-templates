'use strict';
// Shared, side-effect-free validation. Never echo record content or infer reasons.
const states=Object.freeze(['進行中','完了','保留','本人判断待ち','未着手','凍結','確認待ち']);
const waiting=Object.freeze(['保留','本人判断待ち','確認待ち']);
const required=['event','job','kind','text','state'];
const optional=['decision','next','assignee','hold','resume','artifact'];
const allowed=new Set([...required,...optional,'expected']);
const nonblank=v=>typeof v==='string'&&v.trim().length>0;
function check(records,{nonempty=false}={}){
 const errors=[];let count=0;
 const add=(index,field,code)=>{++count;if(errors.length<32)errors.push({index,field,code})};
 if(!Array.isArray(records)||nonempty&&!records.length)add(null,'records','required_array');
 else {
  const jobs=new Set(),events=new Set();
  records.forEach((r,i)=>{
   if(!r||typeof r!=='object'||Array.isArray(r)){add(i,'record','invalid_type');return}
   if(Object.keys(r).some(k=>!allowed.has(k)))add(i,'record','unknown_field');
   for(const field of required)if(!nonblank(r[field]))add(i,field,'required_text');
   if(nonblank(r.state)&&!states.includes(r.state))add(i,'state','invalid_state');
   for(const field of optional)if(r[field]!=null&&typeof r[field]!=='string')add(i,field,'invalid_type');
   if(waiting.includes(r.state)){
    for(const field of ['hold','resume'])if(!nonblank(r[field]))add(i,field,'required_for_state');
   }
   if(nonblank(r.job)){if(jobs.has(r.job))add(i,'job','duplicate');jobs.add(r.job)}
   if(nonblank(r.event)){if(events.has(r.event))add(i,'event','duplicate');events.add(r.event)}
  });
 }
 return count?{status:'invalid_input',executed:false,detail:'案件記録の入力不備（位置は0始まり。hold=保留理由、resume=再開条件）',errors,errorCount:count}:null;
}
// SQLite denies malformed writes; older snapshots with no guards remain valid.
// Only the two exact definitions are allowed, never arbitrary named triggers.
const textSql=v=>"'"+v.replaceAll("'","''")+"'";
const sqlStates=[...states,'状態未確認'].map(textSql).join(',');
const sqlWaiting=waiting.map(textSql).join(',');
// Same whitespace set as String.trim(), including full-width spaces.
const whitespace='char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)';
const predicate=`NEW.state IS NULL OR NEW.state NOT IN (${sqlStates})
 OR (NEW.state IN (${sqlWaiting}) AND
 (length(trim(coalesce(NEW.hold_reason,''),${whitespace}))=0
 OR length(trim(coalesce(NEW.resume_when,''),${whitespace}))=0))`;
const guards=[['kuranoe_job_fields_insert','INSERT'],['kuranoe_job_fields_update','UPDATE OF state,hold_reason,resume_when']].map(([name,op])=>
 [name,`CREATE TRIGGER ${name} BEFORE ${op} ON jobs WHEN ${predicate}
 BEGIN SELECT RAISE(ABORT,'案件記録の状態・保留理由・再開条件が不正'); END`]);
function checkGuards(db,diagnostic='案件記録制約の定義が不一致（unknown trigger）'){
 const seen=db.prepare("SELECT name,tbl_name,sql FROM sqlite_schema WHERE type='trigger'").all();
 if(!seen.length)return false;
 if(seen.length!==guards.length||guards.some(([name,sql])=>
   !seen.some(r=>r.name===name&&r.tbl_name==='jobs'&&r.sql===sql)))
  throw Error(diagnostic);
 return true;
}
function installGuards(db){
 if(!checkGuards(db))for(const [,sql] of guards)db.exec(sql);
}
module.exports={check,states,waiting,checkGuards,installGuards};

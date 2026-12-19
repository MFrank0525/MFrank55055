import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {originMatches,messageFor,notifyHold,receiptValid,recoverable,deliveryStatus} from "./shop-study-alert.mjs";

const fixture={code:"02",kind:"compass",at:12345678,reason:"doudian_verification_required"};
const origin={platform:"feishu",chat_id:"oc_"+"a".repeat(32),reply_to_message_id:"om_"+"b".repeat(32)};
const message={message_id:origin.reply_to_message_id,chat_id:origin.chat_id};
assert.equal(originMatches(origin,message),true);
for(const change of [{platform:"other"},{chat_id:"oc_mistake"},{reply_to_message_id:null}]){
  assert.equal(originMatches({...origin,...change},message),false);
}
assert.equal(originMatches(origin,{...message,deleted:true}),false);
assert.equal(receiptValid(origin,{message_id:"",chat_id:origin.chat_id}),false);
assert.equal(receiptValid(origin,{...message,chat_id:"oc_elsewhere"}),false);
assert.equal(receiptValid(origin,message),false);
assert.match(messageFor(fixture),/02 店.*电商罗盘/s);
assert.ok(!messageFor({...fixture,reason:"unexpected"}));
assert.equal(recoverable(fixture,{phase:"compass",code:"02"},12345679),true);
assert.equal(recoverable(fixture,{phase:"compass",code:"03"},12345679),false);
assert.equal(recoverable({...fixture,reason:"doudian_rate_limited",next:12345688},{phase:"compass",code:"02"},12345679),false);
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"shop-alert-"));
try{
  let n=0;
  const calls=[];
  const mock=async (text,id,current)=>{
    assert.equal(current(),true);
    calls.push(id);
    if(++n===1)throw Error("secret should not be persisted");
    return "test-receipt";
  };
  const hold=path.join(tmp,"hold");
  const {runStage,pendingNotice}=await import("./scene-worker.mjs");
  assert.equal(await pendingNotice(tmp,()=>{throw Error("no hold")}),"none");
  assert.equal(await notifyHold(tmp,mock,100),"none");
  fs.writeFileSync(hold,JSON.stringify(fixture));
  assert.equal(await pendingNotice(tmp,()=>notifyHold(tmp,mock,101)),"retry");
  const status=stage=>fs.readFileSync(path.join(tmp,"service-"+stage+".json"),"utf8");
  assert.equal(JSON.parse(status("alert")).status,"retry");
  const warn=console.warn;
  console.warn=()=>{};
  try{
    assert.equal(await runStage(tmp,"study",()=>{throw SyntaxError("private example")}),"error");
  }finally{console.warn=warn}
  assert.equal(status("study").includes("private example"),false);
  assert.equal(JSON.parse(status("study")).reason,"module-or-data");
  assert.equal(await runStage(tmp,"study",()=>"learning"),"learning");
  assert.equal(JSON.parse(status("study")).status,"learning");
  assert.ok(fs.existsSync(path.join(tmp,"last-study-error.json")));
  assert.equal(deliveryStatus(tmp).status,"retry");
  assert.equal(deliveryStatus(tmp).attempts,1);
  assert.equal(await notifyHold(tmp,mock,102),"backoff");
  assert.equal(await notifyHold(tmp,mock,300102),"sent");
  assert.equal(calls[0],calls[1]);
  assert.equal(await notifyHold(tmp,mock,500000),"sent");
  assert.equal(n,2);
  fs.writeFileSync(hold,JSON.stringify({...fixture,at:fixture.at+1}));
  const first=notifyHold(tmp,mock,500001);
  assert.equal(await notifyHold(tmp,mock,500001),"busy");
  assert.equal(await first,"sent");
  assert.equal(deliveryStatus(tmp).status,"sent");
  assert.notEqual(calls[2],calls[0]);
  fs.unlinkSync(hold);
  assert.equal(await notifyHold(tmp,mock,600000),"none");
  assert.equal(deliveryStatus(tmp),null);
  fs.writeFileSync(hold,JSON.stringify({...fixture,at:fixture.at+2}));
  const stale=async (_text,_id,current)=>{fs.unlinkSync(hold);assert.equal(current(),false);throw Error("resolved")};
  assert.equal(await notifyHold(tmp,stale,610000),"resolved");
  const {teacherNotice}=await import("./shop-study-alert.mjs");
  const web={phase:"held",reason:"platform-hold",heldAt:621000,caseId:"private"};
  const before=n;
  assert.equal(await teacherNotice(tmp,[web],mock,622000),"sent");
  assert.equal(await teacherNotice(tmp,[web],mock,623000),"sent");
  assert.equal(n,before+1);
  assert.ok(!messageFor({kind:"teacher",at:web.heldAt,reason:web.reason}).includes("private"));
  assert.equal(await teacherNotice(tmp,[{...web,reason:"unconfirmed"}],mock,624000),"none");
  assert.equal(await teacherNotice(tmp,[{...web,phase:"waiting"}],mock,625000),"none");
  assert.equal(n,before+1);
}finally{fs.rmSync(tmp,{recursive:true,force:true})}
console.log("Study Feishu origin, receipt, retry, recovery and deduplication passed");

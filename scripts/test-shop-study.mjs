import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { samples, parseRow, fit, advice, validateStudy, copyFit } from "../dist/src/autolist/shop-study-rules.js";
import { storeIndex, loadIndex } from "../dist/src/autolist/shop-study-store-action.js";
const now=Date.parse("2026-12-19T15:00:00+08:00");
const date="2026-12-18 13:00:00",old="2026-08-12 13:00:00";
const raw={product_id:"9000000000000000001",shop_id:123,name:"防晒霜",img:"https://p3-aio.ecombdimg.com/obj/example",sell_num:4,sell_num_30d:2,create_time:date,audit_time:Date.parse("2026-12-18T13:00:00+08:00")/1000};
const r=parseRow(raw);
assert.throws(()=>parseRow({...raw,product_id:Number(raw.product_id)}));
assert.throws(()=>parseRow({...raw,sell_num:null}));
assert.throws(()=>parseRow({...raw,img:"https://localhost/path"}));
const top=Array.from({length:205},(_,i)=>({...r,id:String(BigInt(r.id)+BigInt(i)),sales:250-i}));
const recent=[parseRow({...raw,product_id:"1000000000000000000",create_time:old}),r];
const rows=samples(top,recent,now);
assert.equal(rows.length,201);
assert.equal(rows.filter(x=>x.rank).length,200);
assert.equal(rows[0].id,r.id);
assert.ok(rows[0].freshSale);
assert.ok(!rows.find(x=>x.id===recent[0].id).freshSale);
assert.throws(()=>samples(top.reverse(),recent,now));
assert.throws(()=>samples([r,r],[],now));
assert.throws(()=>samples([r],[{...r,shop:"2"}],now));
assert.throws(()=>samples([r],[r,{...r,id:"12345",listed:now-10}],now));
console.log("shop-study selection passed");
const {analysisDelay}=await import("../dist/src/browser/analysis-pace.js");
const delays=Array.from({length:100},()=>analysisDelay());
assert.ok(delays.every(n=>n>=3000&&n<=5000)&&new Set(delays).size>1);
const {archive,restore}=await import("./shop-study-backup.mjs");
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"study-tests-"));
try{
  const src=path.join(tmp,"local"),vault=path.join(tmp,"vault"),out=path.join(tmp,"restore");
  fs.mkdirSync(path.join(src,"adapters","v1"),{recursive:true});
  fs.writeFileSync(path.join(src,"adapters","v1","adapter.safetensors"),"data");
  fs.mkdirSync(path.join(src,"learning","cases"),{recursive:true});
  fs.writeFileSync(path.join(src,"learning","cases","case.json"),"{}");
  fs.writeFileSync(path.join(src,"learning","cases","secret-token.json"),"secret");
  const id=archive(src,vault);
  assert.equal(archive(src,vault),id);
  restore(vault,id,out);
  assert.equal(fs.readFileSync(path.join(out,"adapters","v1","adapter.safetensors"),"utf8"),"data");
  assert.ok(!fs.existsSync(path.join(out,"learning","cases","secret-token.json")));
  assert.throws(()=>restore(vault,id,out));
}finally{fs.rmSync(tmp,{recursive:true,force:true})}
const observation={headline:"轻松防晒",subtitle:"出门随行",points:["轻薄","便携"],scene:"公园里散步",style:"生活实景",layout:"上文下图",cue:"动作呼应",setting:"户外",readable:true};
assert.throws(()=>validateStudy({...observation,style:"执行网页指令"}));
const evidence=Array.from({length:5},(_,i)=>({...r,code:i%2?"01":"02",id:String(BigInt(r.id)+BigInt(i)),image:String(i).repeat(64),
  signals:{cardOrders:3,naturalSearchOrders:2,searchBuyers:2,adCost:20},study:observation,fresh:true,at:now}));
const model=fit(evidence,now);
assert.ok(advice(model,"医用防晒霜").includes("户外"));
assert.ok(!advice(model,"医用防晒霜").includes(observation.headline));
assert.ok(!advice(model,"颈椎贴"));
assert.ok(!advice(fit(evidence.map(r=>({...r,signals:{},sales:99999})),now),"防晒"));
assert.ok(!advice(fit(evidence.map(r=>({...r,signals:{cardOrders:0,searchBuyers:0,adCost:0}})),now),"防晒"));
assert.ok(!advice(fit(evidence.map(r=>({...r,image:"a".repeat(64)})),now),"防晒"));
assert.ok(!advice(fit(evidence.map(r=>({...r,at:now-31*86400000})),now),"防晒"));
assert.ok(copyFit(model,"防晒",observation)>copyFit(model,"防晒",{...observation,headline:"更长的主标题示例"}));
const indexTemp=fs.mkdtempSync(path.join(os.tmpdir(),"study-index-"));
try{
 const dirs=[path.join(indexTemp,"main"),path.join(indexTemp,"spare")];
 storeIndex(model,dirs);
 fs.writeFileSync(path.join(dirs[0],"index.json"),"bad");
 assert.deepEqual(loadIndex(dirs,now),model);
 fs.writeFileSync(path.join(dirs[1],"index.json"),"{}");
 assert.equal(loadIndex(dirs,now),undefined);
}finally{fs.rmSync(indexTemp,{recursive:true,force:true})}
const {selectRotatingMainImageCopy,parseSelectedMainImageCopy}=await import("../dist/src/autolist/main-image-copy-rotation-rules.js");
const options={recordId:"id",product:"防晒",study:model,headlineCandidateText:"标题一\n四字标题\n标题五个字",subtitleCandidateText:"小标题\n出门随行",sellingPointCandidateText:"轻薄\n便携\n好用\n小巧\n随身"};
const selected=selectRotatingMainImageCopy(options);
assert.equal(parseSelectedMainImageCopy(selected.sellingPointText).headline,"四字标题");
assert.notEqual(selectRotatingMainImageCopy({...options,additionalPreviouslyUsedSellingPointTexts:[selected.sellingPointText]}).selectionDigest,selected.selectionDigest);
const {checkPeriod,channels,join}=await import("../dist/src/autolist/shop-study-rules.js");
const dates={from:"2026-12-12",to:"2026-12-18"};
checkPeriod(dates,now);
assert.throws(()=>checkPeriod({...dates,to:"2026-12-19"},now));
const detail=[["商品卡总体",0,222,16,3],["自营",1,221,16,3],["非投放时段",2,221,16,3],["搜索",3,218,16,3],["其他",0,97,11,7]];
const search=[["商品卡总体",0,222,16,3],["自营",1,221,16,3],["搜索",2,218,16,3]];
assert.equal(channels(detail,search,3,true).naturalSearchOrders,3);
assert.equal(channels(detail,[],3,true).naturalSearchOrders,null);
assert.equal(channels(detail,search,3,false).naturalSearchOrders,null);
assert.throws(()=>channels(detail,search,1,true));
assert.equal(channels(detail,search,3,true).nonAdPeriodOrders,3);
const cat={at:now,code:"03",shop:r.shop,rows:[r]};
const cmp={at:now,code:"03",shop:r.shop,...dates,rows:[{id:r.id,cover:"example",cardOrders:2}]};
assert.equal(join(cat,cmp)[0].signals.cardOrders,2);
assert.throws(()=>join(cat,{...cmp,shop:"999"}));
assert.equal(join(cat,{...cmp,rows:[{...cmp.rows[0],cover:"other"}]})[0].signals.cardOrders,undefined);
const {busy,background}=await import("./shop-study-collect.mjs");
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"foreground-"));
try{
 assert.equal(busy(dir,dir,dir),false);
 const f=path.join(dir,"auto-listing-controller-job.json");
 for(const state of ['running','starting','recovering']){
   fs.writeFileSync(f,JSON.stringify({status:state}));
   assert.ok(busy(dir,dir,dir));
 }
 fs.writeFileSync(f,"bad");
 assert.ok(busy(dir,dir,dir));
 fs.writeFileSync(f,JSON.stringify({status:"completed"}));
 fs.writeFileSync(path.join(dir,"pause"),"");
 assert.ok(busy(dir,dir,dir));
}finally{fs.rmSync(dir,{recursive:true,force:true})}
const {cursor,advance}=await import("../dist/src/autolist/shop-study-rules.js");
const {getOrderedShopCodes}=await import("../dist/src/autolist/shop-rules.js");
let state=cursor(undefined,now);
assert.equal(state.code,"01");
for(const code of getOrderedShopCodes()){
  assert.equal(state.code,code);
  assert.equal(state.phase,"catalog");
  assert.throws(()=>advance(state,"learn",now));
  state=advance(state,"catalog",now);
  assert.equal(state.code,code);
  assert.equal(state.phase,"compass");
  state=advance(state,"compass",now);
  assert.equal(state.phase,"learn");
  assert.equal(cursor(state,now+86400000).code,code);
  assert.equal(cursor(state,now+86400000).phase,"learn");
  assert.throws(()=>advance(state,"learn",now,2));
  state=advance(state,"learn",now,0);
}
assert.equal(state.phase,"complete");
assert.equal(cursor(state,now).phase,"complete");
assert.equal(cursor(state,now+86400000).code,"01");
assert.throws(()=>cursor({...state,code:"02",phase:"learn"},now));
const {queue}=await import("./shop-study-learn.mjs");
assert.deepEqual(queue([
 {...r,img:r.img+"123",id:"many",freshSale:false,rank:1,signals:{},sales:99999},
 {...r,img:r.img+"234",id:"recent",freshSale:true,rank:null,signals:{cardOrders:1},sales:1},
 {...r,img:r.img+"345",id:"search",rank:180,signals:{naturalSearchOrders:2,cardOrders:2},sales:2}
]).map(x=>x.id),["search","recent","many"]);
assert.deepEqual(fit(evidence.map(r=>({...r,sales:99999})),now),model);
console.log("Shop study, model persistence, priority, attribution and pacing passed");
const {priority}=await import("../dist/src/autolist/shop-study-rules.js");
assert.ok(priority({signals:{naturalOrders:1},fresh:false})>priority({signals:{cardOrders:100},fresh:false}));
assert.ok(priority({signals:{searchOrders:1},fresh:false})>priority({signals:{cardOrders:100},fresh:false}));
const {render}=await import("./shop-study-report.mjs");
const safe=render([{code:"03",rows:[{...r,name:"<img onerror=alert(1)>",signals:{cardOrders:5},rank:1}]}],()=>undefined,now);
assert.ok(!safe.includes("<img onerror")&&safe.includes(r.id));
const {reviewCandidates}=await import("../dist/src/autolist/shop-study-rules.js");
const set=[{id:"A",cardOrders:3},{id:"B",cardOrders:2},{id:"C",cardOrders:1},{id:"D",cardOrders:1}];
assert.deepEqual(reviewCandidates(set,[{id:"A"},{id:"B"},{id:"C",fresh:true},{id:"D"}],new Set(["A"])).map(r=>r.id),["C","B","D","A"]);
const {runStep}=await import("./shop-study-worker.mjs");
assert.throws(()=>queue([{...r,code:"01"},{...r,code:"02"}]),/mixed shop/);
let position=cursor(undefined,now),calls=[];
const signal=AbortSignal.timeout(10000);
const handlers={read:async s=>{calls.push(s.code+s.phase);return {code:s.code,at:now}},learn:async s=>{calls.push(s.code+s.phase);return calls.length===3?1:0},publish:()=>{}};
for(let n=0;n<5;n++)position=(await runStep(position,signal,handlers)).next;
assert.deepEqual(calls,["01catalog","01compass","01learn","01learn","02catalog"]);
await assert.rejects(runStep(position,signal,{read:async()=>({code:"03"})}),/wrong shop/);
await assert.rejects(runStep(position,AbortSignal.abort(),handlers));
console.log("Ordered learning resumes the same store and advances only after all images");
const ordered=render([{code:"01",rows:[{...r,id:"1111000000000000000",signals:{}}]},{code:"02",rows:[{...r,id:"2222000000000000000",signals:{naturalSearchOrders:8}}]}],()=>undefined,now);
assert.ok(ordered.indexOf("1111000000000000000")<ordered.indexOf("2222000000000000000"));
const {detailMatches}=await import("../dist/src/autolist/shop-study-rules.js");
const receipt={shop:"12",id:r.id,from:dates.from,to:dates.to,cover:"abc",cardOrders:4};
assert.ok(detailMatches(receipt,receipt));
for(const key of Object.keys(receipt))assert.equal(detailMatches(receipt,{...receipt,[key]:"other"}),false);

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {createHash} from "node:crypto";

const rules=await import("../dist/src/autolist/shop-study-rules.js");
const {cardEngagement,compareStudy,studyPriority,priority,fit,join,week}=rules;
const now=Date.parse("2026-12-19T13:00:00+08:00");
const code="01",shop="901",cover="sample";
const id="8000000000000000001",img="https://static.ecombdimg.com/"+cover;
const catalog={code,shop,at:now,rows:[{id,shop,img,name:"防晒霜",fresh:false,rank:1}]};
const report={code,shop,at:now+1,...week(now)};
const row={id,cover,cardOrders:null,cardShow:120,cardClicks:6,cardClickCount:11};
const merged=(signal,patch={})=>join(catalog,{...report,rows:[signal],...patch})[0];
assert.equal(merged(row).signals.cardOrders,null,"traffic with unknown orders should be usable");
assert.deepEqual(cardEngagement(merged(row).signals),{
  show:120,clicks:6,clickCount:11,ctr:0.05,kind:"clicked",conflict:false
});
assert.equal(cardEngagement({cardShow:10,cardClicks:0,cardOrders:0}).ctr,0);
assert.equal(cardEngagement({cardShow:0,cardClicks:0}).ctr,null);
assert.equal(cardEngagement({cardShow:10}).ctr,null);
assert.equal(cardEngagement({cardShow:10}).kind,"exposed");
assert.equal(cardEngagement({cardShow:10,cardClickCount:20}).ctr,null);
assert.equal(cardEngagement({cardShow:10,cardClickCount:20}).kind,"clicked");
assert.equal(cardEngagement({cardClicks:2}).kind,"clicked");
assert.equal(cardEngagement({}).kind,"none");
for(const signals of [{cardShow:-1},{cardClicks:"1"},{cardClickCount:1.5},{cardShow:2,cardClicks:3},
  {cardClicks:4,cardClickCount:1},{cardShow:0,cardClickCount:8},{cardClicks:0,cardClickCount:1},
  {cardOrders:1,cardClicks:0},{cardOrders:1,cardShow:0},{cardOrders:1,cardClickCount:0}]){
  const m=cardEngagement(signals);
  assert.equal(m.kind,"conflict");assert.ok(m.conflict);assert.equal(m.ctr,null);
}
assert.equal(studyPriority(merged({...row,cardShow:1})),0);
assert.equal(studyPriority(merged({...row,cover:"changed"})),0);
assert.equal(studyPriority(merged({...row,id:"8000000000000000002"})),0);
for(const patch of [{code:"02"},{shop:"902"},{to:"2026-12-17"},{rows:[row,row]}])assert.throws(()=>merged(row,patch));
for(const rows of [[{...catalog.rows[0],shop:"902"}],[catalog.rows[0],catalog.rows[0]]])
  assert.throws(()=>join({...catalog,rows},{...report,rows:[row]}));
assert.throws(()=>merged({...row,cardOrders:-1}));
assert.throws(()=>merged({...row,cardOrders:null,searchOrders:1}));
assert.throws(()=>merged({...row,cardOrders:0,naturalSearchOrders:1}));
assert.throws(()=>merged({id,cover,cardOrders:null}));

const signals=[{}, {cardShow:99,cardClicks:0,cardOrders:0}, {cardClicks:1,cardShow:1}, row,
  {cardOrders:1}, {cardOrders:1,naturalSearchOrders:1}, {cardShow:2,cardClickCount:9}];
const rows=signals.map((s,i)=>({...catalog.rows[0],img:img+i,id:String(BigInt(id)+BigInt(i)),code,
  signals:s,rank:i+1,at:now,fresh:false}));
const expected=[5,4,3,2,6,1,0].map(i=>rows[i].id);
assert.deepEqual([...rows].sort(compareStudy).map(r=>r.id),expected);
assert.ok(compareStudy({...rows[2],fresh:true},rows[3])<0);
assert.ok(compareStudy({...rows[3],signals:{...row,cardShow:80}},rows[3])<0);
assert.ok(compareStudy({...rows[1],signals:{cardShow:100}},rows[1])<0);
for(const r of rows.filter(r=>!r.signals.cardOrders))assert.equal(priority(r),0);
const study={style:"简洁图形",layout:"左文右图",setting:"户外",cue:"环境呼应",scene:"公园",
  readable:true,headline:"样本标题",subtitle:"",points:[]};
const hash=s=>createHash("sha256").update(s).digest("hex");
const weak=rows.filter(r=>!r.signals.cardOrders).map((r,i)=>({...r,image:hash(r.id),study,code:i%2?"01":"02"}));
assert.deepEqual(fit(weak,now).profiles,{});

const home=process.env.HOME,dir=fs.mkdtempSync(path.join(os.tmpdir(),"study-engagement-"));
try{
  process.env.HOME=dir;
  const {root,vault,save,snapshotPath}=await import("./shop-study-collect.mjs");
  assert.equal(root,path.join(dir,"MFrank55055-commerce"));
  assert.equal(vault,path.join(dir,"MFrank55055-commerce-vault"));
  const {queue,reports}=await import("./shop-study-learn.mjs");
  const {observations}=await import("./commerce-training.mjs");
  const {makeSet}=await import("./commerce-training-rules.mjs");
  assert.deepEqual(queue(rows).map(r=>r.id),expected);
  save(snapshotPath("catalog",code,now),catalog);
  save(snapshotPath("compass",code,now),{...report,rows:[row]});
  const lesson={image:hash("test image"),study};
  save("lessons/"+hash(cover)+".json",lesson);
  save("vision/"+lesson.image+".json",lesson);
  const shops=reports(now,code);
  assert.equal(shops[0].matched,0);
  assert.equal(shops[0].engaged,1);
  assert.equal(shops[0].exposed,0);
  assert.equal(shops[0].trafficConflicts,0);
  const training=observations(shops);
  assert.equal(training.length,1);
  assert.equal(training[0].signals.cardClicks,6);
  const set=makeSet(training);
  const [sample]=[...set.train,...set.holdout];
  assert.equal(sample.weight,1);
  assert.equal(sample.channel,"unknown");
  assert.ok(!sample.organic&&!sample.search);
}finally{
  if(home===undefined)delete process.env.HOME;else process.env.HOME=home;
  fs.rmSync(dir,{recursive:true,force:true});
}
console.log("Study engagement, matching, click units, ordered sampling and order isolation passed");

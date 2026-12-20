import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {render} from "./shop-study-report.mjs";
import {week} from "../dist/src/autolist/shop-study-rules.js";

const at=Math.floor(Date.now()/60000)*60000-60000;
const shop="123",code="01",period=week(at);
const signals=[
  {cardOrders:0,cardShow:200,cardClicks:8,cardClickCount:12},
  {cardOrders:0,cardShow:100,cardClicks:0},
  {cardOrders:0,cardShow:50,cardClicks:null},
  {cardOrders:0,cardShow:0,cardClicks:0},
  {cardOrders:1,cardShow:100,cardClicks:4},
  {cardOrders:0,cardShow:1,cardClicks:2},
  {cardOrders:0,cardShow:90,cardClicks:2,cardClickCount:1},
  {cardOrders:1,cardShow:10,cardClicks:0},
  {cardOrders:0,cardShow:20,cardClicks:null,cardClickCount:3},
  {cardOrders:null,cardClicks:1},
  {}
];
const rows=signals.map((s,i)=>({name:"测试 <商品>",shop,id:String(900000000000001+i),img:"https://static.ecombdimg.com/img-"+i,
  code,created:at,listed:at,signals:s}));
const lesson={image:"a".repeat(64),study:{points:[]}};
const data={code,at,compass:10,rows};
const html=render([data],()=>lesson,at);
assert.match(html,/有点击且零单（2）/);
assert.match(html,/有曝光且零点击（1）/);
assert.match(html,/只看成交链接（2）/);
assert.match(html,/有点击（4）/);
assert.match(html,/商品卡曝光人数/);
assert.match(html,/商品卡点击次数/);
assert.doesNotMatch(html,/测试 <商品>|https:\/\/|NaN|Infinity|<script/);
const card=i=>html.split("<article ").slice(1).find(s=>s.split("</article>")[0].includes(rows[i].id)).split("</article>")[0];
assert.match(card(0),/曝光人数 200.*点击人数 8.*人数点击率 4.00%.*点击次数 12/);
assert.match(card(1),/人数点击率 0.00%.*点击次数 —/);
assert.match(card(2),/点击人数 —.*人数点击率 —/);
assert.match(card(3),/曝光人数 0.*点击人数 0.*人数点击率 —/);
for(const i of [5,6,7])assert.match(card(i),/人数点击率 —.*指标冲突/);
assert.match(card(8),/点击人数 —.*人数点击率 —.*点击次数 3/);
assert.match(card(9),/曝光人数 —.*点击人数 1.*人数点击率 —/);
assert.match(card(9),/商品卡成交 —/);
assert.match(card(10),/曝光人数 —.*点击人数 —.*人数点击率 —/);
const {engagementLines}=await import("./shop-study-engagement-report.mjs");
const state={started:at,completed:[],at,code,phase:"learn"};
const catalog={at,shop,code,rows:rows.map(({signals,...r})=>r)};
const report={at:at+1,shop,code,...period,rows:rows.slice(0,-1).map((r,i)=>({id:r.id,cover:"img-"+i,...r.signals}))};
const lines=(source=report,s=state)=>engagementLines(s,kind=>kind==="catalog"?catalog:source,at+2).join("\n");
assert.match(lines(),/\| 01 \| .* \| 4 \| 400 \| 12 \| 3.00% \| 15（2 条） \| 2 \| 1 \| 4 \| 3 \|/);
assert.doesNotMatch(lines(),/测试|9000000|https:/);
const mismatch=structuredClone(report);
mismatch.rows[0].cover="different";
assert.doesNotMatch(lines(mismatch),/400 \| 12/);
for(const source of [null,{...report,shop:"456"},{...report,code:"02"},{...report,to:"1970-01-01"},{...report,at:at+100},{...report,unavailable:true}]){
  assert.doesNotMatch(lines(source),/\| 01 \|/);
}
assert.match(lines({...report,rows:[],emptyConfirmed:true}),/— \| — \| — \| —/);
assert.match(lines(undefined,{started:at,completed:[],code,phase:"catalog"}),/等待/);
const dropped={...report,rows:[],total:6,pages:[{page:1,count:6}]};
assert.match(lines(dropped),/01 店只核实了部分链接/);
assert.match(lines(dropped),/0 \| — \| — \| — \| — \| — \| — \|/);
const home=process.env.HOME,tmp=fs.mkdtempSync(path.join(os.tmpdir(),"engagement-report-"));
try{
  process.env.HOME=tmp;
  const {root,vault,snapshotPath,save}=await import("./shop-study-collect.mjs");
  const {library}=await import("../dist/src/autolist/scene-learning.js");
  assert.equal(root,path.join(tmp,"MFrank55055-commerce"));
  assert.ok(vault.startsWith(tmp+path.sep)&&library.startsWith(tmp+path.sep));
  save("sequence.json",state);
  save(snapshotPath("catalog",code,at),catalog);
  save(snapshotPath("compass",code,at),report);
  const {writeReport}=await import("./commerce-report.mjs");
  const file=writeReport();
  assert.equal(file,path.join(root,"专项学习核验.md"));
  const reportText=fs.readFileSync(file,"utf8");
  assert.ok(reportText.includes(lines()));
  assert.match(reportText,/本轮已核实成交有 2 条链接、2 单/);
  assert.doesNotMatch(reportText,/测试 <商品>|9000000/);
}finally{
  if(home===undefined)delete process.env.HOME;else process.env.HOME=home;
  fs.rmSync(tmp,{recursive:true,force:true});
}
console.log("Study engagement report, zero orders, weighted click rate and evidence boundaries passed");

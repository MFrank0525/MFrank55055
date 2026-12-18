import fs from "node:fs";
import path from "node:path";
import { atomicWriteJson } from "../dist/src/utils/atomic-file.js";
import { digest } from "../dist/src/autolist/scene-learning.js";
import { importCompass,overview,outcomes } from "../dist/src/autolist/scene-compass.js";
import { reconcileWeek,attributePair } from "../dist/src/autolist/scene-attribution.js";
import { modelBusy } from "../dist/src/autolist/scene-priority-action.js";
import { dashboard } from "./scene-dashboard.mjs";

const completed = path.resolve("data/auto-listing/completed-products");
const read = file => JSON.parse(fs.readFileSync(file,"utf8"));
export function attributionReport(root,week=overview(root)[0]?.key,archive=completed) {
  if (!week) throw Error("No verified Compass week");
  const {stats,matches}=reconcileWeek(root,archive,week);
  const report=dashboard(root,week,{stats,matches});
  const state={...stats,report,directionalImages:outcomes(root).size};
  atomicWriteJson(path.join(root,"reports","attribution-last.json"),state);
  return state;
}
export function attributionState(root) {
  const file=path.join(root,"reports","attribution-last.json");
  return fs.existsSync(file)?read(file):null;
}

// Process at most one ready pair per idle tick. Nothing is moved or deleted.
// Changing a file changes its receipt key. Identical failures are not retried.
export function drainCompass(root,archive=completed) {
  const inbox=path.join(root,"compass-inbox");
  if(!fs.existsSync(inbox)||modelBusy(root))return "empty";
  const entries=fs.readdirSync(inbox,{withFileTypes:true}).filter(e=>e.isFile()&&/^[\w-]+\.(week|pair)\.json$/.test(e.name));
  for(const f of entries.sort((a,b)=>Number(a.name.endsWith(".pair.json"))-Number(b.name.endsWith(".pair.json")))){
    const file=path.join(inbox,f.name);
    const isWeek=f.name.endsWith(".week.json");
    const book=file.replace(/\.week\.json$/,".xlsx");
    if(isWeek&&(!fs.existsSync(book)||!fs.lstatSync(book).isFile()))continue;
    if(fs.statSync(file).size>1000000 || (isWeek&&fs.statSync(book).size>16000000))continue;
    const key=digest(JSON.stringify([f.name,fs.statSync(file,{bigint:true}).mtimeNs.toString(),
      isWeek?fs.statSync(book,{bigint:true}).mtimeNs.toString():""]));
    const receipt=path.join(inbox,"receipts",key+".json");
    if(fs.existsSync(receipt))continue;
    let result;
    try{
      const input=read(file);
      if(isWeek){
        const week=importCompass(root,book,input);
        result=attributionReport(root,week.key,archive);
      }else{
        result=attributePair(root,archive,input);
        attributionReport(root,input.next.week,archive);
      }
    }catch(e){
      atomicWriteJson(receipt,{file:f.name,ok:false,error:String(e).slice(0,300)});
      return "needs-review";
    }
    atomicWriteJson(receipt,{file:f.name,ok:true,result});
    return "processed";
  }
  return "empty";
}

// Parameter change, matched skill, generalisation and business effects are separate claims.
import fs from "node:fs";
import path from "node:path";
import {digest,library} from "../dist/src/autolist/scene-learning.js";
import {fields,fullReadout,shortTitle,fullTitle} from "./commerce-training-rules.mjs";
import {classReview,trainingFocus} from "./commerce-classes.mjs";
import {nameBand} from "../dist/src/autolist/shop-study-benefit.js";
import {load} from "./shop-study-collect.mjs";

const keys=Object.keys(fields);
const names=["风格","布局","需求线索","使用场景","主标题字数","副标题字数","卖点字数"];
const signature=row=>digest(JSON.stringify([row.image,row.product,row.y,row.qualityKey]));
// Do not retrain just because an observation timestamp, order of examples,
// or the test pool changed. Cap correction-only work between new evidence.
export function workEvidence(candidate,batches){
  const prior=batches.at(-1);
  if(!prior||prior.readout!==candidate.readout||prior.method!==candidate.method||candidate.objective!==prior.objective)return {reason:"new-method"};
  const seen=new Map(),covered=new Set();
  for(const batch of batches){
    if(batch.readout!==candidate.readout)continue;
    for(const row of batch.train){
      const id=signature(row);
      seen.set(id,Math.max(seen.get(id)??0,row.weight));
      for(const k of [...row.revisit??[],...row.teacherFocus??[]])covered.add(id+"-"+k);
    }
  }
  let unseen=0,commercial=0,errors=0;
  const teachers=new Set(),groups=new Set();
  for(const row of candidate.train){
    const id=signature(row);
    if(!seen.has(id)){unseen++;groups.add(row.group)}
    if(row.weight>1&&row.weight>(seen.get(id)??0))commercial++;
    for(const k of row.revisit??[])if(!covered.has(id+"-"+k))errors++;
    for(const k of row.teacherFocus??[])teachers.add(id+"-"+k);
  }
  const note={unseen,groups:groups.size,commercial,errors,corrections:teachers.size};
  // Correct a teacher finding without repeatedly refitting the same small pool.
  // New sales evidence remains useful even for an already observed cover.
  if(teachers.size&&(!prior.teacher||commercial>=3||unseen>=8))return {...note,reason:"teacher"};
  if(commercial>=3||unseen>=8)return {...note,reason:"new-evidence"};
  if(errors>=8&&!prior.practice?.offline)return {...note,reason:"targeted"};
  return {...note,reason:"insufficient-change"};
}

export function pairedScore(rows,control,answers){
  if(!rows.length||control.length!==rows.length||answers.length!==rows.length)throw Error("Unmatched test rows");
  const per=keys.map((k,j)=>{
    let before=0,after=0,gain=0,loss=0;
    rows.forEach((row,i)=>{
      const truth=row.y[j],a=control[i][j],b=answers[i][j];
      if([truth,a,b].some(v=>!Number.isInteger(v)||!fields[k][v]))throw Error("Invalid comparison");
      before+=Number(a===truth);after+=Number(b===truth);
      gain+=Number(a!==truth&&b===truth);loss+=Number(a===truth&&b!==truth);
    });
    return {key:k,before,after,gain,loss};
  });
  const total=k=>per.reduce((n,r)=>n+r[k],0);
  return {n:rows.length,total:rows.length*keys.length,before:total("before"),after:total("after"),
    gain:total("gain"),loss:total("loss"),per};
}

export function measured(run){
  const folder=path.join(library,"../commerce/runs",run.key);
  const file=n=>fs.readFileSync(path.join(folder,n+".json"),"utf8");
  const raw=file("dataset"),data=JSON.parse(raw),report=JSON.parse(file("report"));
  if(report.key!==run.key||report.dataset!==digest(raw)||report.adapter!==run.adapter||
     data.key!==run.key||run.head!==report.head?.sha||run.checked!==data.holdout.length||
     report.final!==run.final||JSON.parse(file("replay")).scoreHash!==report.scoreHash)
    throw Error("Unverified comparison");
  const fixed=report.head?pairedScore(data.holdout,report.head.predictions,report.predictions):null;
  if(fixed&&[["control","before"],["after","after"]].some(([k,p])=>fixed.per.some(
    x=>Math.abs(x[p]/fixed.n-run.checks[k].per[x.key])>1e-9)))throw Error("Control score changed");
  return {data,report,fixed};
}

// A reused image is never evidence for a new product, even if a seller has renamed it.
// This is a descriptive test. It cannot grant the time-separated production certificate.
export function unseenScore(history,current){
  const seen=new Set(),knownGroups=new Set();
  const ids=row=>["image/"+row.image,"listing/"+row.id,"name/"+shortTitle(row.product.replace(/\s/gu,""))];
  const remember=row=>ids(row).forEach(v=>seen.add(v));
  for(const {data} of history)for(const row of [...data.train,...data.holdout]){
    remember(row);knownGroups.add(row.group);
  }
  for(const row of current.data.train??[]){remember(row);knownGroups.add(row.group)}
  const rows=[],before=[],after=[],groups=new Set();
  current.data.holdout.forEach((row,i)=>{
    const used=ids(row).some(v=>seen.has(v));
    remember(row);
    if(used)return;
    groups.add(row.group);rows.push(row);
    before.push(current.report.head.predictions[i]);after.push(current.report.predictions[i]);
  });
  return rows.length?{...pairedScore(rows,before,after),groups:groups.size,
    newGroups:[...groups].filter(g=>!knownGroups.has(g)).length}:null;
}
export function matchedRetest(previous,current){
  const result=pairedReview(previous,current);
  if(!result)return null;
  const {classes,...scores}=result;
  return scores;
}
export function pairedReview(previous,current){
  const id=row=>JSON.stringify([signature(row),row.code,row.id,row.group]);
  const old=new Map(previous.data.holdout.map((row,i)=>[id(row),previous.report.predictions[i]]));
  const rows=[],before=[],after=[];
  current.data.holdout.forEach((row,i)=>{
    const answer=old.get(id(row));
    if(!answer)return;
    rows.push(row);before.push(answer);after.push(current.report.predictions[i]);
  });
  if(!rows.length)return null;
  const classes=Object.fromEntries(keys.map((k,i)=>[k,classReview(rows,before,after,i)]));
  return {...pairedScore(rows,before,after),classes};
}
// Old test questions can veto regressions but never create positive evidence for a release.
export function declines(comparison){
  if(!comparison)return [];
  return comparison.per.filter(({key,before,after})=>{
    const v=comparison.classes[key];
    return after<before||v.final+1e-9<v.initial||
      v.groups.some(g=>g.count>=3&&g.before>0&&!g.after);
  }).map(r=>r.key);
}
export function progressLines(history){
  const run=history[0];
  if(!run)return [];
  const currentRun=measured(run);
  const {data,report,fixed}=currentRun;
  const titles=data.train.concat(data.holdout).map(x=>x.product);
  const title=data.readout===fullReadout?fullTitle:shortTitle;
  const teachers=load("training/teacher/"+run.key+".json")?.result;
  const same=history.filter(r=>r.initial===run.initial).length;
  const lines=["## 可复核的能力变化","",
    "累计 "+history.length+" 轮，初筛通过 "+history.filter(r=>r.checks.qualified).length+" 轮。"+
    "其中 "+history.filter(x=>x.parent).length+" 轮继承了已有权重，"+same+" 轮与本轮初始权重相同。"+
    (run.parent?(run.continuation&&!run.incumbent?"本轮从隔离研究版本续训，不获得生产资格。":"本轮继承已验收的生产权重。"):"本轮从冻结底模开始。"),"",
    ...(run.parent?["本轮父代 `"+run.parent+"`。"+
      (run.initial===run.parentFinal&&history.some(s=>s.key===run.parent&&s.final===run.initial)?"父代最终指纹与本轮初始指纹一致。":"等待独立核对父代参数。"),""]:[]),
    "本轮商品输入共 "+titles.length+" 条，超过 16 字的有 "+titles.filter(x=>shortTitle(x)!==x.normalize("NFKC").trim()).length+
    " 条，入库后模型另行截断 "+titles.filter(x=>title(x)!==x.normalize("NFKC").trim()).length+" 条。"+
    "训练 "+data.train.length+" 张，带近期成交信号 "+data.train.filter(x=>x.weight>1).length+" 张，测试 "+data.holdout.length+
    " 张，带近期成交信号 "+data.holdout.filter(x=>x.weight>1).length+" 张。",""];
  if(fixed){
    if(run.parent&&report.reference){
      const prior=pairedScore(data.holdout,report.reference,report.predictions);
      lines.push("同一批 "+prior.n+" 张留出图，共 "+prior.total+" 项。完整父版答对 "+prior.before+
        " 项，本轮更新前答对 "+fixed.before+" 项，更新后答对 "+prior.after+" 项。"+
        (run.parentHead?"父代分类器与 LoRA 均已核对。":"更新前已重新拟合分类器。")+
        "完整版本对比改对 "+prior.gain+" 项，改错 "+prior.loss+" 项。","");
    }
    if(run.parentHead){
      const raw=fs.readFileSync(path.join(library,"../commerce/runs",run.key,"settings.json"),"utf8");
      if(digest(raw)!==report.settings)throw Error("Unverified rehearsal receipt");
      const {recall}=JSON.parse(raw),updated=new Set(report.updateImages);
      const included=recall.filter(([id])=>updated.has(id)).length,score=run.priorCorrections;
      lines.push("经核实且可用于训练的纠偏项中，"+included+"/"+recall.length+" 项所在图片实际参与了梯度更新。"+
        (score?"历史纠偏题复测答对 "+score.correct+"/"+score.count+" 项。":"")+
        "两项的范围不同，复习覆盖和原题答对都不能代替新商品验收。","");
    }
    if(data.objective&&report.objective===data.objective){
      const byImage=new Map(data.train.map(r=>[r.image,r]));
      const a=report.diagnostics;
      const training=pairedScore(a.trainAnswers.map(r=>byImage.get(r.image)),a.trainControl,a.trainAnswers.map(r=>r.prediction));
      lines.push("训练时保留 "+report.anchorCount+" 张图的原始类别分数，限制各类分数的整体偏移。"+
        "用 "+training.n+" 道训练题复查，答对 "+training.before+" → "+training.after+"，共 "+training.total+
        " 项。训练题只做诊断。","");
    }
    lines.push("固定同一分类器，仅比较本轮 LoRA 更新前后。共 "+fixed.total+" 项，答对 "+fixed.before+" → "+fixed.after+
      "，改对 "+fixed.gain+" 项、改错 "+fixed.loss+" 项。每图七项相关，不能视为同等数量的独立商品。","",
      "| 能力 | 更新前答对 | 更新后答对 | 改对 | 改错 | 老师胜 / 负 / 相同 |",
      "| --- | ---: | ---: | ---: | ---: | --- |");
    fixed.per.forEach((p,i)=>{
      const v=teachers?.scores?.[p.key];
      lines.push("| "+[names[i],p.before,p.after,p.gain,p.loss,v?[v.wins,v.losses,v.equal].join(" / "):"待核"].join(" | ")+" |");
    });
    lines.push("","本地初筛通过的字段为 "+(run.checks.allowed.map(k=>names[keys.indexOf(k)]).join("、")||"无")+"。"+
      "本轮相对固定分类器的退步项为 "+(fixed.per.filter(r=>r.loss>r.gain).map(r=>names[keys.indexOf(r.key)]).join("、")||"无")+
      "。相同备选不计胜出。以上只衡量结构预测，不能代替场景生成和点击、成交验收。","");
  }
  if(history[1]){
    try{
      const shared=pairedReview(measured(history[1]),currentRun);
      if(shared)lines.push("与上轮实际输出对比，图片、商品、标注和复核凭证完全相同的有 "+shared.n+
        " 张。共 "+shared.total+" 项，答对 "+shared.before+" → "+shared.after+"，改对 "+shared.gain+" 项、改错 "+shared.loss+
        " 项。这批题已用过，训练材料也有变化，不能单独归因于训练方法。","");
      if(shared){
        const weaker=declines(shared);
        lines.push("同题总分"+(shared.after<shared.before?"下降":shared.after>shared.before?"上升":"持平")+
          "。与上一版对比，答对数或各类别平均命中率退步的字段为 "+
          (weaker.map(k=>names[keys.indexOf(k)]).join("、")||"无")+"。同题可拦截退步，不能代替新商品验收。","");
        const scene=shared.classes.setting;
        lines.push("同题场景逐类对比（上轮 → 本轮），"+scene.groups.map(g=>fields.setting[g.id]+" "+g.before+
          " → "+g.after+" / "+g.count).join("，")+"。各类平均命中率 "+(100*scene.initial).toFixed(1)+
          "% → "+(100*scene.final).toFixed(1)+"%。","");
      }
      if(fixed){
        const fresh=unseenScore(history.slice(1).map(measured),currentRun);
        lines.push(fresh?"本轮首次进入训练或测试档案的留出商品有 "+fresh.n+" 款，覆盖 "+fresh.groups+
          " 个商品组，其中 "+fresh.newGroups+" 组为首次出现。固定分类器答对 "+fresh.before+" → "+fresh.after+
          "，共 "+fresh.total+" 项。首次入档与冻结后新商品跨店复验分开统计。":"本轮没有首次入档的独立留出商品。","");
      }
    }catch{lines.push("上轮题目核验未通过，暂不作跨轮比较。","")}
  }
  if(fixed&&data.readout===fullReadout){
    for(const [band,label] of [["short","短名（不超过 16 字）"],["long","长名"]]){
      const select=arr=>arr.filter((_,i)=>nameBand(data.holdout[i].product)===band);
      const rows=select(data.holdout);
      const score=rows.length?pairedScore(rows,select(report.head.predictions),select(report.predictions)):null;
      lines.push(label+(score?"留出 "+score.n+" 张，固定分类器后 "+score.before+" → "+score.after+"，共 "+score.total+" 项。":"没有留出图，效果未知。"));
    }
    lines.push("生产按长短名称分别要求跨店新样本复验。","","### 分类别检查","",
      "下表比较每类命中数。各类命中率等权平均下降，或至少有 3 张却一张也没命中时，该字段不通过。","",
      "| 字段 | 类别（更新前 → 更新后 / 总数） | 各类平均命中率 |","| --- | --- | --- |");
    const pct=x=>(x*100).toFixed(1)+"%";
    keys.forEach((k,i)=>{
      const v=classReview(data.holdout,report.head.predictions,report.predictions,i);
      const items=v.groups.map(g=>fields[k][g.id]+" "+g.before+" → "+g.after+" / "+g.count);
      lines.push("| "+names[i]+" | "+items.join("，")+" | "+pct(v.initial)+" → "+pct(v.final)+(v.safe?"":"（拦截）")+" |");
    });
    const focus=trainingFocus(data.train,run.diagnostics.trainAnswers,fields);
    const extra=focus.flatMap((values,i)=>values.flatMap((v,j)=>v>1?[names[i]+"·"+fields[keys[i]][j]]:[]));
    lines.push("","下一次符合训练条件时，按训练集诊断安排的类别纠偏为 "+(extra.join("、")||"无")+
      "。留出图只做验收，不参与计算训练系数。","");
  }
  const current=path.join(library,"image-training/current.json");
  if(fs.existsSync(current)){
    const v=JSON.parse(fs.readFileSync(current,"utf8"));
    lines.push("## 商品需求和场景生成","",
      "成品图共 "+v.rounds+" 组，整组可训练 "+v.train+" 条，整组留出 "+v.holdout+" 条。"+
      (v.auxiliary?"辅助单图去重可补充 "+v.auxiliary.train+" 条。":"")+
      (v.auxiliary?.eligible?"达到试训条件，仍需独立验收。":"尚未具备完整训练与验收条件。"),"");
    if(v.need)lines.push("遮住购买任务后仅凭商品名回答需求，训练 "+v.need.train+" 款，留出 "+v.need.holdout+
      " 款。用途有歧义而剔除 "+v.need.conflicts+" 款。未通过整套五场景验收前不应宣称创作能力提升。","");
    const file=path.join(library,"image-training/state.json");
    const state=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,"utf8")):null;
    if(state?.key===v.key&&state.comparison){
      const c=state.comparison;
      lines.push("本轮场景单题核验 "+c.original+" → "+c.adapted+"，仅用于筛选候选。","");
      if(c.need)lines.push("商品需求遮答命中 "+c.need.original+" → "+c.need.adapted+"，共 "+c.need.total+" 款留出商品。","");
    }
  }
  return lines;
}

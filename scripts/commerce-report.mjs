import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {atomicWriteFile} from "../dist/src/utils/atomic-file.js";
import {root,load,snapshotPath} from "./shop-study-collect.mjs";
import {engagementLines} from "./shop-study-engagement-report.mjs";
import {captureLines} from "../dist/src/autolist/scene-capture-report.js";
import {priorityLines} from "./learning-priority.mjs";
import {library,digest} from "../dist/src/autolist/scene-learning.js";
import {fields,evaluate,swappedProducts} from "./commerce-training-rules.mjs";
import {sceneReviewLines} from "./commerce-scene-review.mjs";
import {forwardLines} from "./commerce-forward-sampling.mjs";
import {progressLines} from "./commerce-progress.mjs";
import {marketEvidence,marketLines} from "./commerce-market.mjs";
import {compassRetry} from "./shop-study-throttle.mjs";
import {deliveryStatus} from "./shop-study-alert.mjs";
import {webJobs} from "./scene-web.mjs";
import {trusted} from "./commerce-self-check.mjs";
import {liveUse,authorized} from "./commerce-clearance.mjs";
import {receiptPath} from "./commerce-teacher.mjs";
import {cohorts} from "./commerce-curriculum.mjs";

const dims=["画面风格","图文布局","需求表现","使用场景","主标题字数","副标题字数","卖点平均字数"];
const pct=x=>(100*x).toFixed(1)+"%";
const stamp=t=>new Date(t).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",hour12:false});
const states={reviewing:"等待主图标注复核",qualified:"初筛通过，待独立评审和新样本复验",quarantined:"隔离",paused:"暂停",busy:"生产优先",failed:"失败",error:"异常",
  training:"训练或复测中",backoff:"稍后重试",yielded:"已让出资源",collecting:"样本不足",unchanged:"无变化",
  "insufficient-change":"新证据不足，跳过重复训练","waiting-new-samples":"等待更多样本"};
const names=keys=>keys.map(k=>dims[Object.keys(fields).indexOf(k)]).join("、")||"无";
function oversight(state,pending,enabled,verified){
  const lines=[];
  const families=load("profiles/validation.json");
  if(families)lines.push("近 14 天有成交依据的品类经验共 "+Object.keys(families.proposed.profiles).length+
    " 类，跨店复验通过 "+Object.keys(families.index.profiles).length+" 类。");
  try{
    const queue=webJobs(library);
    lines.push(...section("场景盲评",()=>sceneReviewLines(queue)));
    const jobs=queue.filter(j=>j.kind==="commerce");
    const latest=jobs.at(-1);
    const received=jobs.filter(j=>j.phase==="received"&&load(receiptPath(j.caseId))).length;
    const held=queue.find(j=>j.phase==="held");
    const verifiedMode=queue.findLast(j=>j.attempted&&j.mode);
    if(verifiedMode){
      const m=verifiedMode.mode;
      lines.push("最近一次提交前核实的老师设置为"+(m.thinking?"深度思考":"常规回答")+"，搜索"+(m.search?"开启":"关闭")+"，时间为 "+stamp(verifiedMode.attempted)+"。只记录页面设置，不据此判为进步。");
    }
    if(held)lines.push("队列已暂停，等待核实"+({["mode-unavailable"]:"老师模式",["platform-hold"]:"平台提示",["login-or-editor"]:"登录状态",["invalid-reply"]:"答卷身份",timeout:"超时的提交"}[held.reason]??"会话和提交状态")+"。暂停期间不重发。");
    const rejected=jobs.filter(j=>j.phase==="rejected").length;
    if(rejected)lines.push("已隔离 "+rejected+" 份无效答卷。未计入老师评审或纠偏。");
    const stage={ready:"已排队",waiting:"已提交，核对原回答中",received:"已收到并核对",held:"网页暂停，禁止重复提交",rejected:"答题格式错误，已隔离且不会重发"};
    lines.push("DeepSeek 已完成 "+received+" 轮主图结构盲评。"+
      (latest?"最近一轮"+stage[latest.phase]+"。":"等待有可复核训练预测的版本。"));
  }catch{lines.push("无法核对老师队列，暂不采纳新的专项建议。")}
  if(pending?.teacher&&pending.status==="training")
    lines.push("正在对 "+pending.teacher.targeted+" 张训练图的 "+pending.teacher.fields+" 项老师意见做纠偏复测。");
  const decision=load("training/forward/latest.json"),watch=load("training/forward/monitor.json");
  if(decision){
    const why={waiting:"等待新样本",passed:"新样本复验通过",rejected:"新样本复验未通过",expired:"超期或对照版本已变化",
      "insufficient-contrast":"旧候选缺少足够的差异选项胜出证据，已停止晋级","failed-screen":"本地初筛未通过", "not-supported":"没有同时通过老师评审和纠偏复测的项目"};
    lines.push((decision.key===state?.key?"当前版本":"较早版本 "+decision.key.slice(0,8))+" 的复验状态为"+why[decision.reason]+"。"+(decision.size?
      "已取得后续新图 "+decision.size.rows+" 张，"+decision.size.groups+" 组商品、"+decision.size.shops+" 家店。":""));
  }
  lines.push(...section("复验缺口",()=>forwardLines(decision,load("training/forward/queue.json"))).filter(Boolean));
  if(watch?.reason==="regression"||watch?.reason==="expired")
    lines.push(stamp(watch.at)+(watch.reason==="regression"?" 监测到退步，已退出该版本。":" 上次验收已过期，该版本已退出。"));
  let live=false;
  try{live=enabled?.enabled&&trusted(verified,state)&&enabled.checkedKey===state.key&&authorized(enabled,liveUse())}catch{}
  lines.push(live?"生产只允许采用 "+names(enabled.allowed)+" 的预计算建议，版本 "+enabled.key+"。":"生产未启用主图专项权重。");
  return lines.flatMap(line=>[line,""]);
}
function detail(s){
  if(s.checks.swapped&&s.cohorts)return {flat:s.checks.flat,sub:s.cohorts,swapped:s.checks.swapped};
  try{
    const folder=path.join(library,"../commerce/runs",s.key);
    const get=f=>JSON.parse(fs.readFileSync(path.join(folder,f+".json"),"utf8"));
    const d=get("dataset"),r=get("report");
    return {flat:evaluate(d,r).flat,sub:s.cohorts??{sold:cohorts(d,r).sold},swapped:swappedProducts(d.holdout,r.predictions)};
  }catch{return {flat:s.checks.flat??[],sub:s.cohorts??{}}}
}
function comparison(name,item){
  if(!item)return name+"未分组";
  return name+" "+item.count+" 张"+(item.count?"，匹配率 "+pct(item.after)+"，多数答案 "+pct(item.majority):"")+
    (item.count<10||item.shops<2?"（样本不足）":"");
}
export function reportLines(s){
  const c=s.checks,{flat,sub,swapped}=detail(s);
  const rejected=[];
  if(!c.improved)rejected.push("未同时满足对照比较和单项准入条件");
  if(c.swapped&&c.after.mean<=c.swapped.mean)rejected.push("正确商品与设计的匹配率未超过错配对照");
  if(c.shops<2)rejected.push("有近期成交证据的训练店铺少于 2 家");
  if(s.holdout<20||s.holdoutGroups<3)rejected.push("独立测试规模不足");
  if(Object.keys(fields).some(k=>c.after.per[k]<c.reference.per[k]-0.05))rejected.push("单项退步超过 5 个百分点");
  const proof=load("training/restore/"+s.key+".json");
  const teacher=load(receiptPath(s.key))?.result;
  return ["## "+stamp(s.finished)+"　"+states[s.status],
    ...(teacher?["","老师盲评覆盖 "+teacher.samples+" 个不同品类。至少两次明确胜出且未输的项目为"+names(teacher.supported.filter(k=>teacher.scores[k].wins>=2&&teacher.scores[k].losses===0))+
      "。经换位核对、并有本机训练原图依据的纠偏意见共 "+teacher.corrections.reduce((n,r)=>n+r.fields.length,0)+
      " 项。未通过一致性检查的项目为"+names(Object.keys(teacher.scores).filter(k=>!teacher.scores[k].consistent))+"。"]:[]),
    ...(s.priorCorrections?["","历史错题重测 "+s.priorCorrections.count+" 项，答对 "+s.priorCorrections.correct+" 项。未全部答对的对应字段不能启用。"]:[]),
    ...(s.correction?["","本轮复测老师指出的 "+s.correction.count+" 个原训练错项，改对 "+s.correction.correct+
      " 个，仍有 "+(s.correction.count-s.correction.correct)+" 个未改对。保留为后续必测题，不重复加权，不计入独立验收。"]:[]),
    "", (s.review==="vision-text-v2"?"已复核标题位置和卖点原文。":s.review?"已启用独立文字复核。":"本轮早于独立文字复核。")+"训练 "+s.train+" 张，独立测试 "+s.holdout+" 张，测试商品组 "+s.holdoutGroups+" 个。训练样本中有成交信号的店铺共 "+c.shops+" 家。",
    ...(s.practice?["",(s.practice.offline?"空闲补学":"新样本训练兼复习")+"。本轮补入 "+s.practice.unseen+" 张尚未用于本版训练的图，针对 "+s.practice.targeted+" 张训练图的 "+s.practice.fields+" 个错项加强练习。"]:[]),
    "", [comparison("近期成交",sub.sold),comparison("自然",sub.organic),comparison("搜索",sub.search)].join("。")+"。渠道可能重合。",
    "", "专项参数变化 "+s.changed.toLocaleString("en-US")+" / "+s.total.toLocaleString("en-US")+"。参数差值范数 "+s.delta.toFixed(5)+"，有效矩阵差值范数 "+s.effective.toFixed(5)+"。冷启动核对 "+s.checked+" 张。",
    "", "七项平均匹配率 "+pct(c.after.mean)+"，多数答案基准 "+pct(c.naive.mean)+"。"+
      (c.control?"原始字母题使用不同输出形式，不能据此计算微调增益。":"原始字母题参考值 "+pct(c.before.mean)+"。"),
    "", swapped?(c.swapped?"本轮错配对照":"历史结果补算的错配对照")+"为 "+pct(swapped.mean)+"。将其他商品组的预测换给当前商品，逐一计算匹配率后取平均。"+
      (c.after.mean>swapped.mean+1e-9?"本轮高于错配对照。":"本轮未超过错配对照。"):"未取得错配对照数据。",
    ...(c.control?["",(s.parentHead?"继承父代七项分类器，保持全部参数不变，共 ":"已用训练商品分组校准七项分类器，独立保存 ")+s.headParameters.toLocaleString("en-US")+" 个参数。固定分类器后，核心 LoRA 更新前匹配率 "+pct(c.control.mean)+"，更新后 "+pct(c.after.mean)+"。差值 "+((c.after.mean-c.control.mean)*100).toFixed(2)+" 个百分点。"]:[]),
    ...(s.contrasts?["","核心 LoRA 梯度更新使用 "+(s.updated??s.train)+" 张图，共 "+s.steps+" 步。"+
      (s.parent&&s.continuation?"从"+(s.incumbent?"生产":"隔离研究")+"版本 `"+s.parent.slice(0,12)+"` 续训。更新前核对全部训练图。" :"")+
      (s.checkpointRejected?"断点未通过校验，已隔离并从核实的起点重新计算。":"")+
      (s.resumedSteps?"从已保存的第 "+s.resumedSteps+" 步继续。":"")+
      "只在两件商品分组不同且该项标注不同的情况下计算成对差异。"]:[]),
    "", flat.length?"以下项目在本轮测试中只给出一种答案，不能证明能区分不同商品。"+flat.map(k=>dims[Object.keys(fields).indexOf(k)]).join("、")+"。":"逐项检查仍须比较准确率。",
    "", rejected.length?"隔离原因包括"+rejected.join("、")+"。":"初筛通过，生产资格还需老师评审和新数据复验。",
    "", "| 项目 | 底模 | 多数答案 | 父代或底模 | 错配对照 | 本轮 | 成对差异数 | 常见错判（标注 → 预测） | 下轮训练系数 |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |",
    ...Object.keys(fields).map((k,i)=>{
      const top=Object.entries(c.after.mistakes[k]??{}).sort((a,b)=>b[1]-a[1])[0];
      return "| "+dims[i]+((c.weak.includes(k)||flat.includes(k))?"（待加强）":"")+" | "+[c.before,c.naive,c.reference,swapped,c.after].map(m=>m?pct(m.per[k]):"—").join(" | ")+" | "+(s.contrasts?.[i]??"—")+
        " | "+(top?top[0]+" × "+top[1]:"无")+" | "+s.nextFocus[i].toFixed(2)+" |";
    }),"",
    "- 训练前参数摘要 `"+s.initial+"`","- 训练后参数摘要 `"+s.final+"`",
    "- 权重文件摘要 `"+s.adapter+"`","- 备份清单 `"+s.manifest+"`",
    "- 训练批次 `"+s.key+"`",
    "- "+(proof?.adapter===s.adapter?"已独立恢复并重测 "+proof.matched+" 张。"+(proof.vaultOnly?"仅使用备份底模完成 "+proof.realDecisions+" 条额外推理。":"")+(proof.foreign&&proof.fallback==="retained-base"?"另一个底模的摘要不匹配，禁止直接挂载。":"只允许向已核实兼容的底模挂载。"):"本批尚未做备份恢复演练。"),""];
}

// Score identical frozen items only. No holdout answer enters the training planner.
export function matched(runs){
  if(runs.length<2)return;
  const id=r=>digest(JSON.stringify([r.image,r.product,r.code,r.id,r.group,r.y,r.qualityKey]));
  const papers=runs.map(({data,report})=>{
    if(report.key!==data.key||report.predictions.length!==data.holdout.length)throw Error("Mismatched test");
    const rows=new Map(data.holdout.map((r,i)=>[id(r),{r,p:report.predictions[i]}]));
    if(rows.size!==data.holdout.length)throw Error("Duplicate test");
    return rows;
  });
  const same=[...papers[0].keys()].filter(k=>papers.every(p=>p.has(k)));
  if(!same.length)return;
  const scores=papers.map(paper=>same.reduce((n,k)=>{
    const {p,r}=paper.get(k);
    return n+r.y.filter((v,i)=>p[i]===v).length;
  },0)/(same.length*Object.keys(fields).length));
  return {count:same.length,scores};
}
function progress(history){
  try{
    const mode=history.slice(0,4).reverse().map(s=>{
      const dir=path.join(library,"../commerce/runs",s.key);
      const json=name=>JSON.parse(fs.readFileSync(path.join(dir,name+".json"),"utf8"));
      const data=json("dataset"),report=json("report");
      if(s.key!==data.key||report.adapter!==s.adapter)throw Error("Task mismatch");
      return {data,report};
    });
    const test=matched(mode);
    if(test)return "最近 "+mode.length+" 轮共同的 "+test.count+" 张独立测试图，按时间从早到晚的七项平均匹配率为 "+test.scores.map(pct).join(" → ")+"。同题比较不代替后续新商品验收。";
  }catch{return "同题核验暂不可用。"}
  return "等待积累可比的独立测试。";
}
function collection(seq){
  const pending=compassRetry(root);
  if(pending&&pending.code===seq?.code&&pending.started===seq.started)
    return [seq.code+" 店罗盘限流，"+(pending.retryAt?"已开始原店重试，等待核验。":"已关闭学习窗口，最早在 "+stamp(pending.next)+" 重试一次。"),""];
  const file=path.join(root,"ordered-retry.json");
  if(fs.existsSync(file)){
    const retry=JSON.parse(fs.readFileSync(file,"utf8"));
    if(retry.code===seq?.code&&retry.kind===seq.phase)
      return [seq.code+" 店"+({catalog:"商品管理",compass:"罗盘",learn:"读图"}[seq.phase]??"采集")+"未完成，连续失败 "+(retry.attempts??1)+" 次。下次可重试时间为 "+stamp(retry.next)+"。",""];
  }
  return seq?.recheck?[seq.code+" 店罗盘信息不完整，已保留店序，计划在 "+stamp(seq.recheck)+" 后补查。渠道缺失时只参考已取得的证据。",""]:[];
}
function section(label,read){
  try{return read()}catch{return [label+"未能核验，本轮不作结论。",""]}
}
export function writeReport(){
  const seq=load("sequence.json"),state=load("training/state.json"),pending=load("training/pending.json");
  const obs=load("training/latest-observation.json"),job=load("training/scheduler.json"),enabled=load("training/enabled.json");
  const dir=path.join(root,"training/history");
  const history=(fs.existsSync(dir)?fs.readdirSync(dir):[]).filter(n=>/^[a-f0-9]{64}\.json$/.test(n))
    .map(n=>load("training/history/"+n)).filter(Boolean).sort((a,b)=>b.finished-a.finished);
  const alert=deliveryStatus();
  const quality=load("quality-status.json");
  const counts=Object.values(quality?.counts??{});
  const persisted=load("training/retained-base.json");
  const latest=load("training/latest-training.json");
  const verified=load("training/self-check.json");
  const lines=["# 店铺主图专项学习核验","",...section("学习优先级",()=>priorityLines(root)),...(alert?[]:collection(seq)),
    "已完成 "+(seq?.completed.length??0)+" 家店。"+(seq?.code?"当前为 "+seq.code+" 店。":"")+
    (alert?"平台采集暂停，保留店序。飞书通知"+({sent:"已收到接口回执",retry:"等待重试",acknowledged:"已进入人工核对"}[alert.status]??"待发送")+"。离线训练只读本机已有证据。":""),
    "",...section("生产学习收据",()=>captureLines(library)),"", quality?"本地独立文字识别已核对 "+(quality.total-quality.remaining)+" 张去重原图。其中 "+counts.reduce((s,r)=>s+r.usable,0)+" 张通过初筛，"+counts.reduce((s,r)=>s+r.disputed,0)+" 张暂不使用，"+quality.remaining+" 张待核。":"等待独立文字识别。",
    ...(quality?.second?["","对近期成交的疑点图另行复看。修正并再验通过 "+quality.second.approved+" 张，仍有疑点 "+quality.second.unconfirmed+" 张，待复看 "+quality.second.waiting+" 张，稍后重试 "+quality.second.deferred+" 张。"]:[]),
    ...(quality?.archive?["","空闲时复查本地存量图。新增确认 "+quality.archive.approved+" 张，仍有疑点 "+quality.archive.unconfirmed+" 张，待复看 "+quality.archive.waiting+" 张，稍后重试 "+quality.archive.deferred+" 张。没有近期成交证据的图只用于学习结构。"]:[]),
    "", "最近任务为"+(states[pending?.status]??pending?.status??"尚未训练")+"。"+
    (job?"最近调度回执为 "+stamp(job.at)+"，"+(states[job.status]??job.status)+"。":""),
    ...(pending?.parent&&pending?.plan?["","已锁定训练起点 `"+pending.parent.slice(0,12)+"`，"+(pending.incumbent?"生产版":"隔离研究版")+
      "。参与梯度更新 "+pending.updated+" 张，训练集检查范围 "+pending.train+" 张。"]:[]),
    "", obs?"最近读图批次为 "+stamp(obs.at)+"，"+obs.shop+" 店，新增权重 "+obs.changed.length+" 份，丢失 "+obs.missing.length+" 份。":"本轮尚无带权重盘点的读图回执。",
    "", "已完成 "+history.length+" 次有参数变化且重载通过的专项训练。最近一次任务盘点"+
      (latest?"新增权重 "+latest.changed.length+" 份，丢失 "+latest.missing.length+" 份。":"尚未写入。"),
    "", !verified||verified.key!==state?.key?"等待后台核验最新权重。":verified.status==="passed"?
      "本机自动检查于 "+stamp(verified.at)+" 通过。已独立复算 "+verified.recomputed+" 轮参数变化，最新版本仅用备份重放 "+verified.recovered+" 张测试图。":
      "后台核验未通过，暂停使用专项权重。下次检查时间为 "+stamp(verified.retryAt)+"。",
    "", persisted?"备份目录另存了 "+persisted.files+" 个底模文件，最近一次完整校验于 "+stamp(persisted.at)+"。":"保留本机独立的原底模快照。",
    "",...section("训练对照",()=>progressLines(history)),
    ...section("商品卡曝光与点击",()=>engagementLines(seq,(kind,code,at)=>load(snapshotPath(kind,code,at)))),
    ...section("市场数据",()=>marketLines(marketEvidence())),
    "", "## 老师评审和生产资格","",...oversight(state,pending,enabled,verified),
    "核对同一品类、同一选项的老师判断和跨店证据。未获准的建议不参与本次选稿。",
    "", "训练对象为冻结的千问 3.6 35B 语言层上的独立 LoRA。检验任务是根据商品名预测店铺主图的七项特征。标注来自本地视觉模型，未逐张人工确认。匹配率不能说明图片带来的转化提升。",
    "",progress(history),
    "", "按商品组隔离测试，后续轮次会复用部分历史测试样本，样本数变化时不能把两轮均值直接当作进步。下轮系数来自训练集错题，测试答案不参与梯度更新。",
    "",...history.slice(0,10).flatMap(reportLines)];
  const file=path.join(root,"专项学习核验.md");
  const contents=lines.join("\n")+"\n";
  if(!fs.existsSync(file)||fs.readFileSync(file,"utf8")!==contents)atomicWriteFile(file,contents);
  return file;
}
if(process.argv[1]===fileURLToPath(import.meta.url))console.log(writeReport());

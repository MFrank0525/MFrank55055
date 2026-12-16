import fs from "node:fs";
import path from "node:path";
import { atomicWriteFile, atomicWriteJson } from "../utils/atomic-file.js";
import { digest, feedbackRows } from "./scene-learning.js";
import { criteria, eligible, type RatedScene } from "./scene-selection-rules.js";

type Row = ReturnType<typeof feedbackRows>[number];
type Pair = { product: string; good: RatedScene; bad: RatedScene };
const vector = (s: RatedScene) => criteria.map(k => s.scores[k] / 10);
const dot = (w: number[], x: number[]) => w.reduce((sum,a,i) => sum + a*x[i], 0);
const margin = (pair: Pair) => vector(pair.good).map((v,i) => v - vector(pair.bad)[i]);
const productKey = (r: Row) => digest(r.c.product.trim().toLowerCase());
const holdout = (product: string) => parseInt(product.slice(0,8),16) % 5 === 0;

export function trainingData(root: string, version: string) {
  const rows = feedbackRows(root).filter(r => r.c.version === version);
  const sets = new Map<string, Row[]>(), pairs: Pair[] = [];
  for (const row of rows) {
    const group = sets.get(row.f.caseId) || [];
    group.push(row);
    sets.set(row.f.caseId, group);
  }
  const examples = new Map<string, {product: string; messages: object[]}>();
  for (const group of sets.values()) {
    const c = group[0].c, product = productKey(group[0]);
    const accepted = group.filter(r => r.f.verdict === "accept" && eligible(r.item));
    for (const good of accepted) {
      for (const bad of group.filter(r => r.f.verdict === "reject" && eligible(r.item))) {
        pairs.push({product, good:good.item, bad:bad.item});
      }
    }
    const scenes = c.selected.map(id => accepted.find(r => r.item.id === id)?.item.scene);
    if (scenes.length !== 5 || scenes.some(s => !s) || new Set(c.selected).size !== 5) continue;
    const answer = JSON.stringify({scenes});
    examples.set(digest(c.prompt+answer), { product, messages:[
      {role:"user", content:c.prompt}, {role:"assistant", content:answer}
    ]});
  }
  return { rows, pairs, examples:[...examples.values()] };
}

export function exportDataset(root: string, version: string) {
  const { examples } = trainingData(root,version);
  if (!examples.length) throw new Error("No complete human-approved five-scene sets.");
  const dir = path.join(root, "exports", digest(JSON.stringify(examples)));
  const counts: Record<string,number> = {};
  for (const key of ["train","holdout"]) {
    const lines = examples.filter(e => holdout(e.product) === (key === "holdout"))
      .map(e => JSON.stringify({ messages:e.messages }));
    counts[key] = lines.length;
    atomicWriteFile(path.join(dir,key+".jsonl"), lines.length ? lines.join("\n")+"\n" : "");
  }
  atomicWriteJson(path.join(dir,"manifest.json"),{version,counts,products:examples.map(e=>e.product)});
  return {dir,counts};
}

// This small local preference ranker never modifies the generative model or its acceptance gates.
export function fitPreferences(pairs: Pair[]) {
  const train = pairs.filter(p => !holdout(p.product)), test = pairs.filter(p => holdout(p.product));
  if (new Set(train.map(p=>p.product)).size < 3 || new Set(test.map(p=>p.product)).size < 2) {
    throw new Error("Insufficient distinct products for both preference training and holdout.");
  }
  const weights = criteria.map(()=>0);
  const vectors = train.map(margin);
  for (let epoch=0; epoch<100; epoch++) {
    const gradient = weights.map(w=>-0.01*w);
    for (const x of vectors) {
      const error = 1 / (1 + Math.exp(dot(weights,x)));
      x.forEach((v,i)=>gradient[i]+=error*v/vectors.length);
    }
    gradient.forEach((v,i)=>weights[i]+=v);
  }
  const accuracy = (score: (s: RatedScene)=>number) => test.reduce((sum,p)=>{
    const d=score(p.good)-score(p.bad);
    return sum+(d>0?1:d===0?0.5:0);
  },0)/test.length;
  return { weights, train:train.length, holdout:test.length, baseline:accuracy(s=>s.total),
    measured:accuracy(s=>rankWith(weights,s)) };
}

function rankWith(weights: number[], item: RatedScene) {
  return item.total + 2 * Math.tanh(dot(weights,vector(item).map(x=>x-0.85)));
}

export function trainRanker(root: string, version: string) {
  const {pairs} = trainingData(root,version);
  const model = { version, criteria, data:digest(JSON.stringify(pairs)), ...fitPreferences(pairs) };
  const key = digest(JSON.stringify(model));
  atomicWriteJson(path.join(root,"rankers",key+".json"), model);
  return {key,...model};
}
export function loadRanker(root: string, version: string, key?: string) {
  if (!key) return undefined;
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error("Invalid ranker id");
  const m = JSON.parse(fs.readFileSync(path.join(root,"rankers",key+".json"),"utf8"));
  if (digest(JSON.stringify(m))!==key || m.version!==version || !(m.measured>m.baseline) ||
      m.data!==digest(JSON.stringify(trainingData(root, version).pairs)) ||
      JSON.stringify(m.criteria)!==JSON.stringify(criteria) || m.weights.length!==criteria.length ||
      !m.weights.every(Number.isFinite)) throw new Error("Ranker incompatible, stale or failed holdout");
  return (item: RatedScene) => rankWith(m.weights,item);
}

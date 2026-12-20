// Correct counts by actual class. Frequent labels must not mask the loss of other classes.
export function classReview(rows,before,after,index){
  if(!rows.length||before.length!==rows.length||after.length!==rows.length)throw Error("Unmatched class review");
  const seen=new Map();
  rows.forEach((r,i)=>{
    const id=r.y[index];
    const v=seen.get(id)??{id,count:0,before:0,after:0};
    v.count++;
    v.before+=Number(before[i][index]===id);
    v.after+=Number(after[i][index]===id);
    seen.set(id,v);
  });
  const groups=[...seen.values()].sort((a,b)=>a.id-b.id);
  const mean=key=>groups.reduce((sum,v)=>sum+v[key]/v.count,0)/groups.length;
  const missing=groups.filter(v=>v.count>=3&&!v.after).map(v=>v.id);
  const initial=mean("before"),final=mean("after");
  return {groups,initial,final,missing,safe:groups.length>=2&&!missing.length&&final+1e-9>=initial};
}

// Deliberately accept only the previous training rows and their own recorded answers.
// A class gets one bounded adjustment, never a bonus compounded from previous rounds.
export function trainingFocus(train,answers,fields){
  const known=new Map(train.map(r=>[r.image,r.y]));
  const seen=new Set(),keys=Object.keys(fields);
  const counts=keys.map(k=>fields[k].map(()=>({total:0,hits:0})));
  for(const {image,prediction} of answers){
    const y=known.get(image);
    if(!y||seen.has(image)||!Array.isArray(prediction)||prediction.length!==keys.length)throw Error("Invalid training panel");
    seen.add(image);
    keys.forEach((k,i)=>{
      if(![y[i],prediction[i]].every(v=>Number.isInteger(v)&&fields[k][v]))throw Error("Invalid training class");
      const item=counts[i][y[i]];
      item.total++;item.hits+=Number(prediction[i]===y[i]);
    });
  }
  return counts.map(row=>row.map(({total,hits})=>total>=4?1+Math.max(0,0.5-hits/total):1));
}

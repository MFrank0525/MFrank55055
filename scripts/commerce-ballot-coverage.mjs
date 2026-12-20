// Input is already in deterministic diagnostic rank order. Preserve that
// order on equal coverage. Two independent wins are required for a field.
export function coveragePanel(choices,targets) {
  const labels=new Map(),owners=new Map();
  for(const r of choices){
    if(!labels.has(r.label))labels.set(r.label,[]);
    labels.get(r.label).push(r);
    if(!owners.has(r.group))owners.set(r.group,new Set());
    owners.get(r.group).add(r.label);
  }
  const groups=[...labels.values()],limit=Math.min(groups.length,6);
  const memo=new Set();
  let best=[],score=-1;
  function walk(i,rows,used,counts){
    if(Math.min(limit,rows.length+groups.length-i)<best.length)return;
    const key=JSON.stringify([i,rows.length,[...used].sort(),counts]);
    if(memo.has(key))return;
    memo.add(key);
    if(rows.length===limit||i===groups.length){
      // Preserve independent sample size, then cover as many qualifying
      // fields twice as possible before spending a place on a single vote.
      const value=counts.filter(x=>x===2).length*(targets.length+1)+counts.filter(Boolean).length;
      if(rows.length>best.length||rows.length===best.length&&value>score){best=rows;score=value}
      return;
    }
    for(const r of groups[i]){
      if(used.has(r.group))continue;
      const next=owners.get(r.group).size>1?new Set([...used,r.group]):used;
      const hits=counts.map((x,j)=>Math.min(2,x+Number(r.truth[targets[j]]!==r.prediction[targets[j]])));
      walk(i+1,[...rows,r],next,hits);
    }
    walk(i+1,rows,used,counts);
  }
  walk(0,[],new Set(),targets.map(()=>0));
  return best;
}

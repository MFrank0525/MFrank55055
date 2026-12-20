// Use an internal task name only. Product wording or teacher output can never
// opt a private ballot into a public search.
function uncertain(){throw Error("mode-unavailable")}
export function teacherMode(task){
  if(["cover-review","scene-design","motive-review"].includes(task))return {task,thinking:true,search:false};
  if(task==="format")return {task,thinking:false,search:false};
  if(task==="public-lookup")return {task,thinking:false,search:true};
  uncertain();
}
export function jobMode(job){
  if(job.kind==="commerce")return teacherMode("cover-review");
  if(job.kind==="scene-pair")return teacherMode("motive-review");
  if(job.kind===undefined)return teacherMode("scene-design");
  uncertain();
}
const switches=["search","thinking"];
async function read(io){
  await io.guard();
  const v=await io.read();
  if(!switches.every(k=>typeof v?.[k]==="boolean"))uncertain();
  return v;
}
export async function checkMode(target,io){
  const v=await read(io);
  if(switches.some(k=>target[k]!==v[k]))uncertain();
  return {task:target.task,thinking:v.thinking,search:v.search};
}
export async function applyMode(target,io){
  for(const part of switches){
    const before=await read(io);
    if(before[part]===target[part])continue;
    await io.wait(part);
    const current=await read(io);
    if(switches.some(k=>before[k]!==current[k]))uncertain();
    await io.toggle(part);
    const after=await read(io);
    if(after[part]!==target[part])uncertain();
  }
  return checkMode(target,io);
}

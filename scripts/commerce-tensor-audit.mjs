// Independent reader for the two-dimensional float32 LoRA tensors produced by MLX.
import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";

export function tensorBytes(buf){
  const bytes=Number(buf.readBigUInt64LE(0));
  if(!(bytes>0&&bytes<65536&&bytes+8<buf.length))throw Error("Header bounds");
  const head=JSON.parse(buf.subarray(8,8+bytes).toString("utf8"));
  const hash=createHash("sha256"),tensors=new Map(),intervals=[];
  let total=0;
  for(const key of Object.keys(head).filter(k=>k!=="__metadata__").sort()){
    const {shape,dtype,data_offsets:[from,to]}=head[key];
    if(!/^model\.layers\.(35|39)\.self_attn\.[qvo]_proj\.lora_[ab]$/.test(key)||
       dtype!=="F32"||shape.length!==2||!shape.every(n=>Number.isSafeInteger(n)&&n>0))throw Error("Invalid layout");
    if(![from,to].every(Number.isSafeInteger)||from<0||to-from!==shape[0]*shape[1]*4||
      to>buf.length-8-bytes)throw Error("Tensor bounds");
    const view=buf.subarray(8+bytes+from,8+bytes+to);
    for(let i=0;i<view.length;i+=4)if(!Number.isFinite(view.readFloatLE(i)))throw Error("Non-finite value");
    hash.update(key+"("+shape.join(", ")+")").update(view);
    intervals.push([from,to]);
    total+=view.length/4;
    tensors.set(key,{view,shape});
  }
  let cursor=0;
  for(const [a,b] of intervals.sort((a,b)=>a[0]-b[0])){
    if(a!==cursor)throw Error("Invalid tensor bounds");
    cursor=b;
  }
  if(cursor!==buf.length-8-bytes)throw Error("Unused bytes");
  return {hash:hash.digest("hex"),tensors,total};
}

export function compareBytes(before,after){
  if(before.tensors.size!==after.tensors.size)throw Error("Mismatched tensor count");
  let squared=0,changed=0;
  const perTensor={};
  for(const [k,{view,shape}] of before.tensors){
    const b=after.tensors.get(k);
    if(!b||shape.join()!==b.shape.join())throw Error("Mismatched tensor layout");
    let count=0;
    for(let i=0;i<view.length;i+=4){
      const delta=b.view.readFloatLE(i)-view.readFloatLE(i);
      if(delta!==0)count++;
      squared+=delta*delta;
    }
    changed+=count;
    perTensor[k]=count;
  }
  return {perTensor,changed,delta:Math.sqrt(squared)};
}

export function checkTensors(folder,report,initialFile=path.join(folder,"initial.safetensors")){
  const final=tensorBytes(fs.readFileSync(path.join(folder,"adapter.safetensors")));
  if(final.hash!==report.final||final.tensors.size!==report.tensors||final.total!==report.total)
    throw Error("Incorrect final tensor evidence");
  if(!fs.existsSync(initialFile)){
    if(report.initialFile)throw Error("Missing initial tensors");
    return {recalculated:false};
  }
  const initial=tensorBytes(fs.readFileSync(initialFile));
  if(initial.hash!==report.initial)throw Error("Incorrect initial tensor evidence");
  const diff=compareBytes(initial,final);
  if(diff.changed!==report.changed||!diff.changed||Math.abs(diff.delta-report.delta)>1e-7||
    !Object.entries(diff.perTensor).every(([k,v])=>report.perTensor?.[k]===v))
    throw Error("Incorrect tensor delta evidence");
  return {recalculated:true,changed:diff.changed};
}

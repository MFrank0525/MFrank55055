import {load,save} from "./shop-study-collect.mjs";
import {planReceipt,verifyPlan} from "./commerce-lineage.mjs";
const name=key=>"training/plans/"+key+".json";
export function freezeBatch(data,settings,previous,evidence,at,write=save){
  const plan=planReceipt(data,settings,previous);
  const receipt={key:data.key,plan,evidence,at,status:"training"};
  // Store the exact inputs in both archives before the first model operation.
  write(name(data.key),{data,settings,evidence,at});
  return receipt;
}
export function retryBatch(get=load){
  const pending=get("training/pending.json");
  return !!pending?.plan&&["training","yielded","failed"].includes(pending.status);
}
export function readBatch(previous,get=load){
  const pending=get("training/pending.json");
  if(!retryBatch(get)||!/^[a-f0-9]{64}$/.test(pending.key))throw Error("Invalid frozen batch");
  const frozen=get(name(pending.key));
  if(!frozen||frozen.at!==pending.at||frozen.data?.key!==pending.key||
    JSON.stringify(frozen.evidence)!==JSON.stringify(pending.evidence))throw Error("Missing frozen training inputs");
  verifyPlan(pending.plan,frozen.data,frozen.settings,previous);
  return {...frozen,plan:pending.plan};
}

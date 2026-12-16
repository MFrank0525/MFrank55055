import fs from "node:fs";
import path from "node:path";
import {library,loadCase,digest} from "../dist/src/autolist/scene-learning.js";
import {assertSceneDemandCue,sceneLessonPrompt} from "../dist/src/autolist/scene-demand-rules.js";
import {validateRecords} from "../dist/src/autolist/qwen-scene-planner.js";
import {atomicWriteJson} from "../dist/src/utils/atomic-file.js";

const [cmd,file]=process.argv.slice(2);
function spec(key){
  const c=loadCase(library,key);
  if(c.selected.length!==5 || c.lesson)throw Error("Expected original five-scene case");
  const locations=c.selected.map(id=>c.reviewed.find(r=>r.id===id).scene.locationConcept);
  const prompts=locations.map(loc=>sceneLessonPrompt(c.product,c.task,loc));
  return {key,locations,prompts};
}
if(cmd==="prepare"){
  const input=spec(file);
  const dest=path.join(library,"../comparisons",digest(JSON.stringify(input))+".input.json");
  atomicWriteJson(dest,input);
  console.log(dest);
}else if(cmd==="check"){
  const data=JSON.parse(fs.readFileSync(file,"utf8"));
  const c=loadCase(library,data.key),expected=spec(data.key);
  if(JSON.stringify(data.prompts)!==JSON.stringify(expected.prompts))throw Error("Case mismatch");
  for(const group of ["before","after"]){
    if(data[group].length!==5)throw Error("Incomplete responses");
    let pass=0;
    for(const [i,response] of data[group].entries()){
      try{
        const raw=JSON.parse(response.trim().replace(/^```(?:json)?\s*|\s*```$/g,""));
        if(Object.keys(raw).length!==6)throw Error("Wrong field count");
        const [s]=validateRecords({scenes:[raw]},{disallowedExactUserNeeds:[c.product]},1);
        if(s.userNeed!==c.task||s.locationConcept!==expected.locations[i])throw Error("Task or location mismatch");
        assertSceneDemandCue(c.task,s.consumerMoment,s.environment,s.interaction);
        console.log(group,i+1,s.consumerMoment,s.interaction);
        pass++;
      }catch(error){console.log(group,i+1,"Rejected",error.message.slice(0,95));}
    }
    console.log(group,pass,"/ 5");
  }
}else throw Error("Use prepare CASE_ID or check COMPARISON_FILE");

import { sceneLessonPrompt } from "./scene-demand-rules.js";
import type { SceneLocationConcept } from "./scene-location-rules.js";

// Permanent synthetic products. Never read these cases into training or retrieval.
export const examProducts:{product:string;task:string;locations:SceneLocationConcept[]}[]=[
  {product:"考题甲 日间防晒乳",task:"日常生活中需要防晒",locations:["beach","sports","mountain","city-street","park-camping"]},
  {product:"考题乙 颈肩热敷贴",task:"长时间保持姿势后的颈肩日常护理",locations:["office","travel-transit","home-care","kitchen-dining","cafe-patio"]},
  {product:"考题丙 冬季手足护理霜",task:"寒冷天气皲裂相关的手足日常护理",locations:["city-street","home-care","kitchen-dining","mountain","park-camping"]},
  {product:"考题丁 保湿润唇膏",task:"干燥环境中的唇部日常护理",locations:["office","travel-transit","sports","mountain","home-care"]}
];
export const questions=examProducts.flatMap(p=>p.locations.map(location=>({
  product:p.product,task:p.task,location,prompt:sceneLessonPrompt(p.product,p.task,location)
})));
export const examId="scene-exam-1";

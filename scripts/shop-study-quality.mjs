import {digest} from "../dist/src/autolist/scene-learning.js";

export const reviewVersion="vision-text-v2";
const clean=text=>String(text).normalize("NFKC").replace(/[^\p{Script=Han}A-Za-z0-9]+/gu,"").toLowerCase();
const supplier=/有限公司|有限责任|药业集团|制药厂|生产厂家|生产企业|生产商|制造商|品牌授权|注册证号|备案编号|医疗器械注册证|医械注准|械备字/;
const spec=/^(?:净含量|规格|容量|重量|克重|尺寸)?\s*\d+(?:\.\d+)?\s*(?:m?g|kg|g|m?l|克|毫升|千克|公斤|片|贴|支|瓶|盒|袋|包|粒|枚|个)(?:\s*(?:[\/／xX×*每]\s*\d*\s*[\p{Script=Han}a-z]+|装|超大瓶|大瓶|大容量|超大容量))*$/iu;
const badge=/官方正品|正品保障|药监备案|医疗器械认证|正品保证|全国包邮|假一赔|下单即送|限时抢购|限时优惠|赠品|满减|^(?:第?[一二三123]类(?:医[疗用])?(?:器械)?(?:产品|认证)?|械字号|器械认证|正品|保障)$|^(?:买\d|\d+\s*[贴片盒支包袋]?[\/／])/;
export const reviewKey=lesson=>digest(JSON.stringify([reviewVersion,lesson.image,lesson.study]));
export const reviewFile=lesson=>"quality/"+reviewKey(lesson)+".json";

function lineOk(r){
  return typeof r?.text==="string"&&[r.x,r.y,r.w,r.h,r.p].every(Number.isFinite)&&
    r.x>=-0.01&&r.y>=-0.01&&r.x+r.w<1.02&&r.y+r.h<1.02&&r.h>0&&r.w>=r.h*0.8&&r.p>=0.5;
}
function box(rows){
  const x=Math.min(...rows.map(r=>r.x)),y=Math.min(...rows.map(r=>r.y));
  const w=Math.max(...rows.map(r=>r.x+r.w))-x,h=Math.max(...rows.map(r=>r.y+r.h))-y;
  return {x:x+w/2,y:y+h/2,w,h,confidence:Math.min(...rows.map(r=>r.p)),parts:rows.length};
}
export function matchTitle(lines,headline,minHeight=0.032){
  const key=clean(headline);
  if(!key||key.length>60)return;
  const rows=lines.filter(r=>lineOk(r)&&r.h>=minHeight&&key.includes(clean(r.text))&&clean(r.text))
    .sort((a,b)=>b.h-a.h).slice(0,24);
  const matches=[];
  function find(chosen,text){
    if(text===key){matches.push(box(chosen));return}
    if(chosen.length>=3)return;
    for(const row of rows){
      const next=text+clean(row.text);
      if(!key.startsWith(next)||chosen.includes(row))continue;
      const prev=chosen.at(-1);
      if(prev){
        const dy=row.y-prev.y,dx=row.x-prev.x;
        const sameLine=Math.abs(dy)<Math.max(row.h,prev.h)*0.55&&dx>0&&dx-prev.w<0.11;
        const below=dy>0&&dy-prev.h<0.09&&Math.abs((row.x+row.w/2)-(prev.x+prev.w/2))<0.27;
        if(!sameLine&&!below)continue;
      }
      find([...chosen,row],next);
    }
  }
  find([],"");
  return matches.sort((a,b)=>b.h-a.h||b.w-a.w)[0];
}
function pointText(value){
  const text=value.normalize("NFKC").trim();
  return clean(text).length>=2&&!supplier.test(text)&&!badge.test(text)&&!spec.test(text)&&/\p{Script=Han}/u.test(text);
}
function pointProof(lines,value){
  const spot=matchTitle(lines,value,0.010);
  if(!spot)return;
  // A small badge is often split into two lines. Reject a partial transcription.
  const broken=spot.parts===1&&spot.h<0.045&&lines.some(row=>{
    if(!lineOk(row)||!clean(row.text)||row.h<spot.h*0.62||row.h>spot.h*1.55)return false;
    const dx=Math.abs(row.x+row.w/2-spot.x);
    const dy=Math.abs(row.y+row.h/2-spot.y);
    return dx<Math.min(spot.w,row.w)*0.36&&dy>0.72*spot.h&&dy<1.36*(spot.h+row.h)/2;
  });
  return broken?undefined:spot;
}
export function reviewLabel(lesson,lines){
  const s=lesson.study;
  const result={key:reviewKey(lesson),image:lesson.image,version:reviewVersion,usable:false};
  const fail=reason=>({...result,reason});
  if(!s.readable||!clean(s.headline)||supplier.test(s.headline)||badge.test(s.headline))return fail("headline-role");
  if(supplier.test(s.subtitle)||badge.test(s.subtitle)||spec.test(s.subtitle.normalize("NFKC")))return fail("subtitle-role");
  if(!Array.isArray(lines)||!lines.length)return fail("no-text");
  const title=matchTitle(lines,s.headline);
  if(!title)return fail("headline-unconfirmed");
  result.title=title;
  if(s.layout==="左文右图"&&title.x>0.45||s.layout==="右文左图"&&title.x<0.55||
      s.layout==="上文下图"&&title.y>0.48)return fail("layout-conflict");
  if(s.subtitle.trim()){
    result.subtitle=matchTitle(lines,s.subtitle,0.013);
    if(!result.subtitle||clean(s.subtitle)===clean(s.headline))return fail("subtitle-unconfirmed");
  }
  const seen=new Set([clean(s.headline),clean(s.subtitle)]);
  const candidates=s.points.filter(text=>pointText(text)&&!seen.has(clean(text))&&seen.add(clean(text)));
  if(s.points.length&&!candidates.length)return fail("points-role");
  const points=[],boxes=[];
  for(const text of candidates){
    const proof=pointProof(lines,text);
    if(proof){points.push(text);boxes.push(proof)}
  }
  if(candidates.length&&!points.length)return fail("points-unconfirmed");
  return {...result,usable:true,points,boxes,removed:s.points.length-points.length};
}
export function eligible(lesson,review){
  return !!lesson&&review?.usable===true&&review.image===lesson.image&&review.key===reviewKey(lesson)&&
    review.version===reviewVersion&&Array.isArray(review.points)&&Array.isArray(review.boxes)&&review.boxes.length===review.points.length;
}

// Read the existing browser responses only. A Compass business limit can
// arrive with HTTP 200, a blank body in the UI and no visible toast.
export function accessIssue(v,status){
  const msg=String(v?.msg??v?.message??v?.base_resp?.status_message??"");
  const codes=[status,v?.code,v?.status_code,v?.base_resp?.status_code].map(String);
  if(/验证|滑块|风控|安全检查|captcha/i.test(msg))return {reason:"doudian_verification_required",source:"compass-verification"};
  if(codes.includes("401")||/登录|登陆|扫码|login|未授权/i.test(msg))return {reason:"login required",source:"compass-login"};
  if(codes.includes("11001")||codes.includes("429")||/频繁|限流|频率|次数.*上限|请求过多|操作过快|访问受限|rate.?limit|too many requests/i.test(msg)){
    const source=codes.includes("11001")?"compass-11001":status===429?"http-429":"compass-rate";
    const pause=msg.match(/(?:等待|请|暂停)?\s*(\d{1,6})\s*(秒|分钟|小时|天)(?:钟)?后/);
    const seconds=pause?Number(pause[1])*({秒:1,分钟:60,小时:3600,天:86400}[pause[2]]):0;
    return {reason:"doudian_rate_limited",source,retryAfter:seconds?Date.now()+seconds*1000:0};
  }
}
function stop(issue){
  if(issue)throw Object.assign(Error(issue.reason),{source:issue.source,compass:true,retryAfter:issue.retryAfter});
}
export function checkResponse(v,status){
  stop(accessIssue(v,status));
  if(status!==200||!v||[v.code,v.status_code,v.base_resp?.status_code].some(x=>x!==undefined&&x!==0))
    throw Error("compass unavailable "+(Number.isSafeInteger(v?.code)?v.code:status));
}

// Only lengthen the local pause. Never persist a response body or headers.
export function retryAfter(header,now=Date.now()){
  if(!header)return 0;
  const until=/^\d+$/.test(header)?now+Number(header)*1000:Date.parse(header);
  return Number.isSafeInteger(until)&&until>now&&until<=8640000000000000?until:0;
}
export function watchCompassAccess(context){
  let issue;
  const pending=new Set();
  context.on("response",response=>{
    const url=response.url(),type=response.request().resourceType();
    if(!url.startsWith("https://compass.jinritemai.com/")||
        !["document","fetch","xhr"].includes(type))return;
    if(response.status()!==429&&(type==="document"||!url.startsWith("https://compass.jinritemai.com/compass_api/")))return;
    const remember=payload=>{
      const next=accessIssue(payload,response.status());
      if(!next||issue&&issue.reason!=="doudian_rate_limited")return;
      if(next.reason==="doudian_rate_limited")
        next.retryAfter=Math.max(issue?.retryAfter??0,next.retryAfter,retryAfter(response.headers?.()["retry-after"]));
      issue=next;
    };
    remember(null);
    if(type==="document"||issue&&issue.reason!=="doudian_rate_limited")return;
    const check=response.json().then(remember,()=>{}).finally(()=>pending.delete(check));
    pending.add(check);
  });
  // A limit stays latched across popups, later successful responses and fast-disappearing notices.
  return async()=>{
    if(!pending.size)return stop(issue);
    let timer;
    try{
      await Promise.race([Promise.all([...pending]),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error("compass response pending")),15000);
      })]);
    }finally{clearTimeout(timer);stop(issue)}
  };
}

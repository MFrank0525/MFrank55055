// Read the existing browser responses only. A Compass business limit can
// arrive with HTTP 200, a blank body in the UI and no visible toast.
export function accessIssue(v,status){
  const msg=String(v?.msg??v?.message??v?.base_resp?.status_message??"");
  const codes=[status,v?.code,v?.status_code,v?.base_resp?.status_code].map(String);
  if(codes.includes("11001"))return {reason:"doudian_rate_limited",source:"compass-11001"};
  if(codes.includes("429")||/频繁|限流|频率|次数.*上限|请求过多|操作过快|访问受限|rate.?limit|too many requests/i.test(msg))
    return {reason:"doudian_rate_limited",source:status===429?"http-429":"compass-rate"};
  if(/验证|滑块|风控|安全检查|captcha/i.test(msg))return {reason:"doudian_verification_required",source:"compass-verification"};
  if(codes.includes("401")||/登录|登陆|扫码|login|未授权/i.test(msg))return {reason:"login required",source:"compass-login"};
}
function stop(issue){
  if(issue)throw Object.assign(Error(issue.reason),{source:issue.source});
}
export function checkResponse(v,status){
  stop(accessIssue(v,status));
  if(status!==200||!v||[v.code,v.status_code,v.base_resp?.status_code].some(x=>x!==undefined&&x!==0))
    throw Error("compass unavailable "+(Number.isSafeInteger(v?.code)?v.code:status));
}

export function watchCompassAccess(context){
  let issue;
  const pending=new Set();
  context.on("response",response=>{
    if(!/^https:\/\/compass\.jinritemai\.com\/compass_api\//.test(response.url())||
        !["fetch","xhr"].includes(response.request().resourceType()))return;
    const remember=payload=>{
      const next=accessIssue(payload,response.status());
      if(next&&(!issue||next.reason==="doudian_rate_limited"))issue=next;
    };
    remember(null);
    if(issue)return;
    const check=response.json().then(remember,()=>{}).finally(()=>pending.delete(check));
    pending.add(check);
  });
  // A limit stays latched across popups, later successful responses and fast-disappearing notices.
  return async()=>{
    stop(issue);
    if(!pending.size)return;
    let timer;
    try{
      await Promise.race([Promise.all([...pending]),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error("compass response pending")),15000);
      })]);
    }finally{clearTimeout(timer);stop(issue)}
  };
}

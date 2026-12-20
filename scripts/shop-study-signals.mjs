// Read the existing browser responses only. A Compass business limit can
// arrive with HTTP 200, a blank body in the UI and no visible toast.
const resultCodes=v=>[v?.code,v?.status_code,v?.base_resp?.status_code];
const severity={doudian_rate_limited:1,compass_permission_denied:2,"login required":3,doudian_verification_required:4};
export function accessIssue(v,status,after=0){
  // Only examine response metadata. A product name may itself mention a limit.
  const msg=[v?.msg,v?.message,v?.status_message,v?.base_resp?.status_message].filter(s=>typeof s==="string").join("\n");
  const codes=[status,...resultCodes(v)].map(String);
  if(/验证|滑块|风控|安全检查|captcha/i.test(msg))return {reason:"doudian_verification_required",source:"compass-verification"};
  if(codes.includes("401")||/登录|登陆|扫码|login/i.test(msg))return {reason:"login required",source:"compass-login"};
  if(codes.includes("403")||/无权|没有.{0,8}权限|暂无.{0,8}权限|权限不足|权限受限|未开通权限|访问受限|禁止访问|拒绝访问|permission denied|access denied|forbidden/i.test(msg))
    return {reason:"compass_permission_denied",source:"compass-permission"};
  if(/未授权/i.test(msg))return {reason:"login required",source:"compass-login"};
  // 11001 alone can mean an unavailable report. It is only a source label
  // once independent evidence of throttling is present.
  const throttle=/(?:操作|请求|访问|查询|刷新|调用|提交|点击)(?:过于|太|过|较)?频繁|频繁(?:操作|请求|访问|点击)|限流|频(?:率|次)(?:过高|太高|超出|超过|受限|限制)|次数(?:已)?(?:超过|达到|达|超出)(?:每日|当日|请求)?上限|请求过多|操作过快|rate[ _-]?limit|too many requests/i.test(msg);
  if(codes.includes("429")||throttle||status===503&&after>Date.now()){
    const source=codes.includes("11001")&&throttle?"compass-11001":status===429?"http-429":
      status===503?"http-retry-after":"compass-rate";
    const pause=msg.match(/(?:等待|请|暂停)?\s*(\d{1,6})\s*(秒|分钟|小时|天)(?:钟)?后/);
    const seconds=pause?Number(pause[1])*({秒:1,分钟:60,小时:3600,天:86400}[pause[2]]):0;
    return {reason:"doudian_rate_limited",source,retryAfter:Math.max(after,seconds?Date.now()+seconds*1000:0)};
  }
}
function stop(issue){
  if(issue)throw Object.assign(Error(issue.reason),{source:issue.source,scope:issue.scope,compass:true,retryAfter:issue.retryAfter});
}
export function checkResponse(v,status){
  stop(accessIssue(v,status));
  const codes=resultCodes(v);
  if(status!==200||!v||codes.some(x=>x!==undefined&&x!==0)){
    const code=codes.find(x=>/^[1-9]\d{0,8}$/.test(String(x)));
    throw Error("compass unavailable "+(code??status));
  }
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
    const status=response.status();
    if(![401,403,429,503].includes(status)&&(type==="document"||!url.startsWith("https://compass.jinritemai.com/compass_api/")))return;
    const after=retryAfter(response.headers?.()?.["retry-after"]);
    const remember=payload=>{
      const next=accessIssue(payload,status,after);
      if(!next||issue&&severity[issue.reason]>severity[next.reason])return;
      if(next.reason==="doudian_rate_limited")
        next.retryAfter=Math.max(issue?.retryAfter??0,next.retryAfter);
      // Store only a known endpoint category, never its path, query or payload.
      const u=new URL(url);
      next.scope=u.pathname==="/compass_api/shop/product/product/product_list"?
        (u.searchParams.get("content_type")==="4"?"product-card-list":"product-list"):"other-compass";
      issue=next;
    };
    remember(null);
    if(type==="document"||issue?.reason==="doudian_verification_required")return;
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

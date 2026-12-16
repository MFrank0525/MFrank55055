// A visible cue must survive removal of the title, product name and need label.
export const SCENE_SUPPORT_BRIEF =
  "商品是第一视觉焦点。场景只作陪衬，给前景留出连续、干净、低细节的空间。中远景只保留一个能说明需求的动作和一个环境线索。避免人脸特写、强烈光斑、密集道具与抢眼色块，不描述商品摆放或任何文字。";

const demandCues = [
  { task: /防晒|防紫外线/u, cue: /日光|阳光|日晒|太阳|烈日|强光|直射光|紫外线|晴天|晴朗/u,
    brief: "用日光直射、反射或明确的日晒边界说明防护时机，人物动作必须响应日晒，如压低帽檐、移入阴影、车辆已停稳后拉下遮阳板，不安排日光浴或夜景" },
  { task: /颈椎|颈部|颈肩/u, cue: /颈|低头|伏案|俯身|久坐|固定坐姿|长时间静坐|抬头|转头|仰头|伸展肩|肩背/u,
    brief: "拍出长时间低头、伏案、保持坐姿后自然抬头等颈肩相关动作，避免痛苦表情" },
  { task: /冻疮/u, cue: /寒|冷|霜|冰|雪|低温|凛冽|严冬/u,
    brief: "每条须明确寒冷或湿冷暴露，动作必须与该瞬间和手足部位一致。参考生活关系：寒风中等车将手缩进袖口、雪后回家在玄关脱下湿手套、清洗食材后用干巾包住沾了冷水的手、冬晨停稳的车内手掌朝向暖风口、雪山休息时拉高厚袜护脚踝、寒冷露台双手捧暖杯、结霜的帐篷前戴上保暖手套。每条只拍一个动作，不用普通干燥、鞋内看不见的脚趾或身体异常" },
  { task: /皲裂/u, cue: /寒|冬|冷|霜|雪|干燥|洗手|冷水|手套|暖气|风吹/u,
    brief: "拍出冬季寒风、接触冷水、摘下手套或室内干燥等手足护理时机。动作要回应诱因，例如用毛巾擦干湿手、指尖缩进袖口、双手朝向暖风口、两掌相搓取暖、拉高袜口护住脚踝。不要写病变或笼统的垂手姿势" }
] as const;

export function sceneDemandBrief(task: string): string {
  return demandCues.find(rule => rule.task.test(task))?.brief ??
    "拍出和当前任务直接相关的活动、使用部位或环境条件，单纯的时间地点不算需求";
}

export function assertSceneDemandCue(task: string, moment: string, environment: string, interaction: string): void {
  const shot = moment + environment + interaction;
  if(/(?:摆放|放置|放在|置于|手持|轻触|拿起|展示|涂抹).{0,12}(?:商品|产品|防晒霜|药膏)|(?:商品|产品).{0,6}(?:位于|摆放|放置|在身旁|放在|置于)/u.test(shot)){
    throw Error("场景中不得安排商品摆放或使用动作");
  }
  if (/驾车|开车|行驶|驾驶|方向盘/u.test(shot) && /闭目|闭眼|闭上双眼|合眼|睡着|打盹|打瞌睡/u.test(shot)) {
    throw new Error("驾驶场景禁止闭目或睡眠动作。");
  }
  if (/驾车|开车|驾驶座|驾驶位|方向盘|汽车行驶/u.test(shot) && !/已停稳|已停车|后停车|停车后|停稳后|已停靠|停放|停在|静止|尚未启动/u.test(shot)) {
    throw new Error("驾驶人场景仅选择车辆已停稳的时刻。");
  }
  if (/人脸特写|面部大特写|占满画面|铺满前景|人物占据画面中心|直视镜头|前景堆满/u.test(shot)) {
    throw new Error("场景抢占主体，保留低细节前景，将动作退到中远景。");
  }
  if (/(?:显见|可见|看见|肉眼看到|清晰呈现).{0,5}(?:气流|干燥空气|紫外线|湿度|温度)/u.test(shot)) {
    throw new Error("空气状态和紫外线不可直接看见，请用衣角、光影或人物动作间接表现。");
  }
  if (/遮阳板|方向盘|挡风玻璃/u.test(interaction) &&
      !/停稳|停车|车内|汽车|驾驶座|驾驶位|车窗|座舱/u.test(moment+environment)) {
    throw Error("车内动作与地点不匹配");
  }
  const rule = demandCues.find(item => item.task.test(task));
  if (rule && !rule.cue.test(shot)) throw new Error(`缺少可见购买动机：${rule.brief}`);
  if (/防晒|防紫外线/u.test(task) && /日光浴|夜晚|夜间|深夜|夜幕|夜景|夕阳|黄昏|车灯直射|灯光直射|直视太阳/u.test(shot)) {
    throw new Error("防晒场景应选择白天自然活动，不能鼓励暴晒。");
  }
  if (/建立联系|形成自然关系|满足需求|自然互动|形成生活化关系/u.test(interaction)) {
    throw new Error("请用可见动作或物件关系代替抽象互动。");
  }
}

export function sceneLessonPrompt(product:string,task:string,location:string){
  return [
    "只设计一个电商主图生活场景。商品为"+product+"，用户任务为"+task+"。",
    SCENE_SUPPORT_BRIEF,
    "从指定地点真实存在的环境和物件推导活动。商品需求必须可见，避免无关活动或照搬其他地点的动作。",
    /防晒|防紫外线/u.test(task)?"明确写出白天日光的来源、照射位置与避晒动作。":sceneDemandBrief(task)+"。",
    location==="vehicle"?"仅限车辆已停稳，写明车内环境。":"",
    "场景必须发生在"+location+"。只输出六字段JSON，严格依次填写，禁止改键名。",
    JSON.stringify({locationConcept:location,userNeed:task,consumerMoment:"可见的具体需求诱因",environment:"符合指定地点的环境和光线",mood:"四到八字氛围",interaction:"与诱因直接相关的自然动作"}),
    "前两项照填。后四项使用中文，每项4至32字。禁止画面文字、包装、使用商品、身体异常、对镜头摆拍和功效承诺。"
  ].join("\n");
}

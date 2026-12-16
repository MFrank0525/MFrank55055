// A visible cue must survive removal of the title, product name and need label.
export const SCENE_SUPPORT_BRIEF =
  "商品是第一视觉焦点。场景只作陪衬，给前景留出连续、干净、低细节的空间。中远景只保留一个能说明需求的动作和一个环境线索。避免人脸特写、强烈光斑、密集道具与抢眼色块，不描述商品摆放或任何文字。";

const demandCues = [
  { task: /防晒|防紫外线/u, cue: /日光|阳光|日晒|太阳|烈日|强光|直射光|紫外线|晴天|晴朗/u,
    brief: "用日光直射、反射或明确的日晒边界说明防护时机，不安排日光浴或夜景" },
  { task: /颈椎|颈部|颈肩/u, cue: /颈|低头|伏案|俯身|久坐|固定坐姿|长时间静坐|抬头|转头|仰头|伸展肩|肩背/u,
    brief: "拍出长时间低头、伏案、保持坐姿后自然抬头等颈肩相关动作，避免痛苦表情" },
  { task: /冻疮|皲裂/u, cue: /寒|冬|冷|霜|雪|干燥|洗手|冷水|手套|暖气|风吹/u,
    brief: "拍出冬季寒风、接触冷水、摘下手套或室内干燥等手足护理时机，不展示病变" }
] as const;

export function sceneDemandBrief(task: string): string {
  return demandCues.find(rule => rule.task.test(task))?.brief ??
    "拍出和当前任务直接相关的活动、使用部位或环境条件，单纯的时间地点不算需求";
}

export function assertSceneDemandCue(task: string, moment: string, environment: string, interaction: string): void {
  const shot = moment + environment + interaction;
  if (/驾车|开车|行驶|驾驶|方向盘/u.test(shot) && /闭目|闭眼|闭上双眼|合眼|睡着|打盹|打瞌睡/u.test(shot)) {
    throw new Error("驾驶场景禁止闭目或睡眠动作。");
  }
  if (/人脸特写|面部大特写|占满画面|铺满前景|人物占据画面中心|直视镜头|前景堆满/u.test(shot)) {
    throw new Error("场景抢占主体，保留低细节前景，将动作退到中远景。");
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

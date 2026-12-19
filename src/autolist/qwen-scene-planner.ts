import { advice } from "./shop-study-rules.js";
import { loadIndex, withSpecialist } from "./shop-study-store-action.js";
import { queueQuestion } from "./scene-web-queue.js";
import {adapterCandidates} from "./scene-release.js";
import { trialExample, type Trial } from "./scene-experience.js";
import { foreground } from "./scene-priority-action.js";
import { eligible, compete, ratePool, reviewPrompt, reviewSchema, type RatedScene } from "./scene-selection-rules.js";
import { loadRanker } from "./scene-training.js";
import { approvedCandidates, library, recall, saveCase, digest } from "./scene-learning.js";
import { assertSceneDemandCue, sceneDemandBrief, SCENE_SUPPORT_BRIEF } from "./scene-demand-rules.js";
import fs from "node:fs";
import path from "node:path";
import { sanitizeFileName } from "../utils/path-names.js";
import type { ScenePlanArtifact } from "./types.js";
import { digestMainImagePromptSource } from "./main-image-prompt-revision-rules.js";
import { formatSelectedMainImageCopyForPrompt } from "./selling-point-rules.js";
import type { FeishuProductRecord } from "../feishu/types.js";
import { getProductCategoryPlan } from "./product-category.js";
import { requireLocalOllamaHost } from "./local-ollama-rules.js";
import {
  SCENE_LOCATION_CONCEPTS,
  classifySceneLocationConcepts,
  isSceneLocationConcept,
  type SceneLocationConcept
} from "./scene-location-rules.js";

export const LOCAL_QWEN_SCENE_MODEL = "qwen3.6:35b-a3b";
export const LOCAL_QWEN_SCENE_PLANNER_VERSION = "local-qwen-need-matched-scenes-v17";

export interface FeishuPosterPromptBatchValidationError {
  recordId: string;
  rowNumber: number;
  userCognitionName: string;
  spu: string;
  requiredPromptCount: number;
  message: string;
}

export function validateFeishuPosterPromptBatch(records: FeishuProductRecord[]): {
  ok: boolean;
  errors: FeishuPosterPromptBatchValidationError[];
  summary: string;
} {
  const errors = records.flatMap((record, index) => {
    const parts = record.sellingPointText.replace(/。$/, "").split("，").filter(Boolean);
    const selectedSellingPoints = parts.slice(3, 8);
    const valid = parts.length === 10 && /^突出放大的有设计感的艺术字：.+/.test(parts[0]) &&
      /^尺寸略小一些的有设计感的艺术字：.+/.test(parts[1]) && parts[2] === "官方正品" &&
      new Set(selectedSellingPoints).size === 5 && parts[8] === "图示产品的使用步骤" && parts[9] === "突出产品使用部位";
    if (valid) return [];
    return [{
      recordId: record.recordId,
      rowNumber: index + 1,
      userCognitionName: record.userCognitionName,
      spu: record.spu,
      requiredPromptCount: getProductCategoryPlan(record.productCategory).promptCount,
      message: "产品卖点必须使用固定整段结构，并填入1个主图主标题、1个主图副标题和5个不同主图卖点。"
    }];
  });
  return {
    ok: errors.length === 0,
    errors,
    summary: errors.length
      ? `飞书主图候选词预检失败：${errors.map((error) => `cache item ${error.rowNumber} ${error.recordId}: ${error.message}`).join(" | ")}`
      : `飞书主图候选词预检通过：${records.length} record(s).`
  };
}

export interface QwenSceneRecord {
  locationConcept: SceneLocationConcept;
  userNeed: string;
  consumerMoment: string;
  environment: string;
  mood: string;
  interaction: string;
}

interface QwenSceneValidationOptions {
  disallowedExactUserNeeds?: string[];
}

const OUTDOOR_SCENE_PATTERN = /户外|沙滩|海边|海滩|登山|山林|山顶|公园|草坪|露营|野餐|露天|运动场|网球场|跑步道/u;
const INDOOR_SCENE_PATTERN = /室内|居家|家中|客厅|沙发|浴室|洗漱台|梳妆台|卧室|床头柜|办公室|工位|书房/u;
export const SCENE_LOCATION_CANONICAL_CUES: Record<SceneLocationConcept, string> = {
  beach: "海滩",
  mountain: "山林步道",
  "city-street": "城市街道",
  vehicle: "汽车内部",
  "park-camping": "公园草坪",
  sports: "运动场",
  office: "办公室",
  "home-care": "卧室",
  retail: "商场",
  "cafe-patio": "露天咖啡座",
  "kitchen-dining": "厨房",
  "travel-transit": "高铁车厢"
};

function normalizeNeedComparison(value: string): string {
  return value.replace(/[\s，。；：、,.!！?？“”‘’"']/gu, "").toLowerCase();
}

function extractPrimaryNeedSourceAnchors(approvedCopy: string): string[] {
  const anchors = approvedCopy
    .split("\n")
    .filter((line) => line.startsWith("主标题：") || line.startsWith("副标题："))
    .map((line) => line.replace(/^.+?：/u, "").trim())
    .map((value) => value
      .replace(/延草纲目|\bYCGM\b/giu, "")
      .replace(/官方正品|械字号|医用|无菌型?|器械级|医疗级|成分|技术/gu, "")
      .replace(/[\s，。；：、,.!！?？“”‘’"']+/gu, "")
      .trim())
    .filter(Boolean);
  return anchors.filter((value, index) => anchors.indexOf(value) === index);
}

const PRODUCT_FORM_SUFFIX_PATTERN = /(远红外)?(?:治疗)?(?:凝胶|膏体敷料|敷料|软膏|乳膏|乳液|喷雾|贴剂|贴|面膜|胶囊|片剂|口服液|粉剂|颗粒|霜|膏|液)$/u;
const USER_TASK_PATTERN = /(?:防晒|防紫外线|护理|润护|清洁|防护|修护|保湿|补水|舒缓|支撑|固定|监测|测量)$/u;

function extractBodySiteHint(approvedCopy: string): string {
  const coreSellingPoints = approvedCopy.split("\n")
    .find((line) => line.startsWith("核心卖点："))
    ?.replace(/^核心卖点：/u, "")
    .split("；") || [];
  const sites = coreSellingPoints.join("；").match(/手指脚趾关节|手足|面部|脸部|唇部|口腔|鼻腔|颈部|腰部|腿部|足部|脚部|手部|手指|脚趾|关节|皮肤/gu) || [];
  return sites.sort((a, b) => b.length - a.length)[0] || "";
}

function derivePrimaryNeedAnchors(approvedCopy: string): string[] {
  const sourceAnchors = extractPrimaryNeedSourceAnchors(approvedCopy);
  const bodySite = extractBodySiteHint(approvedCopy);
  const ingredients = approvedCopy.split("核心卖点：")[1]?.split("；") || [];
  const taskAnchors = sourceAnchors.filter((anchor) =>
    !/[+＋].+|^\d+(?:g|ml|片|支|克)/iu.test(anchor) &&
    !ingredients.some((item) => /成分|配方|原料/u.test(item) && item.includes(anchor))
  ).map((sourceAnchor) => {
    if (USER_TASK_PATTERN.test(sourceAnchor)) return sourceAnchor;
    const subject = sourceAnchor
      .replace(PRODUCT_FORM_SUFFIX_PATTERN, "")
      .replace(/远红外|理疗技术|技术/gu, "")
      .trim();
    if (!subject) return bodySite ? `${bodySite}日常护理` : "日常使用护理";
    if (USER_TASK_PATTERN.test(subject)) return subject;
    return bodySite
      ? `围绕${subject}相关的${bodySite}进行日常护理`
      : `围绕${subject}相关需求进行日常护理`;
  });
  return taskAnchors
    .filter((value) => !FORBIDDEN_SCENE_TERMS.some((term) => value.includes(term)))
    .filter((value, index, values) => values.indexOf(value) === index);
}

const FORBIDDEN_SCENE_TERMS = [
  "医院", "诊室", "医生", "护士", "患者", "术后", "治疗", "治愈", "疗效", "前后对比", "使用前", "使用后",
  "红肿", "泛红", "破损", "流血", "疼痛", "刺痛", "灼热", "发烫", "痛苦", "不适", "症状", "创口", "伤口",
  "痕迹", "疗愈",
  "瓶身", "瓶子", "罐体", "罐装", "软管", "管身", "盒装", "纸盒", "容器", "标签区域", "包装形态",
  "泵头", "按压", "外壁", "商品表面", "商品主体", "持握", "托住", "取用", "控制部件", "开盖", "旋盖", "倒出", "挤出", "喷出",
  "数据可视化", "数据界面", "操作界面", "仪表盘", "显示屏", "屏幕文字",
  "抵御细菌", "即时安抚", "医疗级", "医用级", "敏感肌", "特殊医疗护理", "经过验证", "专业护理手段", "协同作用", "持续连接", "标准配置", "证书", "奖状", "促销", "折扣",
  "儿童", "婴儿", "孕妇", "老人", "男性", "女性", "男士", "女士", "宝妈", "网红", "明星",
  "其他产品", "其他商品", "其他护理品", "其他药品", "可读文字", "广告牌", "标签文字"
] as const;

export function sceneSchema(task: string, locations: readonly SceneLocationConcept[]) {
  return {
    type: "object",
    properties: {
      scenes: {
        type: "array",
        minItems: 5,
        maxItems: 5,
        items: {
          type: "object",
          properties: {
            locationConcept: { type: "string", enum: locations },
            userNeed: { type: "string", enum: [task] },
            consumerMoment: { type: "string", minLength: 4, maxLength: 80 },
            environment: { type: "string", minLength: 4, maxLength: 80 },
            mood: { type: "string", minLength: 4, maxLength: 80 },
            interaction: { type: "string", minLength: 4, maxLength: 80 }
          },
          required: ["locationConcept", "userNeed", "consumerMoment", "environment", "mood", "interaction"],
          additionalProperties: false
        }
      }
    },
    required: ["scenes"],
    additionalProperties: false
  } as const;
}

function ensureTaskDir(runtimeDir: string, taskId: string): string {
  const taskDir = path.join(runtimeDir, "tasks", sanitizeFileName(taskId));
  fs.mkdirSync(taskDir, { recursive: true });
  return taskDir;
}

function normalizeSceneText(value: unknown): string {
  return String(value || "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/或[^，。；]+/gu, "")
    .trim();
}

function normalizeSceneField(value: unknown, label: string): string {
  const text = normalizeSceneText(value);
  if (!/\p{Script=Han}/u.test(text) || /[a-z]{5,}/iu.test(text)) {
    throw new Error(`Local Qwen scene field ${label} must use concise Chinese.`);
  }
  if (text.length < 4 || text.length > 80) {
    throw new Error(`Local Qwen scene field ${label} must contain 4-80 characters.`);
  }
  const forbidden = FORBIDDEN_SCENE_TERMS.find((term) => text.includes(term));
  if (forbidden) {
    throw new Error(`Local Qwen scene field ${label} crossed a visual boundary: ${forbidden}.`);
  }
  if (/主标题|副标题|卖点|海报文案|广告语|字样|排版|字体|二维码|商品摆放|产品摆放/u.test(text)) {
    throw new Error(`Local Qwen scene field ${label} must contain only a scene, without copy or layout.`);
  }
  if (label.endsWith(".userNeed") && /(官方正品|无菌|器械|成分|技术)/u.test(text)) {
    throw new Error(`Local Qwen scene field ${label} used a feature or credential as a user need: ${text}.`);
  }
  if (/手持(?:当前)?(?:商品|产品|包装)|(?:商品|产品|包装).{0,8}握在手中/u.test(text)) {
    throw new Error(`Local Qwen scene field ${label} guessed a product-holding action.`);
  }
  return text;
}

function resolveSceneTask(anchors: string[]): string {
  const primary = anchors[0];
  return primary.startsWith("围绕") ? primary : `日常生活中需要${primary}`;
}

export function planningTarget(record:FeishuProductRecord){
  const copy=formatSelectedMainImageCopyForPrompt(record.sellingPointText);
  const anchors=derivePrimaryNeedAnchors(copy);
  if(!anchors.length)throw Error("Missing approved task");
  return {record:record.recordId,product:record.userCognitionName?.trim()||record.genericName?.trim()||"",
    task:resolveSceneTask(anchors),revision:digestMainImagePromptSource(record.sellingPointText),version:LOCAL_QWEN_SCENE_PLANNER_VERSION};
}

export function buildLocalQwenScenePlannerPrompt(input: {
  sellingPointText: string;
  userCognitionName?: string;
  brandedGenericName?: string;
  genericName?: string;
}): string {
  const approvedCopy = formatSelectedMainImageCopyForPrompt(input.sellingPointText);
  const productName = input.userCognitionName?.trim() || input.brandedGenericName?.trim() || input.genericName?.trim();
  if (!approvedCopy || !productName) {
    throw new Error("Local Qwen scene planning requires approved Feishu copy and a current product name.");
  }
  const primaryNeedAnchors = derivePrimaryNeedAnchors(approvedCopy);
  if (primaryNeedAnchors.length === 0) {
    throw new Error("Local Qwen scene planning could not derive a visual-boundary-safe primary user task from approved Feishu copy.");
  }
  const primaryNeedAnchor = primaryNeedAnchors.join("；");
  return [
    `【本地场景规划契约 ${LOCAL_QWEN_SCENE_PLANNER_VERSION}】`,
    `当前商品：${productName}`,
    SCENE_SUPPORT_BRIEF,
    "只规划场景，文案与商品由下游独立处理。只描述一个静止瞬间，不写商品摆放、包装、画面文字、标识、排版、卖点或购买理由。",
    `主要用户任务锚点（不可被核心卖点替换）：${primaryNeedAnchor}`,
    "先从已审核产品文案中识别用户为什么会需要当前商品，再规划5个互不重复、真实可拍、能促成理解与购买的场景。每个场景只描述locationConcept、userNeed、consumerMoment、environment、mood、interaction六项。",
    `五个userNeed都必须直接重述上面的同一个主要用户任务锚点，固定为“${resolveSceneTask(primaryNeedAnchors)}”。不得原样复制商品名、主标题或副标题充当需求，不得退回商品名、主标题或副标题。防晒只选阳光暴露明确、需求强烈的白天场景，写明阳光来源，不安排日光浴。`,
    `购买动机检验：${sceneDemandBrief(resolveSceneTask(primaryNeedAnchors))}。假如换成另一类商品仍毫无违和感，重选。每一条都要把触发需求的可见线索写进consumerMoment或interaction，不要只写在userNeed或mood里。`,
    `地点词典：${Object.entries(SCENE_LOCATION_CANONICAL_CUES).map(([id, cue]) => id + "=" + cue).join("，")}。驾车禁止闭眼或分心，只用vehicle，travel-transit只用高铁、机场或酒店。不要写仪表盘、屏幕、痕迹。`,
    "除locationConcept外全用简体中文。除固定任务外每项用4到32字，句子完整。选真实的五个不同活动节点，让人一眼认出自己刚遇到的情境。每个镜头只拍同一时间同一处，卧室与浴室不可混用。",
    "consumerMoment写具体活动因何暂停或即将开始，environment写一处可辨识的现场细节与光源，interaction写能看出这个时刻的姿态或物件关系，mood写克制的情绪。五次不要重复同一姿势或只是把商品换个桌面。禁止空泛的‘自然互动、建立联系、满足需求’。",
    "官方正品、无菌型、器械等级、成分、技术和包装特点属于信任证据或产品特征，不得单独当成userNeed。不要把5条卖点机械改写成5个需求；允许多个场景服务同一个核心需求，只要消费时刻真实且不同。",
    "不得把创面相关卖点外推成术后、医院或患者场景，也不得从无菌、防晒、护理等词外推抵御细菌、治疗、即时安抚、医疗级认证或其他未逐字提供的效果。interaction只描述画面中可见的活动线索和环境关系，不写协同作用、持续连接、标准配置等抽象功效结论。",
    "不得描述或猜测包装形态、瓶管盒罐、容器、标签、颜色、规格、成分、适用人群、治疗结果、医院医生、前后对比、其他商品或任何新增文字。",
    "consumerMoment只回答何时、何地发生消费需求，不写商品接触动作、包装结构或身体异常；interaction写对环境变化的自然反应，禁止仅以垂手、悬停、端坐等无关姿态代替反应，不展示商品使用过程，不出现贴敷、涂抹、颈托、护具等器械，不描写商品放在哪里，商品位置交由构图决定，不写拿、握、托、按、挤、喷、开盖、取用等具体包装动作。",
    "人物、手部、使用部位、纯商品、步骤、材质原理、配色和光线都只是可选表现手段；只在能更准确解释当前userNeed和consumerMoment时使用，禁止为了凑固定模板强加。",
    "userNeed和consumerMoment使用积极的任务表达，不用红肿、疼痛、焦虑等身体异常或痛苦来制造需求；不得呈现伤口、治疗过程、使用前后对比或夸大结果。",
    "五个场景的时间、地点或互动方式必须形成有意义的差异；多个场景可以服务同一核心需求，但必须对应不同的真实消费时刻，而不是换背景重复摆拍。",
    "每个对象必须写出一个具体可拍地点，不能只写‘户外空间、公共场所、自然场景、生活空间’等泛化背景；每个对象的地点与动作必须属于同一消费时刻。五个对象使用五类不同地点，不得重复海边、公园露营、城市街道、车内、运动场、办公室、居家护理、商场、露台、餐厨或交通酒店等地点概念；室外环境不得搭配洗漱台、梳妆台等室内互动。",
    `为保证程序可审计，locationConcept只能从${SCENE_LOCATION_CONCEPTS.join("、")}中选择；五个对象必须选择五个不同类别。consumerMoment和environment必须明确描述并且只命中所选类别，不能包含第二个地点类别或使用二选一；不要使用吸烟区、普通广场、泛化户外空间等分类表之外的地点。`,
    "每个场景都必须通过时间、地点或自然使用关系直接体现当前商品用途，让人不看海报文字也能理解为什么此刻需要该商品；禁止输出可被任意护理品、药品或器械套用的通用场景。",
    "严格按JSON schema输出，不要解释。"
  ].join("\n");
}

export function validateRecords(
  value: unknown, options: QwenSceneValidationOptions, count: 1 | 5
): QwenSceneRecord[] {
  const scenes = (value as { scenes?: unknown[] } | null)?.scenes;
  if (!Array.isArray(scenes) || scenes.length !== count) {
    throw new Error(`Local Qwen must return exactly ${count} scene records, got ${Array.isArray(scenes) ? scenes.length : 0}.`);
  }
  const normalized = scenes.map((scene, index) => {
    const item = scene as Partial<QwenSceneRecord>;
    if (!item || Object.keys(item).length!==6 || Object.values(item).some(v=>typeof v!=="string")) {
      throw Error("Scene requires six text fields");
    }
    if (!isSceneLocationConcept(item.locationConcept)) {
      throw new Error(`Local Qwen scene ${index + 1} locationConcept is invalid: ${String(item.locationConcept || "missing")}.`);
    }
    return {
      locationConcept: item.locationConcept,
      userNeed: normalizeSceneField(item.userNeed, `${index + 1}.userNeed`),
      consumerMoment: normalizeSceneField(item.consumerMoment, `${index + 1}.consumerMoment`),
      environment: normalizeSceneField(item.environment, `${index + 1}.environment`),
      mood: normalizeSceneField(item.mood, `${index + 1}.mood`),
      interaction: normalizeSceneField(item.interaction, `${index + 1}.interaction`)
    };
  });
  const disallowedExactNeeds = new Set(
    (options.disallowedExactUserNeeds || []).map(normalizeNeedComparison).filter(Boolean)
  );
  normalized.forEach((scene, index) => {
    if (disallowedExactNeeds.has(normalizeNeedComparison(scene.userNeed))) {
      throw new Error(`Local Qwen scene ${index + 1} copied a product title instead of expressing a user job.`);
    }
    const shot = scene.consumerMoment + scene.environment + scene.interaction;
    if (/颈托|护具|拐杖|绷带|注射器|理疗仪/u.test(shot) || /握持|贴敷后|正在贴敷|涂抹动作/u.test(scene.interaction)) {
      throw new Error(`Local Qwen scene ${index + 1} must show the activity before use, without other equipment or package handling.`);
    }
    if (/卧室|床边|床头|床畔/u.test(shot) && /浴室|洗手台|淋浴|洗漱台/u.test(shot)) {
      throw new Error(`Local Qwen scene ${index + 1} mixes bedroom and bathroom in one shot.`);
    }
    if (OUTDOOR_SCENE_PATTERN.test(scene.environment) && INDOOR_SCENE_PATTERN.test(scene.interaction)) {
      throw new Error(`Local Qwen scene ${index + 1} mixes an outdoor environment with an indoor interaction.`);
    }
    if (INDOOR_SCENE_PATTERN.test(scene.environment) && OUTDOOR_SCENE_PATTERN.test(scene.interaction)) {
      throw new Error(`Local Qwen scene ${index + 1} mixes an indoor environment with an outdoor interaction.`);
    }
  });
  for (const key of ["consumerMoment", "environment", "interaction"] as const) {
    if (new Set(normalized.map((scene) => scene[key])).size !== count) {
      throw new Error(`Local Qwen scene records must use 5 distinct ${key} values.`);
    }
  }
  const usedLocationGroups = new Map<SceneLocationConcept, number>();
  normalized.forEach((scene, index) => {
    let sceneText = `${scene.consumerMoment}${scene.environment}${scene.interaction}`;
    let locationConcepts = classifySceneLocationConcepts(sceneText);
    if (locationConcepts.length === 0) {
      scene.environment = `${scene.environment.replace(/[。，]+$/u, "")}，${SCENE_LOCATION_CANONICAL_CUES[scene.locationConcept]}`;
      sceneText = `${scene.consumerMoment}${scene.environment}${scene.interaction}`;
      locationConcepts = classifySceneLocationConcepts(sceneText);
    }
    if (scene.locationConcept === "vehicle" && locationConcepts.includes("vehicle")) {
      locationConcepts = locationConcepts.filter((concept) => concept !== "city-street");
    }
    if (locationConcepts.length !== 1) {
      throw new Error(
        `Local Qwen scene ${index + 1} must use exactly one concrete location concept, got ${locationConcepts.join(",") || "none"}.`
      );
    }
    const locationConcept = locationConcepts[0];
    if (locationConcept !== scene.locationConcept) {
      throw new Error(
        `Local Qwen scene ${index + 1} locationConcept ${scene.locationConcept} does not match described ${locationConcept}.`
      );
    }
    const previous = usedLocationGroups.get(locationConcept);
    if (previous) {
      throw new Error(`Local Qwen scenes repeat the same ${locationConcept} location concept in scenes ${previous},${index + 1}.`);
    }
    usedLocationGroups.set(locationConcept, index + 1);
  });
  return normalized;
}

export function validateLocalQwenSceneRecords(value: unknown, options: QwenSceneValidationOptions = {}) {
  return validateRecords(value, options, 5);
}

export function buildBoundedSceneClauses(input: {
  scenes: QwenSceneRecord[];
  productName: string;
}): string[] {
  if (input.scenes.length !== 5 || !input.productName.trim()) {
    throw new Error("Bounded scene clauses require five validated scenes and the current product name.");
  }
  return input.scenes.map((scene) => [
    `地点类别：${scene.locationConcept}。`,
    `用户需求：${scene.userNeed}。`,
    `消费者时刻：${scene.consumerMoment}。`,
    `环境：${scene.environment}。`,
    `氛围：${scene.mood}。`,
    `互动关系：${scene.interaction}。`,
    "需求匹配：仅在中远景保留一个活动线索，前景留给商品。",
    `当前商品仅指${input.productName.trim()}；完整参考商品组必须原样、成组、最大且最清晰地位于前景，包装数量、文字、比例、颜色和标识只以参考图为准。`,
    "场景不得出现症状、伤口、医院医生、治疗结果、前后对比、其他商品、促销元素或任何额外可读文字。"
  ].join(""));
}

function simulatedSceneRecords(): QwenSceneRecord[] {
  return [
    { locationConcept: "city-street", userNeed: "在真实生活中满足当前商品的核心用途", consumerMoment: "晨间城市通勤前的准备", environment: "阳光明亮的城市商业街区", mood: "清新克制", interaction: "人物与商品形成自然关系" },
    { locationConcept: "home-care", userNeed: "在真实生活中满足当前商品的核心用途", consumerMoment: "午后居家日常使用", environment: "整洁的卧室梳妆台", mood: "自然松弛", interaction: "商品位于卧室日常使用区域" },
    { locationConcept: "park-camping", userNeed: "在真实生活中满足当前商品的核心用途", consumerMoment: "户外活动开始前的准备时刻", environment: "明亮开阔的公园草坪", mood: "积极可信", interaction: "商品与公园活动建立直接视觉联系" },
    { locationConcept: "office", userNeed: "在真实生活中满足当前商品的核心用途", consumerMoment: "工作间隙安排日常使用时", environment: "整洁有序的办公室工位", mood: "从容明确", interaction: "商品位于办公室需求发生的自然位置" },
    { locationConcept: "sports", userNeed: "在真实生活中满足当前商品的核心用途", consumerMoment: "周末运动间隙的使用时刻", environment: "阳光充足的网球场", mood: "轻松有序", interaction: "人物、商品与运动需求形成清楚关系" }
  ];
}

export async function callLocalQwen(options: {
  promptText: string;
  format: object;
  think: boolean;
  model: string;
  host: string;
  yieldSignal?: AbortSignal;
  timeoutMs: number;
}): Promise<{ payload: unknown; rawResponse: string; model: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  try {
    const host = requireLocalOllamaHost(options.host);
    const response = await fetch(`${host}/api/generate`, {
      method: "POST", redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: options.model,
        prompt: options.promptText,
        stream: false,
        think: options.think,
        format: options.format,
        options: { temperature: 0.35, top_p: 0.85, num_predict: options.think ? 8192 : 3072 }
      }),
      signal: options.yieldSignal ? AbortSignal.any([controller.signal, options.yieldSignal]) : controller.signal
    });
    const rawResponse = await response.text();
    if (!response.ok) {
      throw new Error(`Local Ollama scene planner failed with HTTP ${response.status}: ${rawResponse.slice(0, 500)}`);
    }
    const envelope = JSON.parse(rawResponse) as { response?: string; model?: string; done_reason?: string };
    if (envelope.model && envelope.model !== options.model) {
      throw new Error("Local Ollama scene planner returned an unexpected model.");
    }
    if (envelope.done_reason === "length") throw new SyntaxError("Incomplete model output");
    if (!envelope.response) {
      throw new Error("Local Ollama scene planner returned no response text.");
    }
    return { payload: JSON.parse(envelope.response), rawResponse: JSON.stringify({ model: envelope.model, response: envelope.response }), model: envelope.model || options.model };
  } finally {
    clearTimeout(timer);
  }
}

export async function generatePosterScenesWithLocalQwen(options:Parameters<typeof planScenes>[0]):Promise<ScenePlanArtifact>{
  if(options.simulateOnly) return planScenes(options);
  return foreground(options.learningRoot || library,()=>planScenes(options));
}

async function planScenes(options: {
  runtimeDir: string;
  taskId: string;
  batch?: string;
  record?: string;
  learningRoot?: string;
  webTeaching?: boolean;
  sellingPointText: string;
  userCognitionName?: string;
  brandedGenericName?: string;
  genericName?: string;
  promptCount: number;
  simulateOnly: boolean;
  model?: string;
  host?: string;
}): Promise<ScenePlanArtifact> {
  if (options.promptCount !== 5) {
    throw new Error(`Local Qwen scene planning requires exactly 5 prompts, got ${options.promptCount}.`);
  }
  const taskDir = ensureTaskDir(options.runtimeDir, options.taskId);
  const promptText = buildLocalQwenScenePlannerPrompt(options);
  const promptFile = path.join(taskDir, "qwen-scene-planner-prompt.txt");
  const rawFile = path.join(taskDir, "qwen-scene-raw.json");
  const extractedFile = path.join(taskDir, "qwen-scene-extracted.txt");
  const artifactFile = path.join(taskDir, "qwen-scene-plan.json");
  const productName = options.userCognitionName?.trim() || options.brandedGenericName?.trim() || options.genericName?.trim() || "";
  const approvedCopy = formatSelectedMainImageCopyForPrompt(options.sellingPointText);
  const sourceNeedAnchors = extractPrimaryNeedSourceAnchors(approvedCopy);
  const taskNeedAnchors = derivePrimaryNeedAnchors(approvedCopy);
  const disallowedExactUserNeeds = [productName, ...sourceNeedAnchors];
  const sellingPointDigest = digestMainImagePromptSource(options.sellingPointText);
  fs.writeFileSync(promptFile, `${promptText}\n`, "utf8");

  const model = options.model || process.env.AUTO_LISTING_SCENE_MODEL?.trim() || LOCAL_QWEN_SCENE_MODEL;
  let scenes: QwenSceneRecord[];
  let rawResponse: string;
  let resolvedModel = model;
  let caseId: string | undefined;
  if (options.simulateOnly) {
    scenes = validateLocalQwenSceneRecords({ scenes: simulatedSceneRecords() }, { disallowedExactUserNeeds });
    rawResponse = JSON.stringify({ simulated: true, model, scenes }, null, 2);
  } else {
    if (model !== LOCAL_QWEN_SCENE_MODEL) throw new Error("Unexpected local scene planner model");
    const task = resolveSceneTask(taskNeedAnchors);
    const root = options.learningRoot || library;
    let ranker = process.env.SCENE_RANKER_ID;
    let rank: ReturnType<typeof loadRanker>;
    try {rank=loadRanker(root, LOCAL_QWEN_SCENE_PLANNER_VERSION, ranker);}
    catch(error){ranker=undefined;console.warn("Using base ranking:",String(error));}
    const memory = recall(root, task, LOCAL_QWEN_SCENE_PLANNER_VERSION);
    const shopHint = root===library && !options.simulateOnly ? advice(withSpecialist(loadIndex(),productName),productName) : "";
    const call = (prompt: string, format: object, think: boolean) => callLocalQwen({
      promptText: prompt, format, think, model, host: requireLocalOllamaHost(options.host || process.env.OLLAMA_HOST),
      timeoutMs: 10 * 60_000
    });
    const attempts: object[] = [], rejected: string[] = [];
    const pool: Record<string, QwenSceneRecord> = {};
    const challengers:Record<string,{caseId:string;id:string;source:string}>={};
    const experience=trialExample(root,task,LOCAL_QWEN_SCENE_PLANNER_VERSION);
    const trial:Trial|undefined=experience?{caseId:experience.caseId,id:experience.id,ids:[]}:undefined;
    const directions = ["最常见、最容易认出的真实生活时刻", "容易被忽略但强相关的具体活动节点", "动作与环境有鲜明区别的自然瞬间"];
    let reviewed: RatedScene[] = [], selected: RatedScene[] = [];
    for (let round = 0; round < 5; round++) {
      const covered = new Set(reviewed.filter(eligible).map(r => r.scene.locationConcept));
      const missing = SCENE_LOCATION_CONCEPTS.filter(location => !covered.has(location));
      const locations = missing.length >= 5 ? missing : SCENE_LOCATION_CONCEPTS;
      const previous = Object.values(pool).map(s => s.consumerMoment);
      const request = [promptText, memory, round===2?shopHint:"", round===2?experience?.text:"", directions[round] || "纠错补选：优先补充缺少的地点和明显的购买动机。",
        "本轮仅从以下地点选择五个不同类别：" + locations.join("、"),
        "不要重复这些活动：" + JSON.stringify(previous),
        "互动必须是对环境诱因的自然反应，删除需求标签后，动作和环境仍要能解释购买时机。只写相机能拍到的细节，借衣角、光影等间接表现风和日照，禁止用肉眼看见气流或紫外线。不能只靠准备、希望、感受、期待等心理描述。车辆须已停稳，不能让驾驶人分心。每条都要符合：" + sceneDemandBrief(task),
        "前轮问题（不得按建议添加病变或使用过程）：" + JSON.stringify(rejected.slice(-4))].filter(Boolean).join("\n");
      try {
        const result = await call(request, sceneSchema(task, locations), round === 3);
        resolvedModel = result.model;
        attempts.push({ round, request, rawResponse: result.rawResponse });
        const values = (result.payload as {scenes: unknown[]}).scenes;
        if (!Array.isArray(values) || values.length !== 5) throw new Error("Expected five candidates");
        for (const value of values) {
          try {
            const [s] = validateRecords({scenes:[value]}, {disallowedExactUserNeeds}, 1);
            if (s.userNeed !== task) throw new Error("用户任务偏移");
            assertSceneDemandCue(task, s.consumerMoment, s.environment, s.interaction);
            if (Object.values(pool).some(o => o.consumerMoment === s.consumerMoment && o.interaction === s.interaction)) {
              throw new Error("重复活动与动作");
            }
            const id = "s" + (Object.keys(pool).length + 1);
            pool[id] = s;
            if(round===2 && trial)trial.ids.push(id);
          } catch (error) { rejected.push(error instanceof Error ? error.message : String(error)); }
        }
      } catch (error) {
        if (!(error instanceof SyntaxError) && !(error instanceof Error && error.message === "Expected five candidates")) throw error;
        rejected.push("JSON结构不完整");
      }
      if (round < 2) continue;
      if(round===2){
        const identity={record:options.record,task,product:productName,version:LOCAL_QWEN_SCENE_PLANNER_VERSION,revision:sellingPointDigest};
        const alternatives=[...approvedCandidates(root,identity),...adapterCandidates(root,identity)];
        for(const {scene,ref} of alternatives){
          try{
            const [s]=validateRecords({scenes:[scene]},{disallowedExactUserNeeds},1);
            assertSceneDemandCue(task,s.consumerMoment,s.environment,s.interaction);
            if(s.userNeed!==task || Object.values(pool).some(o=>o.consumerMoment===s.consumerMoment && o.interaction===s.interaction))continue;
            const id="s"+(Object.keys(pool).length+1);
            pool[id]=s;
            challengers[id]=ref;
          }catch{rejected.push("历史候选未通过当前场景规则");}
        }
      }
      const pending = Object.fromEntries(Object.entries(pool).filter(([id]) => !reviewed.some(r => r.id === id)));
      if (Object.keys(pending).length && Object.keys(pool).length >= 5) {
        const assess = async (items: Record<string,QwenSceneRecord>) => {
          const entries=Object.entries(items);
          if(trial||Object.keys(challengers).length)entries.sort((a,b)=>digest(JSON.stringify(a[1])).localeCompare(digest(JSON.stringify(b[1]))));
          const anonymous=Object.fromEntries(entries.map(([,scene],i)=>["s"+(i+1),scene]));
          const prompt = reviewPrompt(productName, task, anonymous);
          const result = await call(prompt, reviewSchema(Object.keys(anonymous)), false);
          attempts.push({ review: result.rawResponse, prompt });
          return ratePool(anonymous,result.payload).map((r,i)=>({...r,id:entries[i][0]}));
        };
        try {
          reviewed.push(...await assess(pending));
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          const entries = Object.entries(pending);
          for (let start = 0; start < entries.length; start += 5) {
            const group = Object.fromEntries(entries.slice(start, start + 5));
            reviewed.push(...await assess(group));
          }
        }
        selected = compete(reviewed,new Set([...Object.keys(challengers),...(trial?.ids??[])]),rank);
        if (selected.length === 5) break;
        rejected.push("缺少五个合格的不同地点。请补充有明确需求诱因和自然反应的场景，保留前景空间。");
      }
    }
    rawResponse = JSON.stringify({ model, attempts, rejected, reviewed }, null, 2);
    const evidence = {product:productName, task, version: LOCAL_QWEN_SCENE_PLANNER_VERSION,
      model, ranker, prompt:promptText, batch:options.batch, record:options.record, taskId:options.taskId,
      promptHash: selected.length === 5 ? digest(JSON.stringify(buildBoundedSceneClauses({
        scenes:selected.map(x => x.scene), productName
      }))) : "",
      revision:sellingPointDigest, trial, challengers, reviewed, selected:selected.map(x => x.id), rejected};
    try {
      caseId=saveCase(root,evidence);
      if(options.webTeaching && !options.simulateOnly && options.record && options.batch)
        queueQuestion(root,caseId);
    }
    catch(error){console.warn("Scene learning archive unavailable. Skipping training for this task.",String(error));}
    if (selected.length !== 5) {
      fs.writeFileSync(rawFile,rawResponse,"utf8");
      throw new Error(`No five distinct qualified scenes after review. Case ${caseId??"unarchived"}`);
    }
    scenes = validateLocalQwenSceneRecords({scenes:selected.map(r => r.scene)}, {disallowedExactUserNeeds});
  }
  const prompts = buildBoundedSceneClauses({ scenes, productName });
  fs.writeFileSync(rawFile, `${rawResponse}\n`, "utf8");
  fs.writeFileSync(extractedFile, `${prompts.join("\n")}\n`, "utf8");
  const generatedAt = new Date().toISOString();
  fs.writeFileSync(
    artifactFile,
    `${JSON.stringify({
      caseId,
      plannerModel: resolvedModel,
      plannerVersion: LOCAL_QWEN_SCENE_PLANNER_VERSION,
      sellingPointDigest,
      prompts,
      generatedAt,
      simulated: options.simulateOnly
    }, null, 2)}\n`,
    "utf8"
  );
  return {
    artifactFile,
    promptFile,
    rawFile,
    extractedFile,
    caseId,
    prompts,
    plannerModel: resolvedModel,
    plannerVersion: LOCAL_QWEN_SCENE_PLANNER_VERSION,
    sellingPointDigest,
    generatedAt,
    simulated: options.simulateOnly
  };
}

export function validateScenePlanArtifact(options: {
  prompts: string[];
  promptCount: number;
  plannerModel?: string;
  plannerVersion?: string;
  sellingPointDigest?: string;
  expectedSellingPointDigest: string;
}): string[] {
  if (options.plannerModel !== LOCAL_QWEN_SCENE_MODEL) {
    throw new Error(`Local Qwen scene-plan model must be ${LOCAL_QWEN_SCENE_MODEL}, got ${options.plannerModel || "missing"}.`);
  }
  if (options.plannerVersion !== LOCAL_QWEN_SCENE_PLANNER_VERSION) {
    throw new Error(`Local Qwen scene-plan version must be ${LOCAL_QWEN_SCENE_PLANNER_VERSION}, got ${options.plannerVersion || "missing"}.`);
  }
  if (options.sellingPointDigest !== options.expectedSellingPointDigest) {
    throw new Error("Local Qwen scene-plan lineage does not match the current Feishu selling-point revision.");
  }
  if (options.prompts.length !== options.promptCount || options.promptCount !== 5) {
    throw new Error(`Local Qwen scene plan must contain exactly 5 bounded clauses, got ${options.prompts.length}.`);
  }
  options.prompts.forEach((prompt, index) => {
    if (!prompt.includes("用户需求：") || !prompt.includes("需求匹配：") || !prompt.includes("完整参考商品组必须原样")) {
      throw new Error(`Local Qwen bounded scene clause ${index + 1} is incomplete or obsolete.`);
    }
    const semanticScene = prompt.split("当前商品仅指")[0] || prompt;
    const forbidden = FORBIDDEN_SCENE_TERMS.find((term) => semanticScene.includes(term));
    if (forbidden) {
      throw new Error(`Local Qwen bounded scene clause ${index + 1} contains forbidden content: ${forbidden}.`);
    }
  });
  return options.prompts;
}

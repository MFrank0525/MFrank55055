import {
  isSceneLocationConcept,
  type SceneLocationConcept
} from "./scene-location-rules.js";

export const MAIN_IMAGE_VISUAL_DIRECTION_VERSION = "need-matched-scene-first-shot-light-copy-v8";

// Each call is independent. Describe one photograph without referring to unseen alternatives.
const SHOTS = [
  "情境代入：平视中景，商品偏左，右后方保留辨认活动节点的关键线索，沿现场动线引向包装。",
  "选择理由：斜侧近景，商品偏右，正面朝镜头。左侧用场景中正在发生的一个动作细节呼应重点卖点，弱化其余背景。",
  "商品识别：中央产品英雄构图，略低视点，利用环境明暗交界勾出包装轮廓，背后留整块安静负空间，侧后方保留能辨认当前活动的小细节。",
  "生活细节：轻俯视近景，完整商品在下方偏心位置，现场材质与斜向阴影形成纵深，保留一处真实活动细节。"
] as const;

const LIGHT = [
  "顺着现场光源做大面积柔光过渡，保留细微质地",
  "侧光突出边缘，暗部有细节，正面柔和补光",
  "利用背景柔光分离轮廓，包装正面清晰无眩光",
  "用斜向光影分开远近层次，文字区亮度平稳",
  "控制反射，前景细节锐利，远景低饱和"
] as const;

const SCENE_PALETTE_DIRECTIONS: Record<SceneLocationConcept, string> = {
  beach: "背景主导色使用海水蓝、青绿与珊瑚红，保留明亮海滩感；包装原有暖金色不计入背景配色，暖金、米黄、橙棕不得成为大面积背景、底栏或标题牌。",
  mountain: "背景主导色使用高山蓝、岩灰与冷杉绿，保持高海拔的清透冷感；包装原有暖金色不计入背景配色，暖金、米黄、橙棕不得成为大面积背景、底栏或标题牌。",
  "city-street": "背景主导色使用城市青蓝、石墨灰与少量霓虹紫，保持晴日街道的现代感；包装原有暖金色不计入背景配色，暖金、米黄、橙棕不得成为大面积背景、底栏或标题牌。",
  vehicle: "背景主导色使用车内炭灰、冷调蓝与清洁白，阳光只用中性高光表达；包装原有暖金色不计入背景配色，暖金、米黄、橙棕不得成为大面积背景、底栏或标题牌。",
  "park-camping": "背景主导色使用公园草木绿、天空蓝与帐篷红，保持晴朗白天的自然户外层次；包装原有暖金色不计入背景配色，暖金、米黄、橙棕不得成为大面积背景、底栏或标题牌。",
  sports: "背景主导色使用运动场青绿、深海蓝与活力红，保持清爽运动感；包装原有暖金色不计入背景配色，暖金、米黄、橙棕不得成为大面积背景、底栏或标题牌。",
  office: "背景主导色使用办公空间冷灰、雾蓝与少量青绿，保持清洁有序；包装原有暖金色不计入背景配色，暖金、米黄、橙棕不得成为大面积背景、底栏或标题牌。",
  "home-care": "背景主导色使用居家灰粉、鼠尾草绿与柔和蓝，保持自然生活感；包装原有暖金色不计入背景配色，暖金、米黄、橙棕不得成为大面积背景、底栏或标题牌。",
  retail: "背景主导色使用零售空间冷白、深蓝与少量品牌红，保持明亮陈列感；包装原有暖金色不计入背景配色，暖金、米黄、橙棕不得成为大面积背景、底栏或标题牌。",
  "cafe-patio": "背景主导色使用露台青绿、天空蓝与陶土红，避免以咖啡棕统摄画面；包装原有暖金色不计入背景配色，暖金、米黄、橙棕不得成为大面积背景、底栏或标题牌。",
  "kitchen-dining": "背景主导色使用餐厨冷白、香草绿与瓷器蓝，保持洁净日常感；包装原有暖金色不计入背景配色，暖金、米黄、橙棕不得成为大面积背景、底栏或标题牌。",
  "travel-transit": "背景主导色使用交通空间钢蓝、冷灰与信号红，保持清晰出行感；包装原有暖金色不计入背景配色，暖金、米黄、橙棕不得成为大面积背景、底栏或标题牌。"
};

function resolveScenePaletteDirection(sceneText: string): string {
  const matches = [...sceneText.matchAll(/地点类别：([a-z-]+)/gu)].map((match) => match[1]);
  const uniqueConcepts = [...new Set(matches)];
  if (uniqueConcepts.length !== 1 || !isSceneLocationConcept(uniqueConcepts[0])) {
    throw new Error(
      `Main-image visual direction requires exactly one scene location concept; received ${uniqueConcepts.join(",") || "none"}.`
    );
  }
  return SCENE_PALETTE_DIRECTIONS[uniqueConcepts[0]];
}

const TYPOGRAPHY_SYSTEMS = [
  [
    "文字系统01：主标题采用宽体微切角，副标题用细线托底，卖点图标沿对角线分组。",
    "文字系统02：主标题采用紧凑方体，副标题用短色签，卖点图标左侧两级对齐。",
    "文字系统03：主标题采用高对比宋体，副标题用细长横牌，卖点图标沿单侧留白排列。",
    "文字系统04：主标题采用斜切粗体，副标题用窄楔形底，卖点图标顺着光影错落。",
  ],
  [
    "文字系统05：主标题采用柔和圆体，副标题用半透明弧带，卖点图标按疏密分组。",
    "文字系统06：主标题采用轻手写体，副标题用圆角短签，卖点图标贴近场景边缘。",
    "文字系统07：主标题采用圆角宽体，副标题用低饱和色面，卖点图标围绕留白转折。",
    "文字系统08：主标题采用现代衬线体，副标题用窄幅纸签，卖点图标按长短句错排。",
  ],
  [
    "文字系统09：主标题采用直线几何体，副标题用磨砂浅底，卖点图标用细线指向重点。",
    "文字系统10：主标题采用微窄等粗体，副标题用直角侧标，卖点图标沿一条基线分组。",
    "文字系统11：主标题采用方圆结合字形，副标题用浅色压印底，卖点图标按字号形成节奏。",
    "文字系统12：主标题采用横向舒展字形，副标题用简洁切角牌，卖点图标借场景斜线排布。",
  ],
  [
    "文字系统13：主标题采用精细粗细对比字形，副标题用窄幅底纹，卖点图标沿单侧形成杂志边注。",
    "文字系统14：主标题采用微浮雕实心字，副标题用柔光色面，卖点图标围绕重点形成疏密对比。",
    "文字系统15：主标题采用几何宽体字，副标题用L形细线，卖点图标在负空间内紧凑分组。",
    "文字系统16：主标题采用竖笔加重字形，副标题用半包围细框，卖点图标用留白区分主次。",
  ],
  [
    "文字系统17：主标题采用与当前场景协调的动势刷字，副标题用倾斜窄带，卖点图标沿缓弧排布。",
    "文字系统18：主标题采用前倾实心字，副标题用短弧下划线，卖点图标按动线分成两簇。",
    "文字系统19：主标题采用粗圆连贯字形，副标题用轻折角纸签，卖点图标沿包装轮廓外侧排列。",
    "文字系统20：主标题采用局部切面字形，副标题用单色折线，卖点图标沿纵深方向递进。",
  ],
] as const;

export function buildMainImageVisualDirectionContract(input: {
  roundIndex: number;
  variantIndex: number;
  hasFixedFrame: boolean;
  sceneText: string;
}): string {
  const validRound = Number.isInteger(input.roundIndex) && input.roundIndex >= 0 && input.roundIndex <= 4;
  const shot = SHOTS[input.variantIndex];
  const typography = TYPOGRAPHY_SYSTEMS[input.roundIndex]?.[input.variantIndex];
  if (!validRound || !Number.isInteger(input.variantIndex) || !shot || !typography) {
    throw new Error(`Main-image visual direction requires roundIndex 0-4 and variantIndex 0-3; received ${input.roundIndex}/${input.variantIndex}.`);
  }
  return [
    `【视觉方向契约 ${MAIN_IMAGE_VISUAL_DIRECTION_VERSION}】`,
    "商品优先：用一处看得见的活动线索说明购买时机，人物小于商品，避开包装轮廓，背景简洁。需求裁决：不为装饰改动场景，不虚构效果、人物或器械。",
    shot,
    `用光：${LIGHT[(input.roundIndex + 2 * input.variantIndex) % LIGHT.length]}。只突出一个强调色，包装原色不变。`,
    resolveScenePaletteDirection(input.sceneText),
    input.hasFixedFrame ? "主标题与副标题组成同一信息组，位于纵向14%–42%。" : "",
    typography,
    `信息层级：让主标题和副标题呼应当前活动的视觉动线，从已审核五条卖点中选最能回应此刻需求的一条靠近商品并突出；其余四条弱化但清晰。只用一种标题工艺，禁用徽章阵列、重复胶囊条和厚重特效。`
  ].filter(Boolean).join("\n");
}

export function buildMainImageProductionPrompt(input: {
  basePromptText: string;
  roundIndex: number;
  variantIndex: number;
  hasFixedFrame: boolean;
  frameContract?: string;
}): string {
  const contracts = [
    MAIN_IMAGE_FIXED_PROMPT_CONTRACT,
    input.basePromptText.trim(),
    buildMainImageVisualDirectionContract({
      roundIndex: input.roundIndex,
      variantIndex: input.variantIndex,
      hasFixedFrame: input.hasFixedFrame,
      sceneText: input.basePromptText
    }),
    input.hasFixedFrame ? input.frameContract?.trim() : "",
    MAIN_IMAGE_SQUARE_PROMPT_CONTRACT,
    MAIN_IMAGE_SINGLE_POSTER_PROMPT_CONTRACT
  ].filter(Boolean);
  return contracts.join("\n\n");
}

import { MAIN_IMAGE_SINGLE_POSTER_PROMPT_CONTRACT } from "./main-image-collage-action.js";
import {
  MAIN_IMAGE_FIXED_PROMPT_CONTRACT,
  MAIN_IMAGE_SQUARE_PROMPT_CONTRACT
} from "./main-image-prompt-contract.js";

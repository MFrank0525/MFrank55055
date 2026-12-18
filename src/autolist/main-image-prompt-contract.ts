import { formatSelectedMainImageCopyForPrompt } from "./selling-point-rules.js";

export const MAIN_IMAGE_PROMPT_CONTRACT_VERSION = "single-source-product-poster-v7";

export const MAIN_IMAGE_SQUARE_PROMPT_CONTRACT =
  "强制画幅约束：最终输出必须为严格的1:1正方形画布（宽度=高度）；不得输出3:4、4:3、2:3、3:2或其他非正方形画幅。完整商品与所有文字、装饰均须在正方形安全区内，不得依赖后续裁剪。";

export const MAIN_IMAGE_FIXED_PROMPT_CONTRACT = [
  `【固定生成契约 ${MAIN_IMAGE_PROMPT_CONTRACT_VERSION}】`,
  "任务：以唯一参考图制作一张移动端电商主图。缩成手机商品卡，第一眼认出商品，第二眼读主标题，再看懂此刻的需要和选择理由。",
  "产品锁定：原样保留整组商品的数量、比例、形状、结构、材质、颜色、图案、品牌和包装文字。正面清晰完整，边缘干净，与现场光源、接触阴影和透视一致，避免悬浮和抠图白边。",
  "文案锁定：只排印已审核主标题、副标题和五条卖点的原文，各出现一次。字段名、编号、场景描述和导演说明均不上画。禁止新增功效、认证、促销、参数或其他包装。",
  "主标题必须采用清晰可读的定制艺术字，笔画完整、高反差；副标题小一级，卖点再小一级。每条卖点配一个与内容直接相关的简洁图标，统一笔触。文字置于干净色面，留出字间距和呼吸空间。",
  "商品是唯一第一视觉焦点。整组包装完整占据前景，最大、最清晰，轮廓与背景明暗分离，局部对比最强。人物和环境退到中远景，降低饱和度、细节和反差，保留能认出需求的动作。互动关系中明确的动作必须可见，不能仅用风景或道具代替人物动作。未指定时不额外添加人物、手部、步骤图或道具。如有冲突，先移除装饰、弱化背景，绝不缩小或遮挡商品。"
].join("\n");

export function buildMainImageVariablePrompt(input: {
  sellingPointText: string;
  scenePromptText: string;
}): string {
  const sellingPointText = formatSelectedMainImageCopyForPrompt(input.sellingPointText);
  const scenePromptText = input.scenePromptText.trim();
  if (!sellingPointText || !scenePromptText) {
    throw new Error("Main-image variable prompt requires approved product copy and the current product scene.");
  }
  return [
    "【已审核产品文案｜随产品变化】",
    sellingPointText,
    "【当前轮产品场景｜随产品和轮次变化】",
    scenePromptText
  ].join("\n");
}

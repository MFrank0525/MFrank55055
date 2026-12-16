import path from "node:path";

export const DEFAULT_MAIN_IMAGE_FRAME_FILE = path.resolve(
  process.cwd(),
  "assets",
  "auto-listing",
  "default-main-image-frame-v2.png"
);

export const MAIN_IMAGE_FRAME_EXCLUDED_BRANDS = ["宝元堂", "久光小泽"] as const;
export const MAIN_IMAGE_FRAME_LAYOUT_VERSION = "full-bleed-visible-frame-guide-v6";

function normalizeBrand(value: string): string {
  return value.replace(/\s+/g, "").toLowerCase();
}

export function shouldApplyDefaultMainImageFrame(brand: string): boolean {
  const normalized = normalizeBrand(brand);
  if (!normalized) {
    throw new Error("Main image frame policy requires Feishu brand.");
  }
  return !MAIN_IMAGE_FRAME_EXCLUDED_BRANDS.some((excluded) => normalized.includes(normalizeBrand(excluded)));
}

export const MAIN_IMAGE_FRAME_SAFE_ZONE_PROMPT_CONTRACT = [
  "【品牌区】唯一参考图已经把当前白底商品、最终固定品牌框与临时浅蓝呼吸区占位合成。左上角横向0%–68%、纵向0%–13%为真实品牌框及其最小安全间距，固定框是不可移动、不可覆盖的已占用前景层，不得放大、延长、复制、仿制。浅蓝占位替换为连续低细节背景与自然光影，不得复制占位的颜色、形状或边界；文字、商品、人物和图形勿触碰此区。",
  "主标题任何笔画的顶边必须低于纵向14%；主标题与副标题整体只能放在纵向14%–42%，卖点排在下方。背景延伸至四边，不得缩成小图或加边框。贴框时不会缩放、裁切或移动生成结果。"
].join("");

import { readArt, isMainImageSceneAdherenceAccepted, type MainImageSceneAdherenceItem } from "./main-image-scene-adherence-rules.js";
import { requireSingleSceneLocationConcept } from "./scene-location-rules.js";

export const POSTER_RUBRIC = "poster-evidence-v1";
export const weights = { fidelity: 25, focus: 20, relevance: 20, photography: 15, copy: 10, diversity: 10 };
// A single photograph cannot establish set diversity. Never rescale missing evidence.
export function scorePoster(item: MainImageSceneAdherenceItem, diverse: boolean | null) {
  const art = readArt(item.art);
  const deductions: string[] = [];
  function credit(pass: boolean, points: number, reason: string) {
    if (pass === true) return points;
    deductions.push(reason);
    return 0;
  }
  const target = requireSingleSceneLocationConcept(item.scenePrompt, "Poster score");
  const components = {
    fidelity: credit(item.productMatchesReference, 20, "包装一致性待核实") + credit(item.productVisible, 5, "商品不完整或不清晰"),
    focus: credit(item.productDominant, 20, "商品没有成为第一视觉焦点"),
    relevance: credit(item.needMatch, 5, "需求不明确") + credit(item.environmentMatch, 5, "环境不符") +
      credit(item.observedLocationConcept === target, 5, "地点不符") + credit(item.interactionMatch, 5, "缺失对应动作"),
    photography: credit(art.naturalLight, 5, "光向或接触阴影异常") + credit(art.materialDetail, 5, "材质或边缘失真") +
      credit(art.restrainedDesign, 5, "装饰拥挤或留白不足"),
    copy: credit(item.copyIssues.length === 0, 6, "审核文字待核实") +
      credit(art.readableType && item.brandFrameClear && item.brandFrameBreathingRoom, 4, "字号层级或品牌留白不佳"),
    diversity: typeof diverse === "boolean" ? credit(diverse, 10, "组内重复或配色告警") : null
  };
  const total = components.diversity === null ? null : Object.values(components).reduce<number>((sum, v) => sum + (v ?? 0), 0);
  const eligible = total !== null && total >= 90 && art.readableType && components.photography >= 10 &&
    diverse === true && isMainImageSceneAdherenceAccepted(item);
  return { rubric: POSTER_RUBRIC, components, total, deductions, eligible };
}
export type PosterScore = ReturnType<typeof scorePoster>;

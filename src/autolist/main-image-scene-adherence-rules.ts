import type { ParsedMainImageCopy } from "./selling-point-rules.js";
import {
  SCENE_LOCATION_CONCEPTS,
  isSceneLocationConcept,
  requireSingleSceneLocationConcept,
  type SceneLocationConcept
} from "./scene-location-rules.js";

export const LOCAL_QWEN_VISION_MODEL = "qwen3-vl:8b-instruct";
export const MAIN_IMAGE_SCENE_ADHERENCE_GATE_VERSION = "local-qwen-vl-poster-score-v9";

export const artFields = ["naturalLight", "materialDetail", "restrainedDesign", "readableType"] as const;
export type ArtEvidence = Record<typeof artFields[number], boolean>;

export function readArt(value: unknown): ArtEvidence {
  const obj = value as Partial<ArtEvidence> | null;
  for (const key of artFields) {
    if (typeof obj?.[key] !== "boolean") throw new Error("Missing poster evidence for " + key);
  }
  return obj as ArtEvidence;
}

export interface MainImageSceneAdherenceItem {
  imageIndex: number;
  imageFile: string;
  scenePrompt: string;
  model: string;
  needMatch: boolean;
  environmentMatch: boolean;
  interactionMatch: boolean;
  observedInteraction: "human_action" | "activity_trace" | "none";
  productMatchesReference: boolean;
  observedCopy: ParsedMainImageCopy;
  art: ArtEvidence;
  copyIssues: string[];
  independentOcrLines?: string[];
  copyReview?: {
    model: string;
    original: ParsedMainImageCopy;
    transcript?: ParsedMainImageCopy;
    issues?: string[];
    accepted: boolean;
    error?: string;
  };
  productVisible: boolean;
  productDominant: boolean;
  brandFrameClear: boolean;
  brandFrameBreathingRoom: boolean;
  observedLocationConcept: SceneLocationConcept;
  observedScene: string;
  reasons: string[];
}

export interface MainImageSceneAdherenceReport {
  ok: boolean;
  gateVersion: string;
  model: string;
  items: MainImageSceneAdherenceItem[];
  failures?: Array<{imageIndex:number;issue:string}>;
}

// Read the poster independently. Never show approved wording to the transcriber.
export function comparePosterCopy(expected:ParsedMainImageCopy, observed:ParsedMainImageCopy):string[]{
  const normalize = (s: string) => s.normalize("NFKC").replace(/\s+/g, "");
  const issues:string[]=[];
  if(normalize(expected.headline)!==normalize(observed.headline))issues.push("主标题待核实");
  if(normalize(expected.subtitle)!==normalize(observed.subtitle))issues.push("副标题待核实");
  const actual=observed.sellingPoints.map(normalize);
  for(const point of expected.sellingPoints){
    const index=actual.indexOf(normalize(point));
    if(index<0)issues.push("未核实卖点："+point);
    else actual.splice(index,1);
  }
  if(actual.length)issues.push("疑似多出或重复的文案："+actual.join("；"));
  return issues;
}

export function validateMainImageSceneAdherencePayload(value: unknown, approved: ParsedMainImageCopy, scenePrompt: string): Omit<MainImageSceneAdherenceItem, "imageIndex" | "imageFile" | "scenePrompt" | "model"> {
  const item = value as Record<string, unknown> | null;
  if (!item) throw new Error("Local vision scene audit returned no JSON object.");
  for (const field of ["needMatch", "environmentMatch", "interactionMatch", "productVisible", "productDominant", "brandFrameClear", "brandFrameBreathingRoom"] as const) {
    if (typeof item[field] !== "boolean") {
      throw new Error(`Local vision scene audit field ${field} must be boolean.`);
    }
  }
  if (!isSceneLocationConcept(item.observedLocationConcept)) {
    throw new Error(
      `Local vision scene audit field observedLocationConcept must be one of ${SCENE_LOCATION_CONCEPTS.join(",")}.`
    );
  }
  const observedInteraction = item.observedInteraction;
  if (observedInteraction !== "human_action" && observedInteraction !== "activity_trace" && observedInteraction !== "none") {
    throw new Error("Missing observed activity evidence.");
  }
  const interaction = scenePrompt.match(/互动关系：([^。\n]+)/u)?.[1] ?? "";
  const requiresAction = !/可选|可不出现|无需人物|无人|不出现人物/u.test(interaction) &&
    /^(?:人物|用户|行人|男子|女子|顾客|乘客|驾驶员|运动者)|抬手|伸手|双手|手指|压低帽檐|拉下遮阳板|抬头|转头|搓手/u.test(interaction);
  const missingAction = observedInteraction === "none" || (requiresAction && observedInteraction !== "human_action");
  if(typeof item.productMatchesReference!=="boolean")throw Error("Missing reference comparison.");
  const observedCopy=item.observedCopy as ParsedMainImageCopy;
  if(typeof observedCopy?.headline!=="string" || typeof observedCopy.subtitle!=="string" ||
     !Array.isArray(observedCopy.sellingPoints) || !observedCopy.sellingPoints.every(p=>typeof p==="string"))
    throw Error("Invalid poster transcript.");
  const observedScene = String(item.observedScene || "").trim();
  const reasons = Array.isArray(item.reasons) ? item.reasons.map((entry) => String(entry).trim()).filter(Boolean) : [];
  if (!observedScene || reasons.length === 0) {
    throw new Error("Local vision scene audit must explain the observed scene and reasons.");
  }
  return {
    needMatch: item.needMatch as boolean,
    environmentMatch: item.environmentMatch as boolean,
    interactionMatch: item.interactionMatch === true && !missingAction,
    observedInteraction,
    productMatchesReference:item.productMatchesReference,
    observedCopy,
    art: readArt(item.art),
    copyIssues:comparePosterCopy(approved,observedCopy),
    productVisible: item.productVisible as boolean,
    productDominant: item.productDominant as boolean,
    brandFrameClear: item.brandFrameClear as boolean,
    brandFrameBreathingRoom: item.brandFrameBreathingRoom as boolean,
    observedLocationConcept: item.observedLocationConcept,
    observedScene,
    reasons: missingAction ? [...reasons, "未核实目标活动或必要的人物动作"] : reasons
  };
}

export function isMainImageSceneAdherenceAccepted(item: MainImageSceneAdherenceItem): boolean {
  const targetConcept = requireSingleSceneLocationConcept(
    item.scenePrompt,
    `Main image ${item.imageIndex} target scene`
  );
  return item.needMatch
    && item.environmentMatch
    && item.interactionMatch
    && item.productMatchesReference
    && Array.isArray(item.copyIssues) && item.copyIssues.length === 0
    && item.productDominant
    && item.productVisible
    && item.brandFrameClear
    && item.brandFrameBreathingRoom
    && item.observedLocationConcept === targetConcept;
}

export function assertMainImageSceneAdherenceReport(report: MainImageSceneAdherenceReport): MainImageSceneAdherenceReport {
  if (report.gateVersion !== MAIN_IMAGE_SCENE_ADHERENCE_GATE_VERSION || report.model !== LOCAL_QWEN_VISION_MODEL) {
    throw new Error("main_image_scene_adherence_rejected: local vision report version or model mismatch.");
  }
  if (!report.items.length || report.failures?.length || new Set(report.items.map(i=>i.imageIndex)).size!==report.items.length)
    throw Error("main_image_scene_adherence_rejected: incomplete or duplicate evidence.");
  const targetConceptOwners = new Map<SceneLocationConcept, string>();
  for (const item of report.items) {
    const targetConcept = requireSingleSceneLocationConcept(
      item.scenePrompt,
      `Main image ${item.imageIndex} target scene`
    );
    if (item.observedLocationConcept !== targetConcept) {
      throw new Error(
        `main_image_scene_adherence_rejected: image ${item.imageIndex} observed location ${item.observedLocationConcept} does not match target ${targetConcept}.`
      );
    }
    const owner = targetConceptOwners.get(targetConcept);
    if (owner && owner !== item.scenePrompt) {
      throw new Error(`main_image_scene_adherence_rejected: target scenes repeat ${targetConcept}.`);
    }
    targetConceptOwners.set(targetConcept, item.scenePrompt);
  }
  const rejected = report.items.filter((item) => !isMainImageSceneAdherenceAccepted(item));
  if (rejected.length > 0 || !report.ok) {
    throw new Error(
      `main_image_scene_adherence_rejected: images=${rejected.map((item) => item.imageIndex).join(",") || "unknown"}`
    );
  }
  return report;
}

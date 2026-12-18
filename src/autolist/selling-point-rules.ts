import crypto from "node:crypto";

export interface SelectedMainImageSellingPoints {
  headline: string;
  subtitle: string;
  sellingPoints: string[];
  sellingPointText: string;
}

const HEADLINE_PREFIX = "突出放大的有设计感的艺术字：";
const SUBTITLE_PREFIX = "尺寸略小一些的有设计感的艺术字：";
export const FIXED_AUTHENTICITY_COPY = "官方正品";
const FIXED_USAGE_COPY = "图示产品的使用步骤";
const FIXED_BODY_COPY = "突出产品使用部位";

export interface ParsedMainImageCopy {
  headline: string;
  subtitle: string;
  sellingPoints: string[];
}

export function formatSelectedMainImageCopy(input: ParsedMainImageCopy): string {
  return [
    `${HEADLINE_PREFIX}${input.headline}`,
    `${SUBTITLE_PREFIX}${input.subtitle}`,
    FIXED_AUTHENTICITY_COPY,
    ...input.sellingPoints,
    FIXED_USAGE_COPY,
    `${FIXED_BODY_COPY}。`
  ].join("，");
}

export function parseSelectedMainImageCopy(value: string): ParsedMainImageCopy {
  const parts = value.trim().replace(/。$/, "").split("，").map((part) => part.trim()).filter(Boolean);
  if (
    parts.length !== 10 ||
    !parts[0].startsWith(HEADLINE_PREFIX) ||
    !parts[1].startsWith(SUBTITLE_PREFIX) ||
    !parts[0].slice(HEADLINE_PREFIX.length).trim() ||
    !parts[1].slice(SUBTITLE_PREFIX.length).trim() ||
    parts[2] !== FIXED_AUTHENTICITY_COPY ||
    parts[8] !== FIXED_USAGE_COPY ||
    parts[9] !== FIXED_BODY_COPY ||
    new Set(parts.slice(3, 8)).size !== 5 ||
    parts.slice(3, 8).includes(FIXED_AUTHENTICITY_COPY)
  ) {
    throw new Error("Main-image copy does not match the immutable ten-part structure.");
  }
  return {
    headline: parts[0].slice(HEADLINE_PREFIX.length),
    subtitle: parts[1].slice(SUBTITLE_PREFIX.length),
    sellingPoints: parts.slice(3, 8)
  };
}

export function formatSelectedMainImageCopyForPrompt(value: string): string {
  const text=value.trim();
  if (!text.startsWith(HEADLINE_PREFIX)) return text;
  const {headline,subtitle,sellingPoints}=parseSelectedMainImageCopy(text);
  return [
    `主标题：${headline}`,
    `副标题：${subtitle}`,
    `核心卖点：${sellingPoints.join("；")}`
  ].join("\n");
}

export function parseMainImageCandidateText(value: string): string[] {
  const normalized = value.replace(/\r/g, "\n").trim();
  if (!normalized) return [];
  const parts = /\n/.test(normalized)
    ? normalized.split(/\n+/)
    : normalized
        .replace(/(^|[，,、；;|])\s*(?:\d+|[一二三四五六七八九十]+)\s*、(?=[^，,、；;|])/g, "$1")
        .split(/[，,、；;|]+/);
  return Array.from(new Set(parts
    // Only remove an actual list marker. The delimiter is mandatory so a
    // product specification such as "200ml大容量" or "60g/支" keeps its
    // leading number instead of being mistaken for an ordinal.
    .map((item) => item.replace(/^\s*(?:\d+|[一二三四五六七八九十]+)\s*(?:\.(?!\d)|[、)）:])\s*/, "").trim())
    .filter(Boolean)));
}

function randomIndex(length: number, randomInt: (max: number) => number): number {
  if (length <= 0) throw new Error("Candidate list must not be empty.");
  const index = randomInt(length);
  if (!Number.isInteger(index) || index < 0 || index >= length) {
    throw new Error(`Random candidate index out of range: ${index}/${length}`);
  }
  return index;
}

function takeRandomUnique(items: string[], count: number, randomInt: (max: number) => number): string[] {
  if (items.length < count) {
    throw new Error(`主图卖点字段至少需要${count}个不同候选内容，当前只有${items.length}个。`);
  }
  const pool = [...items];
  const selected: string[] = [];
  while (selected.length < count) {
    selected.push(pool.splice(randomIndex(pool.length, randomInt), 1)[0]);
  }
  return selected;
}

export function buildSelectedMainImageSellingPointText(input: {
  headlineCandidateText: string;
  subtitleCandidateText: string;
  sellingPointCandidateText: string;
  randomInt?: (max: number) => number;
}): string {
  const headlines = parseMainImageCandidateText(input.headlineCandidateText);
  const subtitles = parseMainImageCandidateText(input.subtitleCandidateText);
  const sellingPoints = parseMainImageCandidateText(input.sellingPointCandidateText).filter(item=>item!==FIXED_AUTHENTICITY_COPY);
  if (!headlines.length && !subtitles.length && !sellingPoints.length) return "";
  if (!headlines.length) throw new Error("主图主标题字段至少需要1个候选内容。");
  if (!subtitles.length) throw new Error("主图副标题字段至少需要1个候选内容。");
  const randomInt = input.randomInt || ((max: number) => crypto.randomInt(max));
  const headline = headlines[randomIndex(headlines.length, randomInt)];
  const subtitle = subtitles[randomIndex(subtitles.length, randomInt)];
  const selectedSellingPoints = takeRandomUnique(sellingPoints, 5, randomInt);
  return formatSelectedMainImageCopy({headline,subtitle,sellingPoints:selectedSellingPoints});
}

export function buildFeishuSellingPointText(input: {
  userCognitionName?: string;
  brandedGenericName?: string;
  sellingPointText: string;
}): string {
  return input.sellingPointText.trim();
}

import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { getPythonCommand, sanitizePythonRuntimeEnv } from "../utils/platform.js";

const execFileAsync = promisify(execFile);
const QUALITY_SCRIPT = path.join(process.cwd(), "src", "autolist", "main-image-visual-quality.py");

export const MAIN_IMAGE_VISUAL_QUALITY_GATE_VERSION = "main-image-visual-diversity-v2";

export interface MainImageVisualQualityReport {
  ok: boolean;
  gateVersion: string;
  expectedImageCount: number;
  actualImageCount: number;
  images: Array<{file:string}>;
  goldDominantCount: number;
  maxGoldDominantCount: number;
  issues: Array<{ code: string; [key: string]: unknown }>;
}

export async function inspectMainImageSetVisualQuality(options: {
  imageFiles: string[];
  reportFile: string;
  expectedImageCount: number;
  imagesPerRound: number;
}): Promise<MainImageVisualQualityReport> {
  const fresh=options.reportFile+"."+randomUUID()+".tmp";
  const args = [
    "-X", "utf8", QUALITY_SCRIPT,
    ...options.imageFiles.flatMap((file) => ["--input", file]),
    "--expected", String(options.expectedImageCount),
    "--images-per-round", String(options.imagesPerRound),
    "--report", fresh
  ];
  try {
    try {
      await execFileAsync(getPythonCommand(), args, {
        windowsHide: true, maxBuffer: 1024 * 1024 * 8,
        env: sanitizePythonRuntimeEnv({ ...process.env, PYTHONIOENCODING: "utf-8" })
      });
    } catch (error) {
      // Exit 2 with a fresh report is the inspector's documented advisory result.
      if ((error as {code?:number}).code!==2 || !fs.existsSync(fresh)) throw error;
    }
    const report=JSON.parse(fs.readFileSync(fresh,"utf8")) as MainImageVisualQualityReport;
    if (report.gateVersion!==MAIN_IMAGE_VISUAL_QUALITY_GATE_VERSION ||
        report.expectedImageCount!==options.expectedImageCount || !Array.isArray(report.issues) ||
        report.ok!==(report.issues.length===0)) throw Error("Invalid visual inspection report");
    fs.renameSync(fresh,options.reportFile);
    return report;
  } finally {fs.rmSync(fresh,{force:true});}
}

export async function assertMainImageSetVisualQuality(options: {
  imageFiles: string[];
  reportFile: string;
  expectedImageCount: number;
  imagesPerRound: number;
}): Promise<MainImageVisualQualityReport> {
  const report = await inspectMainImageSetVisualQuality(options);
  if (report.ok) return report;
  const codes = report.issues.map((issue) => issue.code).join(", ") || "unknown";
  throw new Error(
    `main_image_visual_quality_rejected: visual quality gate rejected the ${report.actualImageCount}-image set; issues=${codes}; evidence=${options.reportFile}`
  );
}

// Only penalize the shots or rounds explicitly identified by the current inspector.
export function diversityBySlot(report:MainImageVisualQualityReport|undefined,count:number){
  const unknown=Array<boolean|null>(count).fill(null);
  if(!report||report.gateVersion!==MAIN_IMAGE_VISUAL_QUALITY_GATE_VERSION||report.expectedImageCount!==count||
    report.actualImageCount!==count||report.images?.length!==count||report.ok!==(report.issues.length===0))return unknown;
  const index=new Map(report.images.map((item,i)=>[item.file,i]));
  if(index.size!==count)return unknown;
  const passed=Array<boolean|null>(count).fill(true);
  for(const issue of report.issues){
    if(issue.code==="round_palette_homogeneity"&&Array.isArray(issue.pairs)&&issue.pairs.length){
      for(const pair of issue.pairs)for(const round of [pair.leftRound,pair.rightRound]){
        if(!Number.isInteger(round)||round<1||round>count/4)return unknown;
        passed.fill(false,(round-1)*4,round*4);
      }
    }else{
      const files=issue.code==="near_duplicate_images"&&Array.isArray(issue.pairs)
        ?issue.pairs.flatMap(p=>[p.left,p.right]):issue.code==="warm_gold_overuse"?issue.files:null;
      if(!Array.isArray(files)||!files.length)return unknown;
      for(const file of files){
        const i=index.get(file);
        if(i===undefined)return unknown;
        passed[i]=false;
      }
    }
  }
  return passed;
}

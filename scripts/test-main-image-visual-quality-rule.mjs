import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  assertMainImageSetVisualQuality,
  inspectMainImageSetVisualQuality,
  MAIN_IMAGE_VISUAL_QUALITY_GATE_VERSION
} from "../dist/src/autolist/main-image-visual-quality-action.js";
import { getPythonCommand, sanitizePythonRuntimeEnv } from "../dist/src/utils/platform.js";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "main-image-visual-quality-"));
const fixtureScript = `
from PIL import Image, ImageDraw
from pathlib import Path
import sys
root=Path(sys.argv[1]); root.mkdir(parents=True, exist_ok=True)
mode=sys.argv[2]
colors=[(220,170,60),(225,175,65),(215,160,55),(230,180,70)] if mode=='gold' else [(45,120,210),(65,165,125),(120,80,190),(225,105,100),(70,175,185)]
for index in range(20):
    color=colors[0] if mode=='gold' else colors[index//4]
    image=Image.new('RGB',(800,800),(245,245,240)); draw=ImageDraw.Draw(image)
    draw.rectangle((0,0,800,800),fill=color)
    if mode=='gold':
        draw.rectangle((280,180,520,700),fill=(250,245,235))
    else:
        variant=index%4
        if variant==0:
            draw.rounded_rectangle((80,130,360,700),radius=30,fill=(245,245,240))
            draw.ellipse((430,220,700,490),fill=tuple(max(0,c-35) for c in color))
        elif variant==1:
            draw.ellipse((90,100,500,510),fill=(245,245,240))
            draw.rectangle((520,350,740,720),fill=tuple(max(0,c-35) for c in color))
        elif variant==2:
            draw.polygon([(40,700),(360,90),(760,650)],fill=(245,245,240))
            draw.rectangle((500,80,720,280),fill=tuple(max(0,c-35) for c in color))
        else:
            for stripe in range(0,800,100):
                draw.rectangle((stripe,0,stripe+45,800),fill=(245,245,240))
            draw.ellipse((240,240,560,560),fill=tuple(max(0,c-35) for c in color))
    if mode=='near' and index<4:
        image=Image.new('RGB',(800,800),(130,130,130))
        draw=ImageDraw.Draw(image)
        if index>=2:
            draw.rectangle((0,0,799,799),fill=colors[0])
            draw.rectangle((80,130,360,700),fill=(245,245,240))
        if index==3:
            draw.rectangle((125,180,155,210),fill=(30,30,30))
    image.save(root/f'image-{index+1:02}.png')
`;
function createSet(name, mode) {
  const dir = path.join(tempDir, name);
  execFileSync(getPythonCommand(), ["-c", fixtureScript, dir, mode], {
    env: sanitizePythonRuntimeEnv(process.env)
  });
  return fs.readdirSync(dir).sort().map((file) => path.join(dir, file));
}

const goldFiles = createSet("gold", "gold");
const goldReport = await inspectMainImageSetVisualQuality({
  imageFiles: goldFiles,
  reportFile: path.join(tempDir, "gold-report.json"),
  expectedImageCount: 20,
  imagesPerRound: 4
});
assert.equal(goldReport.gateVersion, MAIN_IMAGE_VISUAL_QUALITY_GATE_VERSION);
assert.equal(goldReport.ok, false);
assert.ok(goldReport.issues.some((issue) => issue.code === "warm_gold_overuse"));
await assert.rejects(() => assertMainImageSetVisualQuality({
  imageFiles: goldFiles,
  reportFile: path.join(tempDir, "gold-assert-report.json"),
  expectedImageCount: 20,
  imagesPerRound: 4
}), /main_image_visual_quality_rejected/);

const diverseFiles = createSet("diverse", "diverse");
const diverseReport = await assertMainImageSetVisualQuality({
  imageFiles: diverseFiles,
  reportFile: path.join(tempDir, "diverse-report.json"),
  expectedImageCount: 20,
  imagesPerRound: 4
});
assert.equal(diverseReport.ok, true);
const nearFiles = createSet("near","near").map(file=>fs.realpathSync(file));
const near = await inspectMainImageSetVisualQuality({
  imageFiles:nearFiles, reportFile:path.join(tempDir,"near.json"),expectedImageCount:20,imagesPerRound:4
});
const pairs=near.issues.find(i=>i.code==="near_duplicate_images").pairs;
assert.ok(pairs.some(p=>p.left===nearFiles[0] && p.right===nearFiles[1]));
assert.ok(pairs.some(p=>p.left===nearFiles[2] && p.right===nearFiles[3] && p.distance>0),JSON.stringify(pairs));
const invalid=path.join(tempDir,"invalid.png");
fs.writeFileSync(invalid,"invalid");
await assert.rejects(()=>inspectMainImageSetVisualQuality({
  imageFiles:[invalid,...diverseFiles.slice(1)],
  reportFile:path.join(tempDir,"diverse-report.json"),
  expectedImageCount:20,imagesPerRound:4
}));

const assetsSource = fs.readFileSync("src/autolist/main-image-assets.ts", "utf8");
assert.match(assetsSource, /promptTextByImageIndex: promptVariants/);
assert.match(assetsSource, /inspectMainImageSetVisualQuality/);
assert.ok(
  assetsSource.lastIndexOf("await inspectMainImageSetVisualQuality") < assetsSource.lastIndexOf("finalizeProductFolders(stagedFiles"),
  "Visual quality must be inspected before shop product folders are finalized."
);
assert.doesNotMatch(assetsSource, /await assertMainImageSetVisualQuality/);
assert.match(assetsSource, /visual quality advisory recorded without blocking delivery/);
const orchestratorSource = fs.readFileSync("src/autolist/orchestrator.ts", "utf8");
assert.match(orchestratorSource, /enforceVisualQuality: true/);

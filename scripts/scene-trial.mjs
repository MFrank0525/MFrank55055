import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generatePosterScenesWithLocalQwen } from "../dist/src/autolist/qwen-scene-planner.js";

const cache = JSON.parse(fs.readFileSync("data/feishu/products.json", "utf8"));
const ids = process.argv.slice(2);
const records = cache.records.filter(r => ids.length ? ids.includes(r.recordId) : false);
if (ids.length === 0 || records.length !== ids.length) throw Error("Specify one or more unique cached record IDs.");
const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "scene-trial-"));
console.log(runtimeDir);
for (const record of records) {
  try {
    const report = await generatePosterScenesWithLocalQwen({
      ...record, record: record.recordId, batch: cache.batchFingerprint, runtimeDir,
      taskId: "trial-" + record.recordId, promptCount: 5, simulateOnly: false
    });
    console.log(record.userCognitionName, report.caseId);
  } catch (e) {
    console.error(record.userCognitionName, e.message);
    process.exitCode = 1;
  }
}

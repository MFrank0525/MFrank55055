import assert from "node:assert/strict";
import { resolveArchivedControllerStatus, selectRefreshFailureStatus, refreshFailureSummary } from "../dist/src/autolist/listing-start-recovery.js";

const job = {
  startedAt: "2026-12-09T09:08:05Z", finishedAt: "2026-12-09T09:55:03Z",
  batchFingerprint: "batch-one", status: "completed"
};
const progress = { batchComplete: true, batchFingerprint: "batch-one", pendingRecordCount: 0 };
assert.equal(resolveArchivedControllerStatus(job, progress), "completed");
assert.equal(resolveArchivedControllerStatus(job, { ...progress, batchComplete: false }), undefined);
assert.equal(resolveArchivedControllerStatus(job, { ...progress, batchFingerprint: "batch-two" }), undefined);
assert.equal(resolveArchivedControllerStatus({ ...job, finishedAt: undefined }, progress), undefined);
assert.equal(resolveArchivedControllerStatus({ ...job, status: "running" }, progress), undefined);
assert.equal(resolveArchivedControllerStatus({ ...job, status: "failed" }, progress), "failed");

const summary = refreshFailureSummary("npm run build\n飞书预检失败：防晒（rec1）主图卖点当前只有4个。\n   at file:///path/secrets");
assert.match(summary, /防晒.*主图卖点.*只有4个/);
assert.doesNotMatch(summary, /npm|secrets|file:/);
assert.doesNotMatch(refreshFailureSummary("unexpected secret token=example"), /token|example/);
const failure = { at: "2026-12-18T12:30:42Z", summary };
const completed = { status: "completed", startedAt: job.startedAt, feishuProgress: progress };
const output = selectRefreshFailureStatus(completed, failure);
assert.equal(output.status, "failed");
assert.equal(output.feishuProgress, undefined);
assert.equal(output.summary, summary);
assert.equal(selectRefreshFailureStatus({ ...completed, status: "running" }, failure).status, "running");
assert.equal(selectRefreshFailureStatus({ ...completed, startedAt: "2026-12-18T13:00:00Z" }, failure).status, "completed");
assert.equal(selectRefreshFailureStatus(completed, undefined).status, "completed");
console.log("listing start failure recovery passed");

// Exercise the real assets CLI in a temporary checkout. No live API or model calls.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "listing-failed-refresh-"));
try {
  const config = JSON.parse(fs.readFileSync("input/feishu-bitable.config.example.json", "utf8"));
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
    fieldMap: config.fieldMap, appToken: "fixture", tableId: "fixture"
  }));
  const cache = path.join(dir, "data/feishu/products.json");
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  const before = '{"fixture":"existing batch must remain byte-for-byte identical"}';
  fs.writeFileSync(cache, before);
  const cli = new URL("../dist/src/cli/feishu-bitable.js", import.meta.url).href;
  for (const [points, expected] of [["甲，乙，丙，丁", /测试商品.*rec1.*主图卖点.*当前4条/],
    ["甲，乙，丙，丁，戊", /rec1.*缺少/]]) {
    const script = `
      globalThis.fetch = async url => {
        const items = url.includes("/fields?")
          ? ${JSON.stringify(Object.values(config.fieldMap))}.map(field_name => ({ field_name }))
          : [{ record_id:"rec1", fields:{
            用户认知名:"测试商品", 主图主标题:"标题", 主图副标题:"副标题",
            产品类目:"医疗器械", 主图卖点:${JSON.stringify(points)}
          }}];
        if (!url.includes("/fields?") && !url.includes("/records/search?")) throw Error("Unexpected download");
        return Response.json({ code:0, data:{ items } });
      };
      process.argv = ["node", "fixture", "--mode", "assets", "--config", "config.json"];
      await import(${JSON.stringify(cli)});
    `;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: dir, env: { FEISHU_TENANT_ACCESS_TOKEN: "fixture" }, encoding: "utf8", timeout: 15_000
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, expected);
    assert.doesNotMatch(result.stderr, /at file:|Unexpected download/);
    assert.equal(fs.readFileSync(cache, "utf8"), before);
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log("failed refresh preserves locked cache passed");
import { readLatestTaskProgressEvent } from "../dist/src/autolist/progress-events.js";
const eventDir = fs.mkdtempSync(path.join(os.tmpdir(),"listing-progress-"));
try {
  const eventsFile = path.join(eventDir,"events.ndjson");
  const add = (step, taskId) => fs.appendFileSync(eventsFile,JSON.stringify({
    step,taskId,level:"info",timestamp:new Date().toISOString(),message:step
  })+"\n");
  add("main_images_generated","image-001");
  add("run_started");
  assert.equal(readLatestTaskProgressEvent(eventsFile,"image-001")?.step,"run_started");
  add("preflight");
  assert.equal(readLatestTaskProgressEvent(eventsFile,"image-001")?.step,"preflight");
  add("task_started","image-001");
  assert.equal(readLatestTaskProgressEvent(eventsFile,"image-001")?.step,"task_started");
} finally {
  fs.rmSync(eventDir,{recursive:true,force:true});
}

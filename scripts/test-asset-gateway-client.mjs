import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { generateProductImagesWithAssetGateway } from "../dist/src/autolist/asset-gateway-client.js";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const requests = [];
const server = http.createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
  request.on("end", () => {
    requests.push({ url: request.url, key: request.headers["x-api-key"], body: Buffer.concat(chunks).toString("utf8") });
    if (request.url === "/v1/jobs" && request.method === "POST") return response.end(JSON.stringify({ id: "image-job-1" }));
    if (request.url === "/v1/jobs/image-job-1") return response.end(JSON.stringify({ status: "succeeded" }));
    if (request.url === "/v1/jobs/image-job-1/results") return response.end(JSON.stringify({ files: [{ url: "/files/result.png" }] }));
    if (request.url === "/files/result.png") { response.setHeader("content-type", "image/png"); return response.end(png); }
    response.statusCode = 404; response.end(JSON.stringify({ error: "not found" }));
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
try {
  const address = server.address();
  process.env.ASSET_GATEWAY_URL = `http://127.0.0.1:${address.port}`;
  process.env.ASSET_GATEWAY_KEY = "test-key";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asset-gateway-image-test-"));
  const config = path.join(dir, "config.json");
  const reference = path.join(dir, "reference.png");
  fs.writeFileSync(config, JSON.stringify({ provider: "asset-gateway", profile: "fast", width: 768, height: 768, pollIntervalMs: 1, maxPollMs: 1000 }));
  fs.writeFileSync(reference, png);
  const results = await generateProductImagesWithAssetGateway({ configFile: config, promptText: "柔和自然光", sourceImagePath: reference, downloadDir: path.join(dir, "output"), requestedImageIndexes: [1] });
  assert.equal(results.length, 1);
  assert.equal(fs.readFileSync(results[0].file).compare(png), 0);
  assert.ok(requests.every((item) => item.key === "test-key"));
  assert.match(requests[0].body, /image_to_image/);
  assert.match(requests[0].body, /name="reference"/);
  assert.match(requests[0].body, /"mode":"product"/);
  console.log("asset gateway image client passed");
} finally {
  await new Promise((resolve) => server.close(resolve));
}

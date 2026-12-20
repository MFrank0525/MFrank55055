import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  assertDoudianAccess, assertDoudianWorkspace, presentDoudianLogin, watchDoudianAccess
} from "../dist/src/browser/doudian-access-action.js";

// No browser, network, credentials, or actual window activation.
function fixture(show) {
  const context = new EventEmitter();
  const page = body => ({
    context: () => context, url: () => "https://fxg.jinritemai.com/fixture",
    isClosed: () => false, evaluate: async () => ({body,notice:""})
  });
  const first = page("商品管理"), second = page("请完成安全验证");
  context.pages = () => [first,second];
  watchDoudianAccess(context,show);
  return {context,first,second};
}
{
  const calls = [];
  const {context,first,second} = fixture(async page => {
    await Promise.resolve();
    calls.push(page);
    throw Error("display unavailable");
  });
  await assertDoudianAccess(first);
  assert.deepEqual(calls,[]);
  await assert.rejects(assertDoudianWorkspace(context),/doudian_verification_required/);
  await assert.rejects(assertDoudianAccess(first),/doudian_verification_required/);
  assert.deepEqual(calls,[second]);
}
for (const detached of [false,true]) {
  const calls = [];
  const {context,first,second} = fixture(async page => calls.push(page));
  context.emit("response",{
    url: () => "https://fxg.jinritemai.com/api", status: () => 429,
    request: () => ({resourceType: () => "xhr"}),
    frame: () => { if(detached)throw Error("no frame"); return {page: () => second}; }
  });
  await assert.rejects(assertDoudianAccess(first),/doudian_rate_limited/);
  await assert.rejects(assertDoudianWorkspace(context),/doudian_rate_limited/);
  assert.deepEqual(calls,detached?[]:[second]);
}
{
  const calls = [];
  const {first,second} = fixture(async page => calls.push(page));
  await presentDoudianLogin(first);
  await presentDoudianLogin(first);
  await assert.rejects(assertDoudianAccess(second),/doudian_verification_required/);
  assert.deepEqual(calls,[first,second]);
  await presentDoudianLogin(fixture().first);
}
console.log("Doudian production prompt ownership, hold and presentation deduplication passed");

import assert from "node:assert/strict";
import {presentPage} from "../dist/src/browser/present-platform-page.js";
const actions=[];
let route="https://chat.deepseek.com/a/chat/s/fixture",focus=true;
const stub={url:()=>route,isClosed:()=>false,
  bringToFront:async()=>actions.push("front"),
  context:()=>({newCDPSession:async()=>({
    send:async(name,payload)=>{
      actions.push(name);
      if(name==="Browser.getWindowForTarget")return {windowId:7,bounds:{windowState:"minimized"}};
      assert.deepEqual(payload,{windowId:7,bounds:{windowState:"normal"}});
    },detach:async()=>actions.push("detach")
  })}),
  evaluate:async()=>focus};
const clock={wait:async n=>{assert.ok(n>=3000&&n<=5000);actions.push("wait")},
  activate:async(page,pid)=>{assert.equal(page,stub);assert.equal(pid,834);actions.push("activate");return true}};
const show=(extra={},ops=clock)=>presentPage(stub,{pid:834,...extra},ops);
assert.equal((await show()).shown,true);
assert.deepEqual(actions,["wait","Browser.getWindowForTarget","Browser.setWindowBounds","detach","front","activate"]);
actions.length=0;
assert.equal((await show({signal:AbortSignal.abort()})).shown,false);
assert.equal(actions.length,0);
assert.equal((await show({},{...clock,wait:async()=>{route+="x"}})).shown,false);
assert.deepEqual(actions,[]);
focus=false;
assert.equal((await show()).shown,false);
stub.bringToFront=async()=>{throw Error("private URL")};
const failure=await show();
assert.ok(!failure.shown&&!JSON.stringify(failure).includes("private"));
console.log("Platform prompt foreground, minimized windows, stale pages and focus checks passed");

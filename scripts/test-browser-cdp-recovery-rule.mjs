import assert from "node:assert/strict";
import fs from "node:fs";

const launchSource = fs.readFileSync("src/browser/launch.ts", "utf8");

assert.match(
  launchSource,
  /const DEBUG_ENDPOINT_REQUEST_TIMEOUT_MS = \d+/,
  "CDP debug endpoint probes must have an explicit hard timeout"
);
assert.match(
  launchSource,
  /fetch\([^;]+signal: AbortSignal\.timeout\(DEBUG_ENDPOINT_REQUEST_TIMEOUT_MS\)/s,
  "CDP debug endpoint fetches must abort instead of hanging indefinitely"
);
assert.match(
  launchSource,
  /chromium\.connectOverCDP\([^;]+timeout: CDP_CONNECT_TIMEOUT_MS/s,
  "Playwright CDP connections must have an explicit hard timeout"
);
assert.match(
  launchSource,
  /const CDP_DISCONNECT_TIMEOUT_MS = \d+/,
  "Playwright CDP disconnection must have an explicit hard timeout"
);
assert.match(
  launchSource,
  /disconnectAutomationBrowserConnections[\s\S]*Promise\.race\([\s\S]*CDP_DISCONNECT_TIMEOUT_MS/,
  "A stalled CDP disconnect must not hold the browser-profile lease or login recovery loop forever"
);

assert.match(
  launchSource,
  /async function connectBrowserWithRecovery/,
  "launchPersistentBrowser must connect through a recovery wrapper"
);

const { matchesBrowserOwner, reuseOrRetire } = await import("../dist/src/browser/launch.js");
const profile="/Users/test user/project/data/browser-profile";
const command=`Google Chrome --user-data-dir=${profile} --remote-debugging-port=9333 --remote-debugging-address=127.0.0.1 about:blank`;
assert.equal(matchesBrowserOwner(command,profile,9333),true);
for (const other of [
  command.replace(profile,profile+"-fallback"),command.replace("9333","93330"),
  command+" --type=renderer",command+" --remote-debugging-port=9333",
  command+" --user-data-dir=/other",command.replace("127.0.0.1","0.0.0.0"),
  command+" --remote-debugging-address=0.0.0.0"
])assert.equal(matchesBrowserOwner(other,profile,9333),false);
assert.match(launchSource,/REMOTE_DEBUGGING_PORTS = \[9333, 9444, 9555, 9666\]/);
assert.match(launchSource,/spawnSync\(lsof,[^;]*-sTCP:LISTEN/);
assert.match(launchSource,/pids.length === 1 && ownsBrowser/);
assert.match(launchSource,/excludedPorts.has\(port\) \|\| listenerPids\(port\).length/);
assert.match(launchSource,/pid <= 1 \|\| verifiedListener\(userDataDir, port\) !== pid[^;]*;\s*process.kill\(pid, "SIGTERM"\)/);
assert.doesNotMatch(launchSource,/killRemoteDebuggingBrowserProcesses|process.kill\(child.pid/);

let attempts=0,retired=0;
const actions={
  attach:async()=>{attempts++;throw Error("attach-timeout");},
  probe:async()=>"responsive", stillOwned:()=>true,
  retire:async()=>{retired++;}, wait:async()=>{}
};
assert.equal(await reuseOrRetire({...actions,attach:async()=>attempts? "reused":actions.attach()}),"reused");
assert.equal(attempts,1);
await assert.rejects(reuseOrRetire(actions),/browser-responsive/);
await assert.rejects(reuseOrRetire({...actions,stillOwned:()=>false}),/attach-timeout/);
await assert.rejects(reuseOrRetire({...actions,probe:async()=>{throw Error("invalid-endpoint");}}),/invalid-endpoint/);
let probes=0;
assert.equal(await reuseOrRetire({...actions,probe:async()=>++probes===2?"back":undefined,
  attach:async()=>probes===2?"late-recovery":actions.attach()}),"late-recovery");
let ownershipChecks=0;
const dead={...actions,probe:async()=>undefined};
await assert.rejects(reuseOrRetire({...dead,stillOwned:()=>++ownershipChecks<3}),/owner-changed/);
assert.equal(retired,0);
assert.equal(await reuseOrRetire(dead),undefined);
assert.equal(retired,1);

assert.match(
  launchSource,
  /installPlaywrightDialogRaceGuard/,
  "Reusable browser launch must install the Playwright dialog race guard"
);
assert.match(
  launchSource,
  /Page\\.handleJavaScriptDialog\\\): No dialog is showing/,
  "Playwright dialog race guard must be limited to the no-dialog-showing protocol race"
);
assert.match(
  launchSource,
  /throw reason instanceof Error/,
  "Playwright dialog race guard must rethrow unrelated unhandled rejections"
);

console.log("browser cdp recovery rule passed");

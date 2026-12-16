import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {fileURLToPath} from "node:url";
import {execFileSync,spawnSync} from "node:child_process";

if(process.platform!=="darwin")throw Error("Requires macOS launchd");
const root=fileURLToPath(new URL("../",import.meta.url));
const label="com.mfrank.doudian-scene-learning";
const domain="gui/"+process.getuid();
const plist=path.join(os.homedir(),"Library","LaunchAgents",label+".plist");
const escape=s=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
const loaded=spawnSync("launchctl",["print",domain+"/"+label],{stdio:"ignore"}).status===0;
if(process.argv[2]==="stop"){
  if(loaded)execFileSync("launchctl",["bootout",domain+"/"+label]);
  fs.rmSync(plist,{force:true});
}else{
  const spec=`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array><string>${escape(process.execPath)}</string><string>scripts/scene-worker.mjs</string></array>
<key>WorkingDirectory</key><string>${escape(root)}</string>
<key>StartInterval</key><integer>60</integer>
<key>ProcessType</key><string>Background</string>
<key>RunAtLoad</key><true/>
</dict></plist>\n`;
  fs.mkdirSync(path.dirname(plist),{recursive:true});
  if(!loaded || fs.readFileSync(plist,"utf8")!==spec){
    fs.writeFileSync(plist,spec,{mode:0o600});
    execFileSync("plutil",["-lint",plist]);
    if(loaded)execFileSync("launchctl",["bootout",domain+"/"+label]);
    execFileSync("launchctl",["bootstrap",domain,plist]);
  }
  execFileSync("launchctl",["print",domain+"/"+label]);
  console.log("Enabled",label);
}

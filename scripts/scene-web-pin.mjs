import {waitForAnalysis} from "../dist/src/browser/analysis-pace.js";
import fs from "node:fs";
import {library} from "../dist/src/autolist/scene-learning.js";
import {withTab,conversation,inspect} from "./scene-web-browser.mjs";
const {url}=JSON.parse(fs.readFileSync(library+"/web-teacher/topic.json","utf8"));
if(!conversation(url))throw Error("invalid-topic");
await withTab(async page=>{
  await inspect(page,url);
  const entry=page.locator('a[href="'+new URL(url).pathname+'"]');
  const menu=async()=>{
    if(page.url()!==url||await entry.count()!==1)throw Error("topic-not-unique");
    await waitForAnalysis(page);
    await entry.hover({timeout:5000});
    await waitForAnalysis(page);
    await entry.getByRole("button").click({timeout:5000});
    await page.waitForTimeout(1300);
  };
  const item=pattern=>page.locator(".ds-dropdown-menu-option:visible").filter({hasText:pattern});
  const pinned=()=>item(/^(取消置顶|取消固定|Unpin)$/i).count();
  await menu();
  try {
    if(await pinned()===1){console.log("already pinned");return;}
    const pin=item(/^(置顶|置顶对话|固定|Pin)$/i);
    if(await pin.count()!==1){
      console.log("no unique pin control",await page.locator('[role=menuitem],.ds-dropdown-menu-option').allInnerTexts());
      return;
    }
    if(page.url()!==url)throw Error("topic-changed");
    await waitForAnalysis(page);
    if(page.url()!==url)throw Error("topic-changed");
    await pin.click({timeout:4000});
    await page.waitForTimeout(2200);
    await menu();
    console.log("pinned",await pinned()===1);
  }finally{await waitForAnalysis(page);if(page.url()===url)await page.keyboard.press("Escape");}
});

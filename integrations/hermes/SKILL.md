---
name: douyin-auto-listing-project
description: Direct Hermes control for the Doudian full-flow auto-listing project in /Users/mfrank/MFrank55055.
---

# Douyin Auto Listing Hermes Control

Hermes is only the launcher, pauser, status reporter, error reporter, and result notifier for `/Users/mfrank/MFrank55055`. Business logic, browser work, recovery identity, paid-image bookkeeping, and Doudian submission remain project-owned.

Use only these commands from the project root:

- `开始上架`: `npm run auto-listing:hermes-start`
- `开始沉淀`: `npm run product-data:consolidate`
- `继续上架` / `恢复上架`: `npm run auto-listing:hermes-continue`
- `暂停上架` / `停止上架`: `npm run auto-listing:hermes-pause`
- `上架状态` / `上架进度`: `npm run auto-listing:hermes-status`

`开始沉淀` 必须先读取 `选品上架表`，将全部 `未上线`、`审核不通过` 记录按精确品牌与 SPU 到抖店“标品管理”的 `平台标品` 页签重新检测。每次查询只看第一页；第一页没有精确结果即判定 `未上线`，禁止继续翻页。全部复检成功后才允许回写飞书，逐条读回后必须重新读取选品表。仅复检后为 `已上线` 的记录按类目进入 `医疗器械类目产品表`、`非处方药类目产品表`、`蓝帽保健食品产品表`；以完全一致的 `用户认知名 + SPU` 匹配，存在时核心内容只做加法。随后用同一已上线来源同步 `抖店链接修改`，该表只保留 `导购短标题`、`标题关键词`；导购短标题完全一致时关键词只做加法，不完全一致（即使相似）必须新增。任一平台查询、登录、匹配或状态判定失败时禁止沉淀。Hermes 只负责后台启动并转发最终摘要。

一次沉淀任务只复检一次标品。复检成功后保存状态断点；若后续飞书阶段失败，只能调用 `npm run product-data:consolidate:resume` 校验断点并续跑，不得重新轮询。完整成功后删除断点，下一次新的 `开始沉淀` 再重新复检。

Start refreshes Feishu and locks the refreshed batch. Continue never refreshes or switches batches. Return the compact project output without an LLM reasoning turn. Never execute lower-level flow, image, browser, or publish commands from Hermes.

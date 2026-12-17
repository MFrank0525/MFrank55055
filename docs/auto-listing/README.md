# 自动上架项目总览

## 项目目标

把这条链路做成一套可重复执行、可分步测试、失败即停的本地自动化流程：

产品数据就绪 -> 卖点上下文就绪 -> 图片提示词就绪 -> 主图生成完成 -> 标题生成完成 -> 商品信息回填完成 -> 资质图就绪 -> 店铺分发完成 -> 上架发布 -> 清理归档

## 最重要的维护原则

1. 脚本和操作说明分离  
动作脚本只负责执行。  
业务规则、固定对话、固定提示词、失败条件、人工检查点统一写在 `docs/auto-listing/steps/*.md`。

2. 每步执行前先读说明  
调度器会在每个步骤开始前读取对应 `md`。

3. 规则只有一个来源  
步骤文档说明业务要求和验收条件。飞书卖点字段、千问场景契约、主图生图指令由对应规则模块统一执行，执行脚本不再复制模板。生产和空闲学习分开检查，参见[学习环境和样本检查](steps/02-local-qwen-scenes.md#生产学习检查)。

4. 断点续跑，不重跑已完成步骤  
如果全流程卡在某一步，先只修这一步。修完后从这一步继续跑，不重复执行前面已经完成且没有问题的步骤。

5. 积分产物优先复用，不允许浪费  
中转站生图等需要消耗额度生成的图片，失败后优先复用已成功产物，只补缺失部分，不允许无必要重复生成。

6. 主流程与主图 provider contract 固定
上架前必须完成主图生成、标题生成、SPU 信息、导购短标题、品牌名称等业务节点。主图生成唯一使用 OpenAI-compatible `gpt-image-2`、`videos-base64` 和精确接口 `/v1/videos`，通过 Base64 data URL 元数据传入当前白底参考图；不存在其他图片 provider、模型、模式或兼容入口。飞书与抖店浏览器只承担各自固定的数据和发布边界。

7. 禁止临时补丁式修复
后续遇到任何问题，不能只为了应付眼前任务写临时补丁。必须先分析根因，判断问题属于规则、动作、状态恢复、外部页面波动还是数据输入，再从根本上优化。优化结果必须保持动作和规则分开保存：业务判断写入规则/文档/规则模块，浏览器点击、上传、读取页面等实现写入动作模块。

8. 删除过时和错误信息
发现过时、错误、会误导其他工具的入口、job、文档、示例或运行产物时，不做“降级保留”。如果不属于当前有效路径，就删除；如果仍有价值，就迁移到唯一正确入口或规则源。项目目录里只保留当前可执行、可学习、可维护的内容，避免后续工具学习到错误路径。

## 主链路步骤

1. 产品数据就绪：获取白底图、SPU、导购短标题、品牌名称、产品卖点、规格模板、资质图。
2. 卖点上下文就绪：从飞书三组主图候选词抽取并固化 1 个主标题、1 个副标题和 5 个不同卖点。
3. 图片提示词就绪：把卖点上下文转成主图/海报生图提示词。
4. 主图生成完成：调用唯一 canonical OpenAI-compatible `gpt-image-2` `videos-base64` `/v1/videos` 路径生成主图，并完成本地水印与产品文件夹整理。
5. 标题生成完成：使用本地确定性组合器按飞书关键词和类目规则生成电商标题并落成标题表格。
6. 商品信息回填完成：写入 SPU、品牌、导购短标题等发布所需信息。
7. 资质图就绪：把资质图复制到发布商品文件夹。
8. 店铺分发完成：医疗器械和保健食品按 20 个店铺目录每店分发 1 个产物，非处方药按前 5 个店铺目录每店分发 4 个产物；每类每条飞书产品固定 20 个发布目标。
9. 上架发布完成：按发布 SOP 完成抖店发布。
10. 清理归档完成：清理临时目录，保留运行记录。

新任务的 state、result、events、job 必须使用真实业务 step id。历史兼容只允许留在代码解析层，不写入新的文档和 job。

## 先看哪里

### 总体结构

- [PROJECT-STRUCTURE.md](docs/auto-listing/PROJECT-STRUCTURE.md)
- [FLOW_NODE_CONTRACT.md](docs/auto-listing/FLOW_NODE_CONTRACT.md)

### 分步骤说明

- [steps](docs/auto-listing/steps)

### 稳定性问题

- [stability-checklist.md](docs/auto-listing/stability-checklist.md)

## 关键入口

- 总调度入口：[auto-listing.ts](src/cli/auto-listing.ts)
- 总调度核心：[orchestrator.ts](src/autolist/orchestrator.ts)
- 发布入口：[publish-from-spu.ts](src/cli/publish-from-spu.ts)
- 发布业务入口：[publish-from-spu.ts](src/business/publish-from-spu.ts)
- 发布流程编排：[publish-flow.ts](src/business/publish-from-spu/publish-flow.ts)
- 发布模块动作：[actions/](src/business/publish-from-spu/actions)

## Hermes / 飞书兼容触发入口

Hermes 收到“开始上架”时，只调用新批次入口：

```bash
npm run auto-listing:hermes-start
```

该入口必须先刷新飞书，并且只允许从刷新后的批次开始完整流程，不得选择历史失败断点。Hermes 收到“继续上架”或“恢复上架”时调用：

```bash
npm run auto-listing:hermes-continue
```

续跑入口不得刷新飞书，只能恢复已经锁定的缓存批次及其安全断点。

兼容入口只薄转发到项目自己的 `auto-listing-controller`。Hermes 不得直接执行底层流程脚本、恢复脚本、飞书刷新或发布动作。项目控制器会快速返回启动状态，把真实流程交给独立的项目 supervisor，并把日志写入 `data/auto-listing/control/`。

查看后台任务状态：

```bash
npm run auto-listing:hermes-status
```

只有续跑入口允许选择当前失败运行生成的真实续跑 job，并复用已经生成的主图、提示词等产物。新批次入口禁止读取该断点。

批次完成后的规则：

- 同一个飞书批次全部处理完成后，后台监督器会自动刷新飞书表格。
- 如果刷新后批次发生变化且存在待处理产品，继续按飞书表格顺序上架新批次。
- 如果刷新后没有新批次，后台任务自动停止；飞书状态查询应提示当前批次已经完成。
- 后续发送“开始上架”时强制刷新并锁定刷新后的批次；发送“继续上架/恢复上架”时只恢复当前锁定批次。两个意图不得合并。
- 每次发送“开始上架”都刷新飞书，并把刷新后的当前批次作为一次全新发布：即使批次指纹、产品或附件与历史相同，也先归档旧证据、清除当前批次已处理标记，再从头生成和发布。“继续上架/恢复上架”才复用当前锁定批次的安全断点。

## 修改规则的正确方式

1. 先改对应步骤 `md`
2. 再检查动作脚本是否仍然只是执行动作
3. 运行前先做规则完整性检查
4. 如果是故障修复，先记录根因和长期修复点，再改规则层或动作层；不允许只改一个临时分支来绕过当前失败

命令：

```bash
npm run rules:check
```

## 运行痕迹

每次运行都会记录：

- `state.json`
- `result.json`
- `events.ndjson`
- `manuals-read.json`

这样可以看到本轮实际读取了哪些步骤说明文件。

默认 CLI 只在终端输出摘要，完整任务状态保存在 `result.json` 和 `state.json`。需要在终端输出完整 JSON 时，给 `auto-listing` 加 `--json`。

## 暂停与继续

```bash
npm run auto-listing:hermes-pause
npm run auto-listing:resume-ready
npm run auto-listing:hermes-start
```

暂停、继续上架统一走项目控制器；Hermes 兼容命令只负责转发。暂停会在安全步骤边界生效，已提交的付费图片任务仍由项目按原 task ID 落账，不能通过暂停制造第二批提交。

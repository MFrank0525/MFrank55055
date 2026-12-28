# Project Maintenance Map

这份文档用于约束后续优化位置，避免同类问题反复出现。

## 0. GitHub 交付

- 每次项目更新完成并通过对应验证后，必须提交到当前主分支并推送到 GitHub，再报告交付完成。
- 除非用户明确要求不提交或不推送，不允许把已实现的更新只留在本地工作区。
- 密钥、本地配置、浏览器资料、Cookie、运行数据、截图、Playwright 日志和最终生图归档不得进入提交。
- 提交与推送不得中断正在运行的自动上架任务或改变已锁定的飞书批次。

## 1. 平台适配

只允许放在：

- `src/utils/platform.ts`
- `src/utils/clipboard.ts`
- `src/browser/launch.ts`
- `src/cli/doctor.ts`

规则：

- 不在业务脚本里硬编码 macOS、Windows、Linux 差异。
- 所有 Python 图片动作和 Doctor 必须使用 `sanitizePythonRuntimeEnv`，不得继承 Hermes/虚拟环境注入的
  `PYTHONNOUSERSITE`、`PYTHONPATH`、`PYTHONHOME`、`VIRTUAL_ENV` 或 Conda 环境。
- 不在 job example 里写个人电脑绝对路径。
- 新增基础外部工具时，必须同步加入 `npm run doctor` 检查。
- 新增业务专项依赖时，放入对应专项检查，例如 `doctor:publish` 或 `doctor:auto-listing`。

## 2. 自动上架规则

只允许优先放在：

- `docs/auto-listing/steps/*.md`
- `src/autolist/rule-contracts.ts`

规则：

- 主流程按业务节点固定，不按工具命名固定。节点目标包括：产品数据就绪、卖点就绪、图片提示词就绪、主图生成完成、标题生成完成、商品信息回填完成、资质图就绪、店铺分发完成、发布完成、清理完成。
- 飞书与抖店浏览器分别承担数据和发布边界；主图生成只允许唯一 canonical OpenAI-compatible `gpt-image-2`、`videos-base64`、精确接口 `/v1/videos`，并通过 Base64 data URL 元数据传入当前白底参考图。
- 每个节点必须声明输入、输出、成功条件和失败条件；主图节点不得增加替代 provider、模型、模式、端点或兼容入口。
- 提示词、固定对话、固定命名、失败条件先写步骤文档。
- TypeScript 脚本只读取规则并执行动作。
- 规则完整性校验标记放 `rule-contracts.ts`，不和读取逻辑混在一起。

## 2.1 飞书数据源

只允许放在：

- `src/feishu/*`
- `src/cli/feishu-bitable.ts`
- `input/feishu-bitable.config.example.json`
- `docs/FEISHU_BITABLE_SETUP.md`

规则：

- 飞书密钥只走环境变量，不写入仓库。
- 飞书字段名只通过 `fieldMap` 映射，不在业务步骤里硬编码。
- 先用 `npm run feishu:check` 和 `npm run feishu:records` 验证数据源，再接入自动上架主链路。
- 自动上架主链路只读取 `data/feishu/products.json`，飞书 API 调用和附件下载必须留在 `src/feishu/*` 与 `src/cli/feishu-bitable.ts`。
- 产品卖点由飞书 `主图主标题`、`主图副标题`、`主图卖点` 三个字段的候选内容抽取并固化。

## 3. 自动上架动作脚本

按业务节点维护：

- 卖点上下文：`src/autolist/feishu-products.ts`
- 图片提示词：`src/autolist/feishu-image-prompt-rules.ts`
- 主图 provider 请求、付费槽位与结果下载：`src/autolist/main-image-provider-action.ts`
- 主图水印、店铺分配与产品文件夹：`src/autolist/main-image-assets.ts`
- 标题表：`src/autolist/title-sheets.ts`
- 商品信息回填：`src/autolist/metadata.ts`
- 资质图：`src/autolist/qualifications.ts`
- 店铺分发：`src/autolist/shop-distribution.ts`
- 发布调用：`src/autolist/publish.ts`
- 保健食品发布元数据契约：`src/business/publish-from-spu/health-food-metadata.ts`
- 保健食品规则与页面动作：`src/business/publish-from-spu/health-food-rules.ts`、`src/business/publish-from-spu/health-food-actions.ts`
- 清理：`src/autolist/cleanup.ts`

总调度顺序只在 `src/autolist/orchestrator.ts` 调整。

## 3.1 模块体积与控制器边界

- 生产源码统一不得超过 1500 行，除公开薄入口 `src/business/publish-from-spu.ts` 的 120 行约束外，不允许按文件放宽。
- 测试模块不得超过 3000 行；聚合入口只负责导入分组测试，不得重新堆积测试实现。
- 控制器契约、运行态采集、状态汇总和命令编排分别维护在
  `auto-listing-controller-contract.ts`、`auto-listing-controller-runtime.ts`、
  `auto-listing-controller-status.ts` 和 `auto-listing-controller.ts`。
- 体积门禁由 `scripts/test-module-size-boundaries.mjs` 扫描整个 `src` 与 `scripts`，禁止新增大文件例外掩盖职责混杂。

## 4. SPU 发布业务

公开入口保持：

- `src/business/publish-from-spu.ts`

内部边界：

- 类型：`src/business/publish-from-spu/types.ts`
- 固定发布规则和常量：`src/business/publish-from-spu/constants.ts`
- 产品素材识别：`src/business/publish-from-spu/assets.ts`
- 标题工作簿读取：`src/business/publish-from-spu/workbook.ts`

规则：

- 发布顺序和禁止事项以 `docs/auto-listing/steps/10-publish.md` 为唯一 Markdown 规则源；类目动作矩阵由 `src/business/publish-from-spu/publish-category-policy.ts` 执行。
- 不能把素材识别、工作簿解析、固定常量重新写回 `publish-from-spu.ts`。
- 后续继续拆浏览器自动化时，按发布步骤模块拆：标品检索、基础信息、图文信息、价格库存、服务履约、发布检查。

## 5. 检查命令

每次优化后必须至少运行：

```bash
npm run build
npm run doctor
npm run rules:check
```

涉及真实发布数据时额外运行：

```bash
npm run doctor:publish
```

涉及自动上架和生图 provider 时额外运行：

```bash
npm run doctor:auto-listing
```

涉及飞书数据源时额外运行：

```bash
npm run doctor:feishu
```

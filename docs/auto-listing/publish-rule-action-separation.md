# Publish Rule And Action Separation

## Goal

Browser automation actions and business rules must be stored separately.

The action layer may click, type, upload, read page text, take screenshots, and return structured action results. It must not decide long-term business meaning beyond whether the browser action itself ran.

The rule layer decides whether the observed state satisfies publish requirements, such as submission success, blocking validation, forbidden image slots, title format, shop match, and duplicate-publish protection.

## Current Split

- CLI/business entrypoint: `src/business/publish-from-spu.ts`
- Publish orchestration: `src/business/publish-from-spu/publish-flow.ts`
- Category mutation policy: `src/business/publish-from-spu/publish-category-policy.ts`
- Module action implementations: `src/business/publish-from-spu/actions/*.ts`
- Page-level browser actions: `src/business/publish-from-spu/*-action.ts`
- Health-food action implementation: `src/business/publish-from-spu/health-food-actions.ts`
- Shared action result structure: `src/business/publish-from-spu/publish-actions.ts`
- Rule implementation: `src/business/publish-from-spu/publish-rules.ts`
- Health-food rule implementation: `src/business/publish-from-spu/health-food-rules.ts`
- Health-food metadata contract: `src/business/publish-from-spu/health-food-metadata.ts`
- Rule constants that are configuration-like: `src/business/publish-from-spu/constants.ts`
- Watermark-level run manifest: `src/autolist/publish-manifest.ts`

## Category-Specific Orchestration

`runPublishFlow` resolves the normalized product category once at the beginning of the flow, then obtains one immutable action matrix from `publish-category-policy.ts`. Module action files consume that matrix and must not branch directly on category display names. This prevents the same category decision from drifting independently across basic information, specification, service, and submit modules.

| Category | Category attributes | Specification | Category-only actions |
| --- | --- | --- | --- |
| 医疗器械 | 填写受控 `型号规格=盒装` | 使用受控模板，不改规格名和值 | 服务履约 SPU 读回；医疗器械注册证按空值规则处理 |
| 非处方药 | 平台状态不变；平台标品按飞书品牌、SPU、规格唯一匹配 | 精确选择并读回当前飞书记录的`规格模板`值；不修改模板规格名和值 | 同名品牌按稳定平台身份依次查询；以药品批准文号读回 SPU；售后政策固定“不支持7天无理由退货”；运费模板固定“延草运费”；不得运行保健食品动作或医疗器械注册证动作 |
| 保健食品 | 填写食品安全和飞书类目属性 | 使用受控模板，只替换唯一规格值并精确读回 | 规格前发货设置、包装标签图和专用发布门禁；不得运行医疗器械注册证动作 |

矩阵在模块加载时执行隔离断言：医疗器械注册证与保健食品包装标签不得同时启用；保健食品动作链不得只启用一部分。规格模板选择、规格值修改、SPU 字段读回和售后政策分别由独立策略表达；出现互斥冲突必须在浏览器动作开始前失败。

保健食品浏览器动作由 `src/business/publish-from-spu/health-food-actions.ts` 提供，`runPublishFlow` 只负责编排这些动作的顺序、读取 readback 结果并在失败时停止。医疗器械注册证动作只允许由医疗器械策略启用；食品安全、保健食品类目属性、规格替换、外包装图和包装标签图动作只允许由保健食品策略启用。

保健食品的 `保质期` 与 `储藏条件` 由 `health-food-metadata.ts` 统一校验，并从当前标准化飞书记录传入动作层。动作层把数字保质期原样写入“保质期”，把 `储藏条件` 作为“贮存条件”下拉框的精确选项文字，稳定回读完全一致后才能继续。规则层不得维护这两个字段的默认值；非保健食品策略不得消费它们。

医疗器械注册证动作不是通用资质补全动作。规则层只允许在“医疗器械注册证”字段为空且飞书资质图存在时要求上传第一张资质图；动作层必须精确定位“医疗器械注册证”上传控件。若精确控件不可定位，必须失败并保留断点，不得回退到“医疗器械生产许可证”、“赠品资质”或“质检报告”等相邻控件。

详情页资质图上传顺序属于规则层要求：飞书 `资质图片-01`、`资质图片-02`、`资质图片-03` 的顺序必须被保留。动作层只按规则层准备好的文件数组逐个上传，不得重新按哈希、文件系统顺序或页面响应顺序改排。

飞书 `详情页展开图` 是独立的详情素材组。规则层必须要求先完成“从主图填入”和全部资质图的精确数量回读，之后才允许按飞书顺序逐张上传展开图；展开图不能进入任何资质专用槽位。

价格库存模块的发货前置要求属于规则层：`publish-rules.ts` 判定 `发货模式=现货` 和 `现货发货时间=48小时` 是否已在价格库存填表前完成。动作层只负责进入“价格库存”页签、通过字段标签定位发货模式/发货时间控件、选择并读回，不得先填价格库存或后续服务履约后再回退补选。

页面定位和滚动稳定性属于动作层实现约束：关键发布模块必须使用模块页签、字段标签、字段根节点和可见控件的 DOM 关系定位。不得使用坐标点击、`elementFromPoint`、合成坐标事件或大幅 `mouse.wheel` 在模块之间上下寻找控件。

## Runtime Records

Every publish run must write two structured files under the run runtime directory:

- `publish-plan.json`: the exact product folders that will be skipped or published before browser side effects begin.
- `publish-manifest.json`: one record per watermark product folder, including shop, watermark number, result file, status, final verification status, and error class.

These files are rules-facing records. Browser actions may produce raw screenshots and `result.json`, but resume decisions must use the plan and manifest rather than ad hoc folder guesses.

## Required Practice

1. When a Doudian page changes, update rule functions first if the meaning changed.
2. Update browser actions only when selectors, clicking, uploads, or navigation behavior changed.
3. Do not bury rule text inside `page.evaluate` blocks.
4. A publish submit can only be considered successful when a rule function returns success.
5. If the publish button was clicked and Doudian returns to a fresh empty `/ffa/g/create` page, treat that as submitted only through the publish submission rule.
6. If the publish button was not clicked, a fresh empty create page must not be treated as submitted.
7. All resume jobs must narrow `resumeProductFolderNames` to the intended remaining product folders.
8. A product folder may be skipped only when `publish-manifest.json` or a compatible `result.json` has a safe published decision from `publish-rules.ts`.
9. Failed entries must keep an `errorClass` so the next optimization can target the failure category instead of replaying the whole flow.
10. Doudian backend page readiness failures such as platform SPU query page still loading, browser context loss, or target page loss are retryable system failures. Store that classification in `publish-rules.ts`; action code may wait, reload, and retry, but it must not mark the product safely published.
11. Business validation failures such as missing required fields, image slot validation, shop mismatch, or SPU row mismatch are not retryable system failures unless a rule explicitly classifies them as such.
12. A final-submit uncertainty remains non-replayable by normal resume. A separate operator-reviewed recovery action may authorize exactly one retry only when the durable attempt is older than ten minutes, an earlier exact-title `全部`-tab query was stably empty, and a new live exact-title query in the same shop again reads `共0条`. The action archives the pre-review result and both negative evidence sets before writing a one-use approval marker. A positive or inconclusive query never authorizes retry.

## Root Cause First

Do not add temporary patches that only bypass the current failed run. Every publish failure must be handled in this order:

1. Classify the failure category and root cause.
2. Decide whether the fix belongs to the rule layer, action layer, runtime state/resume layer, or input data layer.
3. Store the long-term rule in `publish-rules.ts`, step docs, or related rule docs.
4. Store browser implementation changes only in action code.
5. Add or update runtime records such as `publish-plan.json` and `publish-manifest.json` when the issue affects resume or duplicate-publish safety.

If a change cannot be explained as a root-cause fix, do not keep it.

## Current Rule Ownership

These rule decisions are owned by `src/business/publish-from-spu/publish-rules.ts`:

1. Forbidden image slot rules for `主图3:4` and `白底图`.
2. Detail image upload completion rules for `从主图填入` plus Feishu qualification images.
3. Price and inventory completion rules.
4. Price-inventory entry precondition rules for shipping mode and 48-hour shipping time.
5. Freight template and service fulfillment state rules.
6. Shop context and SPU match readiness rules.
7. Retryable browser/system failure classification.

Health-food business decisions are owned by `src/business/publish-from-spu/health-food-rules.ts`. Health-food browser operations are owned by `src/business/publish-from-spu/health-food-actions.ts`.

## Remaining Refactor Backlog

Move these next, in order:

1. Keep rule classifications in `publish-rules.ts` and `health-food-rules.ts`; module action files may return readback structures but must not decide business pass/fail meaning.
2. Replace regex-based source-structure tests with exported pure rule contracts where possible.

Product-list verification is now an active idempotency boundary. Its business decision remains in the publish rules, while the action module owns the exact 商品状态 tab-group locator, asynchronous readiness wait, safe known-dialog dismissal, query settlement evidence, row readback, and failure screenshot.

Before generating paid images, auto-listing checks project history and searches the full planned title in each target shop. Before new publish work, a pending target requires a confirmed empty full-title result. In explicit publish-stage `unresolved_disorder` recovery, an exact match can resolve the existing target as list verified. Uncertain final submissions use targeted verification in the affected shop. Product-list actions run serially with a random 3–5 second wait before interaction or navigation.

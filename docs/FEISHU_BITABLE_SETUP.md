# Feishu Bitable Setup

目标：从飞书多维表格读取自动上架所需的全部产品字段和附件。

## 需要的授权信息

不要把密钥写入 Git。运行前用环境变量提供：

```bash
export FEISHU_APP_ID="cli_xxx"
export FEISHU_APP_SECRET="xxx"
```

本机也可以把密钥写到被 `.gitignore` 忽略的 `input/feishu-bitable.config.json`：

```json
{
  "auth": {
    "appId": "cli_xxx",
    "appSecret": "xxx"
  }
}
```

不要把 `auth` 写进示例配置或提交到 Git。

也可以直接提供已有 token：

```bash
export FEISHU_TENANT_ACCESS_TOKEN="t-xxx"
```

飞书应用需要具备：

- 多维表格记录读取权限
- 多维表格字段读取权限
- 对目标多维表格的访问权限

如果运行时报 `Feishu authorization is required` 或权限错误，就需要在飞书开放平台给应用授权，并让应用能访问目标多维表格。

## 配置多维表格

复制配置模板：

```bash
cp input/feishu-bitable.config.example.json input/feishu-bitable.config.json
```

填写：

- `bitableUrl`：可选，直接填飞书多维表格 URL，程序会尝试自动解析
- `appToken`：多维表格 URL 里的 base/app token
- `tableId`：数据表 ID，通常以 `tbl` 开头
- `viewId`：可选，只读取指定视图时填写
- `fieldMap`：项目字段和飞书字段名的映射

也可以用环境变量覆盖：

```bash
export FEISHU_BITABLE_APP_TOKEN="base_or_app_token"
export FEISHU_BITABLE_TABLE_ID="tbl_xxx"
export FEISHU_BITABLE_VIEW_ID="vew_xxx"
```

也可以只配置：

```bash
export FEISHU_BITABLE_URL="https://..."
```

## 当前要求的飞书字段

默认字段名：

- `用户认知名`
- `通用名称`
- `品牌`
- `SPU`
- `主图主标题`
- `主图副标题`
- `主图卖点`
- `标题关键词`
- `标题固定后缀`
- `产品价格`
- `导购短标题`
- `产品类目`
- `资质图片`
- `详情页展开图`
- `白底图`

保健食品记录还必须填写以下专用字段；医疗器械和非处方药记录可保持这些单元格为空：

- `生产企业名称`
- `生产企业地址`
- `净含量`
- `产品标准代码`
- `配料表`
- `保健功能`
- `规格`
- `保质期`：只填写数字，流程按原数字写入抖店，不追加单位
- `储藏条件`：填写抖店“贮存条件”下拉框中存在的完整选项文字

`保质期` 和 `储藏条件` 进入字段映射、缓存版本、批次指纹和发布前校验。保健食品任一值缺失、保质期不是正数，或储藏条件找不到完全一致的抖店下拉选项时，当前批次必须在最终发布前停止；不得回退到历史默认值。其他类目不读取也不填写这两个字段。

如果你的飞书字段名不同，只改 `input/feishu-bitable.config.json` 里的 `fieldMap`。

## 检查命令

校验授权和字段映射：

```bash
npm run feishu:check -- --config ./input/feishu-bitable.config.json
```

列出飞书字段：

```bash
npm run feishu:fields -- --config ./input/feishu-bitable.config.json
```

预览记录：

```bash
npm run feishu:records -- --config ./input/feishu-bitable.config.json --limit 3
```

导出规范化产品数据：

```bash
npm run feishu:dump -- --config ./input/feishu-bitable.config.json --out ./data/feishu/products.json
```

导出产品数据并下载附件：

```bash
npm run feishu:assets -- --config ./input/feishu-bitable.config.json --out ./data/feishu/products.json
```

默认会把附件落到：

- 白底图：`input/auto-listing/feishu-images`
- 资质图片、详情页展开图：`input/auto-listing/qualifications`（文件名标签和记录属性保持独立）

导出的结构会包含：

- `userCognitionName`
- `genericName`
- `brand`
- `spu`
- `sellingPointText`
- `shortTitle`
- `productCategory`
- `qualificationImages`
- `detailExpansionImages`
- `whiteBackgroundImages`

安全边界：

- 导出文件会脱敏飞书附件临时 URL、下载 URL 和非文件级 token 字段；`data/feishu/products.json` 只保留必要业务字段、附件文件名、`fileToken` 和本地附件路径。
- `data/feishu/products.json` 仍属于运行数据，不提交 Git。
- `input/feishu-bitable.config.json` 可放本机密钥，但必须保持 `.gitignore` 忽略，不要复制到示例配置。
- 附件下载遇到 408、429、5xx 或瞬时网络错误会自动重试 3 次；仍失败时整批停止，避免带缺图数据进入上架。

## 接入自动上架

Hermes / 飞书触发自动上架时只使用兼容入口；该入口只转发给项目控制器：

```bash
npm run auto-listing:hermes-start
```

“开始上架”会先刷新飞书并锁定刷新后的批次。“继续上架/恢复上架”使用 `npm run auto-listing:hermes-continue`，只恢复当前锁定批次且不刷新飞书。

查询状态：

```bash
npm run auto-listing:hermes-status
```

Hermes 收到“暂停上架”时只使用：

```bash
npm run auto-listing:hermes-pause
```

暂停、继续和状态都由项目控制器管理；Hermes 不直接写暂停文件、不终止子进程、不处理付费图片任务。

状态文本由项目控制器按当前商品组生成：每个商品固定按 20 个待上架产品为一组，展示“当前商品、产品 x/20、店铺 y/类目店铺总数、飞书批次 x/y”。医疗器械和保健食品的店铺分母是 20，非处方药的店铺分母是 5。如果同一个运行清单里包含多个商品，状态不得把发布条目累加成 `60/60`、`80/80` 这类跨商品累计值。店铺总数必须以完整 `publish-plan.json` 或类目固定计划为准，不能用当前 `publish-manifest.json` 已触达的店铺数当分母。状态文本必须按当前业务阶段选择单一进度源：生图阶段才展示生图进度；进入上架发布阶段后只展示发布心跳或发布清单进度，禁止夹带已完成的生图 ready 信息。JSON 状态给 Hermes 自动反馈只使用 `hermesProgress`，发布阶段不得在顶层暴露 `imageProgress`。`hermesProgress.key` 和 `hermesProgress.message` 同样必须使用当前商品组进度和最新发布模块，禁止把原始清单累计数写成 `39/40`、`60/60` 这类跨商品表达。Hermes gateway 自动进度汇报必须记录完整 `hermesProgress.key` 作为实时心跳，但对外播报必须以 `hermesProgress.message` 级别的稳定 key 去重；不得因为 key 里的时间戳或最新产物变化每分钟重复播同一模块，也不得用 `last_safely_published` 或旧商品残留状态判断当前商品是否有新进度。

同一店铺出现 4 次上架只对非处方药成立：非处方药前 5 店每店 4 个水印商品目录；医疗器械和保健食品 20 店每店 1 个。真正的重复上架风险是最终提交后的不确定重试；这类 `final_publish_state_uncertain` 必须进入人工确认/平台结果查询，不允许自动重新提交同一商品。

这个 job 通过 `feishuProductDataFile` 读取 `data/feishu/products.json`。自动上架流程里的卖点上下文唯一来自飞书三组主图候选词在缓存刷新时固化的抽取结果。

飞书产品执行顺序：

- 自动上架严格按照 `data/feishu/products.json` 的记录顺序执行，也就是飞书视图导出的产品顺序。
- 默认 Mac Feishu job 的 `maxImagesPerRun=0`，表示飞书当前批次里有多少条产品记录就上架多少条。
- 每条记录使用它绑定的第一张已下载 `产品白底图` 作为图生图参考源；如果缺失或本地文件不存在，流程会直接报配置缺口。
- 飞书附件本地文件必须是记录级唯一：文件名必须包含 `recordId` 和附件身份摘要。同批文、同通用名称、同用户认知名只能说明医疗器械注册信息相同，不能说明包装相同；不同飞书记录不得共享同一个白底图或资质图 `localFile`。审计发现共享路径时必须停止并刷新附件，禁止继续生图。
- 已处理过的源图会按飞书批次写入 `data/auto-listing/processed-images.json`，同一批中断恢复时自动跳过；飞书更新为新批次后，即使产品或源图路径与旧批次重复，也按新批次继续执行。
- 所有飞书记录都处理完成后，项目 supervisor 会刷新飞书表格；如果发现新批次，继续按飞书表格顺序上架新批次；如果没有新批次，项目自动停止运行，并在状态里提示当前批次已经完成。
- 后续发送“开始上架”时必须刷新飞书，并把刷新后的批次作为一次全新发布；即使产品和批次与历史相同也重新上架。发送“继续上架/恢复上架”时才只恢复当前锁定批次，且不得刷新或切换批次。

产品类目规则：

- `医疗器械`：依次上架 01-20 二十个店铺，5 份 Word、20 张主图、20 条标题；每个店铺分配 1 张水印主图。
- `非处方药`：只上架到 01-05 前五个店铺，5 份 Word、20 张主图、20 条标题；每个店铺分配 4 张水印主图。
- `保健食品`：依次上架 01-20 二十个店铺，5 份 Word、20 张主图、20 条标题；每个店铺分配 1 张水印主图。

标题类目规则：标题前半部分只由飞书 `标题关键词` 随机排列组合而成，不允许修改、替换、截断、引申或增加相近词。医疗器械、非处方药每条标题追加飞书 `标题固定后缀`，完整标题尽量接近 120 个平台字符且不得超过 120 个平台字符；保健食品每条标题不追加飞书 `标题固定后缀`，完整标题不得超过 60 个平台字符。

非处方药的标题固定后缀必须逐字符保留，尤其必须保留表示药品含量规格的专用符号 `*`；标题生成、工作簿写入、恢复和发布前校验都不得删除、替换或转义该符号。

主图提示词统一规则：先从三组主图候选词中抽取 1 个主标题、1 个副标题和 5 个不重复卖点，固化为完整产品文案；再由本机 Ollama 的 `qwen3.6:35b-a3b` 生成 5 个当前产品场景。每份 Word 只保存“完整产品文案 + 当前轮场景”两段。固定生成契约由项目代码单点维护，飞书不再配置 `主图指令`、`正向提示词`、`反向提示词`，也不维护违禁词或反向词清单。

`选品上架表` 与三张类目数据源表（`医疗器械类目产品表`、`非处方药类目产品表`、`蓝帽保健食品产品表`）共同受仓库字段契约约束。三张类目数据源表不得出现 `主图指令`、`正向提示词`、`反向提示词`。`抖店链接修改` 使用独立最小契约，只允许 `导购短标题`、`标题关键词` 两列。只读核对运行 `npm run audit:feishu-table-schema`；明确执行结构整改时运行 `npm run maintenance:feishu-table-schema-clean`。命令按精确表名发现目标，不固化易漂移的 table ID；清理后重新读取并失败关闭验证。

发送 `开始沉淀` 时，Hermes 在后台运行 `npm run product-data:consolidate`。流程先读取 `选品上架表`，把所有当前为 `未上线` 或 `审核不通过` 的记录按精确品牌与 SPU 去抖店“标品管理”的 `平台标品` 页签重新查询；只检查第一页，第一页没有精确结果就判定 `未上线`。全部复检成功后才回写并读回，再重新读取整张选品表。仅复检后为 `已上线` 的记录按类目写入三张类目数据源表；以完全一致的 `用户认知名 + SPU` 识别商品，不存在就复制，存在则仅对 `白底图`、三类主图文案和 `标题关键词` 做并集补充；同一类目表存在多个完全一致的身份行时失败关闭，不自动删除可能含有独有数据的行。然后用完全一致的 `导购短标题` 同步 `抖店链接修改`：已存在只补充关键词，不存在就新增，相似但不完全一致也必须新增。两阶段使用同一个已上线来源集，未上线和审核不通过均不写入。只读预检使用 `npm run product-data:consolidate:dry`。

同一次沉淀任务的平台状态只复检一次。正式复检完成后写入 `data/auto-listing/consolidation/status-checkpoint.json`；后续飞书步骤失败时运行 `npm run product-data:consolidate:resume`，严格校验应用、选品表以及全部参与字段的完整快照后续跑，不再次轮询标品。新增、删除或修改选品记录都会拒绝续跑。成功后断点自动删除，因此下一次新任务仍会重新复检。

固定图框规则：除 `宝元堂`、`久光小泽`外，其他品牌的中转站请求只提交一张由白底产品图、清洁固定图框和精确 `68%×13%` 临时浅蓝安全间距占位合成的 `full-bleed-visible-frame-guide-v6` 布局参考图，让模型在生成阶段同时看到左上角真实硬占位和最小禁入范围并重新组织满版海报。临时占位的右边和下边采用羽化过渡；模型必须把辅助色自然替换成连续的低细节场景背景或自然光影，不得复制其颜色、形状或边界。统一提示词把左上 `68%×13%` 设为品牌框及安全间距，禁止标题、卖点、商品、人物、图标、色块边缘或高对比营销装饰进入；主副标题信息组只能放在纵向 `14%–42%`，也禁止整图缩小、四周留白或模糊扩边。生成后先保留未贴框原图，再在不缩放、不裁切、不移动海报的前提下逐像素覆盖项目固定图框。图框细节不得被店铺水印修改；最终成图还必须生成遮掉合法品牌框的 `68%×13%` 顶部裁片并通过独立本地视觉安全间距门禁。裁片允许连续场景背景、自然景物和自然光影，但任何标题笔画、描边、丝带、标题色块、商品、人物或卖点图标都会失败关闭。

价格库存统一规则：飞书 `产品价格` 填写一个或多个正价格并按从大到小顺序排列；价格个数必须与所选规格模板在发布页生成的 SKU 行数完全一致。发布时按飞书顺序逐行一一填入，库存统一填写 2000；两边数量不一致时禁止部分填充并立即停止。

该 Mac Feishu job 默认设置 `cleanupSourceImageAfterPublish=true`，每个产品完成后会删除当前已完成产品对应的飞书下载附件、标题表、Word 文档、运行目录、店铺产品文件夹等中间文件，只保留归档后的无水印主图。同一批次中尚未处理的飞书白底图和资质附件必须作为 protected asset 保留，不能被单个产品清理动作删除。真实流程全部产品成功完成后，才清扫 `input/auto-listing` 下所有过时历史产物，包括旧批次白底图、资质附件、标题表、主图工作目录产物、店铺商品产物和自动生成的断点恢复 job，避免零星残留影响下一次运行。

无水印主图归档路径固定为：

```bash
/Users/mfrank/Desktop/FFC的文件夹/工作/001电商/2026AI主图/<yyyyMMddHHmm><导购短标题>/
```

标题关键词来自飞书 `标题关键词` 字段，脚本只做类目规则内的排列组合。

真实流程的生图 provider 使用 OpenAI-compatible 中转站 `gpt-image-2`，模式固定为 `videos-base64`，接口固定为 `/v1/videos`，并通过 Base64 data URL 元数据传入当前商品白底参考图。本地密钥和接口配置放在 `input/image-generation.config.json`，该文件被 `.gitignore` 忽略；仓库只提交 `input/image-generation.config.videos-base64.example.json`。如果运行时报余额、额度或计费不足，需要先给中转站账号充值。

这条链路不使用 ChatGPT 网页端，因此不应消耗 GPT Plus 会员消息额度。项目运行时会拦截 `chatgpt.com` 和 `chat.openai.com` 这类 ChatGPT/Plus 网页域名；OpenAI-compatible 图片接口或中转站接口属于 API/中转站计费，不等同于 GPT Plus 会员额度。

真实流程仍会消耗飞书开放平台调用额度、附件下载流量、中转站生图额度，以及抖店浏览器账号会话资源。启动器会把真实流程放到后台运行，并通过状态命令返回结果摘要。

运行全流程前先检查：

```bash
npm run doctor:feishu
npm run doctor:auto-listing -- --require-image-generation --image-generation-provider openai-compatible --image-generation-config ./input/image-generation.config.json
npm run audit:auto-listing
```

如果 `doctor:feishu` 报 `invalidRecords`，需要先补齐飞书表格里的缺失字段或附件。

飞书视图允许保留占位空行。开放平台有时会把空的数字/选择单元格返回为 `{}`，这类没有任何业务内容的记录会计入 `skippedEmptyCount`，不会进入商品批次。只要记录包含任一业务内容，它就不再属于空行；尤其是缺少 `产品类目` 时必须进入 `invalidRecords`，不得默认成医疗器械后放行。

`audit:auto-listing` 是只读审计命令，不会启动项目控制器、不会调用飞书下载、不会发布商品。它会检查：

- `data/feishu/products.json` 里的产品总数和待处理数量。
- `data/auto-listing/processed-images.json` 里当前飞书批次的已完成源图。
- `input/auto-listing/feishu-images` 和 `input/auto-listing/qualifications` 是否仍保留待处理产品素材。
- 最新运行如果还在进行，当前发现的任务数是否少于应处理的待处理产品数。
- 已完成主图生成阶段的任务是否满足类目计划：每个 Word 提示词 4 张，所有类目总计 20 张。
- 已进入发布阶段的店铺产品文件夹是否都有安全发布信号；安全信号只能来自发布结果或 `publish-manifest.json` 中的 `published + publish_signal_confirmed/list_verified`。

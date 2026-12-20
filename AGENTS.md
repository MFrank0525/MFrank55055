# 平台提示与人工处理

- 抖店上架和学习、电商罗盘、DeepSeek 等平台出现安全验证、登录失效、可见限流或需要人工处理的弹窗时，停止相关自动操作。保留原窗口、原店、原话题和提交断点。把出现提示的原页面调到前台，核实窗口可见并取得焦点，同步使用原上架飞书通道通知。仅发飞书不算完成。
- 操作串行。每次点击、输入、提交、导航、翻页、切店、切换标签或模式前随机等待 3–5 秒。页面未就绪继续等。不得绕过限制、刷新验证页、重复提交、重复抢占窗口或操作不相关的账号。
- 无法调出原页或只有接口报错时要明确告知，保留暂停和人工恢复入口。仅罗盘没有可见提示的接口限流，关闭后至少等一分钟，按平台要求延长等待，再在原店重试一次。
- 每道 DeepSeek 老师题均按任务选择思考和搜索设置，核实实际模式后再发。商品需求分析、复杂场景和纠偏盲评优先深度思考。不得把店铺资料、题目答案或内部信息用于联网检索。

# Repository Delivery Rules

- After every project update, run the verification required by the auto-listing project rules, commit the verified source changes, and push the commit to the current GitHub main branch before reporting delivery complete.
- Do not leave an implemented update only in the local working tree unless the user explicitly asks not to commit or push.
- Never stage or push secrets, local configuration, browser profiles, cookies, generated runtime data, screenshots, Playwright logs, or final generated image archives.
- Preserve the active auto-listing runtime and its locked Feishu batch while preparing source-code delivery.

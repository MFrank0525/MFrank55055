# 平台提示与人工处理

- 抖店上架和学习、电商罗盘、DeepSeek 等平台出现安全验证、登录失效、可见限流或需要人工处理的弹窗时，停止相关自动操作。保留原窗口、原店、原话题和提交断点。把出现提示的原页面调到前台，核实窗口可见并取得焦点，同步使用原上架飞书通道通知。仅发飞书不算完成。
- 操作串行。每次点击、输入、提交、导航、翻页、切店、切换标签或模式前随机等待 3–5 秒。页面未就绪继续等。不得绕过限制、刷新验证页、重复提交、重复抢占窗口或操作不相关的账号。
- 无法调出原页或只有接口报错时要明确告知，保留暂停和人工恢复入口。仅罗盘没有可见提示的接口限流，关闭后至少等一分钟，按平台要求延长等待，再在原店重试一次。
- 学习窗口扫码登录后，由本地服务按上架店序和暂停断点自动选店。默认店不等于目标店，不选择列表第一项，不要求用户手动切店。确认目标店工作台后从原阶段继续。若身份、窗口、店名或操作结果不确定，保留断点，不重复点击。
- 罗盘先核实独立「商品卡」报表的曝光、点击和成交，再按需核对其他报表。商品卡总量不等于自然流量。单个页面没数据、加载中、单独 11001 和明确限流分开处理。只有确认页面加载异常且无访问限制时，才可在同店经首页、搜索页返回商品卡一次。没有订单也保留曝光和点击，不以这些信号单独判定标题或图片质量。
- 每道 DeepSeek 老师题均按任务选择思考和搜索设置，核实实际模式后再发。商品需求分析、复杂场景和纠偏盲评优先深度思考。不得把店铺资料、题目答案或内部信息用于联网检索。

# 生产优先与持续学习

- 上架全程优先。生产中只做原有业务和质量检查，顺带保存案例、成图反馈和待复核问题。学习记录失败不能阻塞上架，也不能触发付费重试。
- 上架开始或恢复时，后台采集、老师问答、复核、训练和备份让出资源，保留进度。空闲时由本地服务自动续学。没有合格新证据时不重复训练，不把运行时长、检查次数或参数变化当成能力提升。未通过独立验收的版本不得影响生产。

- 主图专项训练和场景生成训练分别保留父代来源。专项研究版可通过本地初筛、备份重放和教师一致性核对后在隔离环境续训。父代最终参数、分类器与新一轮起点必须一致。生产启动后让出资源，恢复时核对原批次和优化器断点。研究资格不授予生产权限，实际采用仍需原有独立验收。

# Repository Delivery Rules

- After every project update, run the verification required by the auto-listing project rules, commit the verified source changes, and push the commit to the current GitHub main branch before reporting delivery complete.
- Do not leave an implemented update only in the local working tree unless the user explicitly asks not to commit or push.
- Never stage or push secrets, local configuration, browser profiles, cookies, generated runtime data, screenshots, Playwright logs, or final generated image archives.
- Preserve the active auto-listing runtime and its locked Feishu batch while preparing source-code delivery.

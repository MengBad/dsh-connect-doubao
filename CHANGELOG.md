# Changelog

本项目遵循语义化版本。以下记录 `dsh-connect-doubao` 从 v1.0.0 到 v2.0.1 的核心演进与踩坑修复。

## [2.0.1] - 2026-12-17

### Fixed

- **工具循环中途误复用导致模型编造完成**：带工具定义或工具结果上下文的请求不再触发增量会话复用，避免 `last_message_index` 与 `prefixCount` 错位导致 system prompt、工具定义和 `tool_result` 历史被切片丢失。
- **会话复用轮次记录**：`ConversationRecord` 新增 `upstreamTurnCount`，复用请求的 `last_message_index` 按真实上游轮次（`upstreamTurnCount * 2`）计算，修复多轮复用索引漂移。
- **工具 schema 预算分配**：工具提示词构建改为 full / compact / minimal / 仅名称 / 逗号兜底的多阶段渲染，确保末尾工具（如 `purge_status`）在高工具数量下不再被截断或丢弃。
- **工具执行约束强化**：系统提示与上游消息尾部锚点明确要求本地真实调用工具、禁止伪造执行结果、收到【工具执行结果】后继续下一步，避免模型在中途停住或反问用户。
- **上游请求参数**：带工具的请求默认 `agent_mode=2` 并关闭不必要的深度思考，尾部附带当前可用工具名目录。

### Tests

- 新增 `tests/conversation-reuse-wiring.test.ts`，覆盖工具上下文判定、复用索引与折叠消息系统规则保留。
- 补充 `tests/integration.test.ts`、`tests/tool-recovery.test.ts`、`tests/upstream.test.ts` 回归用例。

## [2.0.0] - 2026-12-16

### 收口迭代（I1-A / I1-B / I2-A）

- **识图 10052 块嵌套修复（I1-A）**：修正豆包上游 `10052` 识图内容块的嵌套结构，保证多模态消息与历史附件按上游期望编码。
- **同账号建连串行队列（I1-A）**：同一账号的建连/握手改为串行队列并带最小间隔控制，避免并发连接触发风控与状态竞争。
- **会话复用键纳入工具/系统摘要（I1-A）**：复用键额外纳入 `contextFingerprint`，把工具定义与系统提示摘要计入上下文指纹，避免工具/系统变更后误复用旧会话。
- **正文后置工具调用回收（I1-B）**：`DoubaoSseWriter` 在已流式输出正文后保留 64 KiB 尾部缓存，`finish()` 再从尾部识别 JSON `tool_calls` 或 `<<<DSH_TOOL_CALL>>>` 标记并补发 `delta.tool_calls`，同时受 `allowedToolNames` 白名单约束。
- **CLI 14 路由对齐 + `diagnostics` 子命令（I1-B）**：`doctor` 路由清单补齐 `/checkin/launch`、`/verify/open`、`/auth/cookie` 共 14 条；新增只读 `diagnostics` 子命令列出 `.doubao-diagnostics/` 文件名、修改时间、大小，不读取内容、不泄露凭据。
- **模型选择器促销徽标（I2-A）**：模型选择器根据目录倍率/促销信息展示模型徽章（`DoubaoModelBadge` / `resolveDoubaoModelBadge`），补充中英文本地化。
- **诊断 Tab 冷却倒计时与「清除冷却」按钮（I2-A）**：账号诊断区显示冷却倒计时，新增 `POST /pool?action=clear-cooldown` 与 `statusDeps.clearCooldown` 生产回调，按单账号或全量清除探针冷却并写回存储。

### Added

- **Responses API 网关**：新增 `POST /v1/responses`（流式 SSE + 非流式 JSON），支持 string/array `input`、`input_image`、`function_call`/`function_call_output`、`instructions`、`tools`/`tool_choice`、`response_format`（`json_object`）、`reasoning` 与 `usage` 映射；`GET /healthz`、`GET /v1/models` 与既有 `/v1/chat/completions` 一起构成完整 OpenAI 兼容回环网关。
- **本地持久网关**：`config.localProxy`（`enabled` / `host` / `port`，默认关闭、回环 `127.0.0.1:18765`），启用后把同一 shim handler 暴露给外部工具；热开关随 `loader/volatile-update` 生效，关闭即释放端口。
- **粘贴 Cookie 极速登录**：`POST /plugins/dsh-connect-doubao/auth/cookie` + `parseCookieHeader`，设置页新增脱敏密码输入区；支持 DevTools 复制的 `Cookie:` 头（去前缀、引号、换行，多键拆分，至少含 `sessionid` 或 `sid_guard`）。
- **保管库可读中文报错**：明确区分凭据文件缺失（ENOENT）、DPAPI 解密失败（换机/换用户/密文损坏）、JSON 损坏、缺少必要登录 Cookie（`sessionid`/`sid_guard`）四类失败，并提示移除账号重新登录的具体动作。
- **账号池与调度**：多账号入池/排序/激活、额度安全线、目标模型探测、失败冷却与自动换号；倍率后台刷新支持 1/3/6/12/24 小时档、默认 6 小时，运行时由固定间隔定时器驱动（失败后下周期重试）；`src/schedule.ts` 提供失败重试阶梯（5/15/60 分钟）、抖动与 429 `Retry-After` 限速暂停的纯规则函数，尚未接入自动刷新定时器。
- **手动「过验证」窗口**：新增 `src/verify.ts` 与 `POST /verify/open`；用户点击账号行按钮才打开隔离 Chromium/Edge，CDP 注入保管库 Cookie 到 `.doubao.com` 后由用户手动完成验证，按 `accountId` 去重、进程退出释放登记。
- **只读签到 + 一键拉起电脑版**：新增 `src/checkin.ts`、`POST /checkin/launch`、`checkin-receipts.json` 无 token 每日回执；解析活动详情 `daily_signin`，可领时提示并可 detached 拉起本机豆包电脑版，由用户本人签到。
- **多模态识图**：新增 `src/image-upload.ts`，4 步 S3 V4 上传（prepare → ApplyImageUpload → POST 二进制带 Content-CRC32 → Commit），PNG/JPEG/WEBP/GIF magic bytes 嗅探、20 MiB 上限、AbortSignal 贯穿；返回豆包嵌套 attachment。
- **工具调用文本桥**：新增 `src/tool-recovery.ts`，把模型输出的 `<<<DSH_TOOL_CALL>>>…<<<END_DSH_TOOL_CALL>>>` 标记流式解析为结构化 `tool_calls`，支持多格式兼容、代码围栏忽略、工具名近似纠正、MCP 工具 schema 预算。
- **可选豆包生图工具**：`doubao_draw_image`（`src/image-tool.ts`），经 `image_creation` 技能调用，失败账号冷却 30 秒后可换号。
- **可选豆包联网搜索 provider**：`dsh-connect-doubao-search`（`src/web-search.ts`），支持 `web_search` 与深度综合 `deep_search`（agentic）。
- **额度胶囊与诊断**：主界面/输入框额度胶囊（多窗口余额、重置倒计时、本轮消耗、快速切号）；`src/diagnostics.ts` 慢轮次与 400 诊断脱敏落盘（原子写入、按 mtime 保留最近 20 份、IO 失败静默）。
- **客户端与文档**：中英双语词典、能力/诊断页、账号导入导出预览；`tests/responses.test.ts`（15 用例）以及本 CHANGELOG 与 v2 README。

### Changed

- **模型目录实时化**：从登录后 `GET /chat/` 的 `_ROUTER_DATA` 解析 21+ 模型（`model_item_key`、倍率、倍率窗口、上下文、推理档 `minimal`–`max`）；`brief_list` 失败回退登录聊天页；兜底 roster 替换为 21 个实测真实模型键，不再含占位模型名。目录刷新不覆盖用户的启用/图片/上下文/推理档选择。
- **真机配额与资料归一化**：支持千分位逗号金额、套餐名、有限窗口；`fetchQuota` 改为 POST 并带会员产品线；资料字段按真实 `data.name` / `screen_name` 读取并优先 `user_id_str`。
- **多轮会话复用**：`conversationKey` 改为对“已稳定前缀”哈希（丢弃最后一条 assistant 回复及其后消息），`tool_call` 数量参与 key；记录归档 `contexts/<accountHash>/<key>.json`，TTL + 容量上限 + 损坏自愈。
- **一次性会话租约**：登记孤儿会话并在启动时清理，服务端删除使用 `cmd 4171` + `conversation_type 3`；清理受 3 秒预算、8 条记录、5 页上限约束，跳过存活 PID 与 7 天前记录，坏 JSON 自愈。
- **凭据资料回写**：`store.updateProfile` 同步把昵称、到期写进密封凭据与 `index.json` 摘要。
- **账号行 UI**：优先显示昵称，否则 uid 截断 12 字符加省略号；到期显示绝对日期时间；修复长文本溢出盖住行按钮（`min-width:0` / `overflow:hidden` / `text-overflow` / `flex-shrink`）。
- **槽位兼容**：模型标签仅在 keyed 槽位注册 `doubao` provider key，single/list/chain/unknown 槽位不占位，保留宿主/WorkBuddy 徽标；适配层兼容 DSH 0.2.x/0.3.x 图片预算字段与 0.85/1.x transcript folding。
- **错误与诊断**：统一错误分类与中文提示，`safeMessage`/诊断脱敏覆盖 Cookie/Token 形态；`logout --confirm` 仅删本插件 `.doubao-vault/`。
- **路由面更新**：由 v1 的 11 条扩展到 14 条（新增 `/checkin/launch`、`/verify/open`、`/auth/cookie`；`/pool` 支持 GET/POST；`/__save` 支持 GET/POST）。

### Fixed（踩坑记录）

- **扫码/过验证浏览器桥**：`oauth.ts`/`verify.ts` 使用 WHATWG `WebSocket.addEventListener` 语义而非仅 `onopen/onmessage` 赋值；指纹参数 `aid` 按真机要求升级；窗口提前关闭时立即终止等待；Cookie 注入必须在 `Page.navigate` 之前。
- **`sid_guard` 到期解析**：真实 Cookie 值可能是 percent-encoded 形式，先解码再解析，同时兼容 plain 形式。
- **HTTP 200 额度墙误判与漏判**：改为双条件规则——耗尽文案必须在响应头 40 字符内出现，且恢复措辞必须落在 120 字符窗口内；`近7天免费额度已用完` 等多变体按已知开头匹配；普通回复流式首字符即放行（零延迟），前缀匹配期间最多暂扣 200 字符；重置时间按北京时间 UTC+8 解析并处理跨年；避免把正文里普通提到“额度”的回复误判为耗尽。
- **多轮复用键永远 miss**：v1 对本轮 query 列表整体哈希，而落盘的是含上一条 assistant 的完整列表，导致第 2 轮起必不命中；`settledPrefix` 只哈希已稳定前缀后解决。
- **本地临时会话泄漏**：一次性临时会话（`conversation_type=3`）若不调用 `cmd 4171` 会一直留在服务端；复用会话只能释放本地占位不能删服务端。清理过程加预算并跳过存活 PID/过期记录，避免宿主启动被积压会话拖慢。
- **流式工具调用分片被拆成多个调用**：上游 `tool_calls` 分片（首片 id/name、后续片 arguments）在 `collectCompletion` 中曾被逐片 push，现按 `index`/`id` 归并为单个调用，`id` 取首片、`name` 拼接、`arguments` 顺序拼接，缺失 id 时回退 `call_<n>`。
- **Responses 流式 `output_index` 错位**：当同时输出 reasoning 与 message 时，`response.output_text.delta` 曾固定写 `output_index:0`，与 `output_item.added/done` 的 message 索引（应为 1）不一致，现按 `reasoningAdded ? 1 : 0` 修正；纯文本与工具调用流不受影响。
- **识图上传返回结构**：豆包要求嵌套 attachment 对象而非扁平字段，且签名需标准 AWS S3 V4 + `Content-CRC32`；按 magic bytes 而非扩展名识别图片类型，非图片/超限分别返回 400 `unsupported_image` / `image_too_large`。
- **工具调用标记误伤**：模型在 markdown 代码块或行内代码里展示标记示例时不应被解析为真实调用，`ignoredSpans` 跳过围栏/行内代码；不完整标记需缓冲到闭合再判断，避免半截 JSON 泄漏为正文。
- **签到只读安全**：活动详情解析中 `task_status === 2` 才是可领；今日已签 receipt 短路不请求上游；receipt 仅存不透明账号哈希与日期/连续天数/积分，无 token；测试强制断言绝不 POST 签到/领奖写接口；拉起桌面端 detached 且失败不抛异常。
- **凭据泄露面收紧**：`/verify/open` 只传 `accountId`，明文 Cookie 仅注入 CDP；`/auth/cookie` 白名单返回 `{ok, accountId?, nickname?}` 并做脱敏截断；诊断目录落盘前深度脱敏；导出包经 `jsonPrivate` 返回。
- **`doctor` 字段语义**：`routes` 为静态声明，不代表宿主运行态已挂载；文档已注明以实际 HTTP 探测为准。

### Security / Privacy

- 原始 Cookie/Token 仅存在于保管库密文、内存与发往豆包上游的 HTTPS 请求中；永不进入 `index.json`、日志、错误消息、HTTP 响应或诊断文件。
- 凭据与来源指纹成套隔离使用（网页/桌面不混用）；DPAPI 绑定当前 Windows 用户，换机/换用户不可解密属预期行为，按中文提示移除账号重登。
- 所有 status 路由与 shim 默认仅接受回环 Host/Origin，非回环 403；POST 需写头或 Bearer。
- 不绕过付费/配额；签到严格只读；过验证仅用户手动触发。

## [1.0.0] - 初始基线

- 首个可用版本：把网页登录的豆包模型接入 DSH。
- 基础能力：`.doubao-vault/` DPAPI 凭据保管库与 `index.json` 元数据；`DoubaoUpstreamClient` 三行帧流客户端；`dsh-llm-pi-ai` 动态适配器（不静态导入 pi-ai）；进程内回环 shim（`/v1/chat/completions` SSE）；11 条硬化 `webServer` 路由（`/usage`、`/account-credits`、`/accounts/refresh`、`/models/refresh`、`/models/multipliers`、`/probe`、`/tps`、`/pool`、`/__save`、`/oauth`、`/transfer`）；四栏设置页；扫码登录；账号导入导出；CLI `doctor`/`status`/`logout`。
- 已知局限（v2 解决）：模型目录仅静态兜底、无工具调用、无识图、无 Responses API、无会话复用、无额度墙拦截、账号池/签到/验证/诊断能力薄弱。

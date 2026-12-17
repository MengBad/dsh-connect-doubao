# dsh-connect-doubao

把网页登录的 **Doubao（豆包）** 模型接入 DeepSeek Harness（DSH）：DSH 原生设置页与账号池、扫码/粘贴 Cookie 登录、实时模型目录与倍率、工具调用、多模态识图、本地 OpenAI 兼容网关一应俱全。架构对齐 `dsh-connect-workbuddy`，只面向本机桌面使用。本 README 描述 v2 能力集（v1.0.0 → v2 的变更记录见 CHANGELOG，包版本号由发布流程统一同步）。

## 架构设计

| 层 | 模块 | 说明 |
| --- | --- | --- |
| 配置 | `src/config.ts` + `src/index.ts` | 原生 `ctx.settings` 命名空间 + `asVolatile` 逐字段热更新；`loader/volatile-update` 驱动能力开关与本地网关启停，不整插件重载。 |
| 凭据库 | `src/auth.ts` | 独立 `.doubao-vault/`：`index.json` 只存元数据，明文 Cookie 永不入索引；每个账号封存为 `<accountId>.dpapi`（Windows CurrentUser DPAPI，非 Windows/测试走注入的 `CredentialCipher`）；全部写入为临时文件 + 原子改名。身份隔离是硬约束：`source` + 指纹随凭据保存，没有模块级全局指纹。保管库错误统一给出可读中文提示（文件缺失、DPAPI 解密失败、JSON 损坏、关键登录 Cookie 缺失四类），并支持 `parseCookieHeader` 解析浏览器 DevTools 复制的 `Cookie:` 头。 |
| 登录 | `src/oauth.ts` + `src/bin.ts` | 扫码登录由隔离 Chromium/Edge（独立调试端口 + WHATWG WebSocket CDP 桥）驱动，`start` 立即返回、后台完成、`poll` 读进程内结果，浏览器会话不落盘。 |
| 上游客户端 | `src/upstream.ts` | 无全局状态的 `DoubaoUpstreamClient`：每个方法显式接收凭据，并发账号不串线；网页凭据配网页指纹、桌面凭据配桌面参数，绝不混用。协议为字节三行帧流（`id:`/`event:`/`data:`），同时兼容标准 `data:` SSE。 |
| 协议装配 | `src/protocol.ts` + `src/responses.ts` | OpenAI Chat Completions → 豆包工作协议纯装配；`responsesBodyToChatRequest` 把 `/v1/responses` 请求（string/array input、`function_call_output`、`instructions`、`tools`）转成 Chat 请求，`completionToResponsesObject` 把上游结果转回 Responses 对象。 |
| 回环网关 | `src/shim.ts` | 进程内 `DoubaoShim`：随机端口 `127.0.0.1` HTTP 监听、每进程共享密钥常量时间校验、严格 Host/Origin 回环门禁；对外提供 `GET /healthz`、`GET /v1/models`、`POST /v1/chat/completions`、`POST /v1/responses`（流式 SSE 与非流式 JSON）；账号池预选 + 失败冷却/自动换号（`src/account-pool.ts`、`src/account-pool-store.ts`、`src/schedule.ts` 倍率定时刷新）。可选的本地持久网关由 `createOptionalLocalProxy` 暴露同一 handler。 |
| 模型适配 | `src/adapter.ts` | 原生 `dsh-llm-pi-ai` Adapter：惰性解析 pi-ai peer，运行时注入 `createProvider` / `openAICompletionsApi` / `PiAiAdapter`；`ctx.llm.registerAdapter` + `registerConfigurableProviders` + `registerModelDiscovery`。pi-ai 永不静态导入，CLI 与浏览器在 peer 缺失时仍可用。 |
| 模型目录 | `src/catalog.ts` + `src/catalog-sync.ts` | 21 个实测模型的兜底 roster（仅在实时目录读取成功前兜底）；实时 `GET /chat/` 的 `_ROUTER_DATA` 解析模型、倍率、上下文窗口与推理档；单飞刷新与成功率缓存，失败降级不阻塞宿主。 |
| 工具调用 | `src/tool-recovery.ts` | 上游此路径无原生 OpenAI function calling：用文本桥协议声明工具并解析模型输出为结构化 `tool_calls`，支持流式缓冲、代码围栏忽略、工具名近似纠正与 MCP 工具 schema 预算。 |
| 多模态 | `src/image-upload.ts` + `src/image-tool.ts` | 4 步 S3 V4 签名上传后转成豆包嵌套 attachment 供识图；可选豆包生图工具。 |
| 会话复用 | `src/conversation-reuse.ts` + `src/conversation-lease.ts` | 多轮请求按“已稳定前缀”哈希复用上游会话；一次性临时会话登记租约并在启动时按预算清理服务端孤儿会话。 |
| 额度保护 | `src/quota-wall.ts` | HTTP 200 响应体里的中文额度墙拦截与流式前缀探针，避免把额度耗尽文案当正常回复。 |
| 只读签到 | `src/checkin.ts` | “方案一”只读签到：仅查询活动详情并落无 token 的本地每日回执，可选一键拉起电脑版由用户本人签到；绝不发签到/领奖写请求。 |
| 手动过验证 | `src/verify.ts` | 用户点击“过验证”才打开隔离浏览器窗口，把保管库 Cookie 注入 `.doubao.com` 后由用户手动完成验证。 |
| 搜索/诊断 | `src/web-search.ts` + `src/diagnostics.ts` + `src/errors.ts` | 可选豆包联网搜索 provider；请求级诊断脱敏落盘；统一错误分类与中文提示。 |
| 路由层 | `src/status-routes.ts` | 14 条硬化 `webServer` 路由：统一 `raw()` 包装做方法门禁、Host/Origin 回环校验、POST 写头 `x-dsh-doubao-write` 存在性校验（客户端统一发送 `1`）、请求体上限、`safeMessage` 脱敏、`ctx.effect` 统一释放。 |
| 客户端 | `src/client/*` | 四栏设置页（`accounts` / `models` / `capabilities` / `diag`），通过 `settings.section` 注入；`__ModuleLoader__` 具名导出 `name / inject / apply`。 |
| CLI | `src/bin.ts` | `doctor` / `status` / `logout` 三个子命令，只读诊断不推理、不耗积分。 |

## v2 核心能力

### DSH 原生设置页与账号池

- 原生设置分区 `dsh-connect-doubao`，四栏：**账号**（账号池、扫码、粘贴 Cookie、导入导出、过验证、切换/移除）、**模型**（目录、启用、倍率、推理档、上下文预算、测速）、**能力**（生图工具、联网搜索、额度胶囊、侧边栏入口、本地网关、图标皮肤）、**诊断**（状态、冷却、徽标注册、刷新间隔）。
- 账号池可多账号入池、排序、启用自动换号、设置额度安全线、探测目标模型并批量测试；额度耗尽/冷却时自动切换下一个可用账号。
- 主界面/输入框额度胶囊展示 5 小时、7 天、套餐、月等多窗口余额与重置倒计时，支持本轮消耗与快速切换账号；模型标签仅注册 keyed 槽位的 `doubao` provider key，single/list/chain 槽位不占位，保留宿主/WorkBuddy 徽标。

### 扫码登录 + 粘贴 Cookie 导入

- **扫码登录**：设置页发起 OAuth，自动弹出独立登录浏览器窗口，在隔离 Chromium/Edge 中使用独立调试端口与临时 profile 完成扫码；成功后自动回填账号。10 分钟过期，可取消。
- **粘贴 Cookie 极速登录**：设置页扫码区下方的“粘贴 Cookie 导入”区域为脱敏密码输入框（placeholder「从浏览器开发工具复制 Cookie 请求头粘贴到此处」），点击「导入 Cookie」调用 `POST /plugins/dsh-connect-doubao/auth/cookie`。服务端先 `parseCookieHeader` 预校验（去 `Cookie:` 前缀/引号/换行，拆分 `k=v`，至少含 `sessionid` 或 `sid_guard`），再交 `deps.importCookie`；响应只返回脱敏后的 `{ ok, accountId?, nickname? }` 或 `{ ok: false, error }`，**绝不回显任何明文 Cookie/Token**。成功后清空输入框、提示成功并刷新账号列表；失败给出清晰错误。路由复用 loopback + 写头双守卫，缺失/非法输入返回 400。

### 21+ 实时模型与倍率/推理档

- 启动及手动刷新时从登录后 `GET /chat/` 的 `_ROUTER_DATA` 提取实时模型菜单（`brief_list` 失败时回退聊天页），读取真实 `model_item_key`、积分倍率、倍率窗口、上下文窗口与可选推理档（`minimal`/`low`/`medium`/`high`/`xhigh`/`max`）。
- 兜底目录只包含 21 个实测模型（无占位模型名）；用户启用项、图片输入、上下文预算、默认推理档独立保存，目录刷新不丢选择。
- 倍率自动刷新可选 1/3/6/12/24 小时档（默认 6 小时），当前由宿主内固定间隔定时器驱动，失败后下周期重试；`src/schedule.ts` 另提供失败重试阶梯（5/15/60 分钟）、抖动（上限 15 分钟）与 429 `Retry-After` 限速暂停的纯规则函数，尚未接入自动刷新定时器。账号积分、套餐名与到期时间按真实 payload 归一化。

### 工具调用

- 上游 Chat 路径没有原生 function calling。本插件在系统提示中声明可用工具（OpenAI `tools`/`tool_choice`、Responses `tools` 均会映射），模型以 `<<<DSH_TOOL_CALL>>>{"name":"...","arguments":{...}}<<<END_DSH_TOOL_CALL>>>` 标记输出调用；`ToolRecoveryStream` 流式缓冲不完整标记，只对完整闭合且已声明的工具发结构化 `tool_calls` 增量，普通文本零侵入透传。
- 兼容多种历史模型输出格式（fenced JSON、截断 JSON、裸 name/arguments、多格式 envelope），忽略 markdown 代码围栏和行内代码中的示例标记，对单字符拼写偏差做近似工具名纠正；MCP 工具 schema 受 80000 字符预算裁剪。
- `POST /v1/responses` 同时支持非流式 `output`（`function_call` 项）与流式 `response.output_item.added` / `response.function_call_arguments.delta` / `response.output_item.done` / `response.completed` 事件序列。

### 4 步 S3 V4 多模态识图

- `image-upload.ts` 仅依赖 `node:crypto` 与 `fetch` 完成豆包四步上传：① `POST /alice/resource/prepare_upload` 取上传凭据；② `GET ApplyImageUpload`（AWS S3 V4 签名）取 `UploadHosts`/`StoreUri`/`SessionKey`；③ `POST /upload/v1/<StoreUri>` 携带 `Authorization` 与 `Content-CRC32`（IEEE，小写 8 位 hex）上传二进制；④ `POST CommitImageUpload` 得到最终 image uri，转为豆包要求的嵌套 attachment 对象（非扁平字段）。
- 仅接受 PNG/JPEG/WEBP/GIF（magic bytes 嗅探并读尺寸），单图上限 20 MiB；`AbortSignal` 贯穿四步，任一步上游失败返回明确 400 错误。
- 模型目录中可逐模型开启“图片输入”；`imageModelIds` 与 `imageSelectionExplicit` 控制识图路由，识图请求以豆包要求的嵌套 attachment 结构上传图片。

### 多轮会话复用

- `conversation-reuse.ts` 用 `settledPrefix` 丢弃最后一条 assistant 回复及其后消息，再对“已稳定前缀”计算 `conversationKey`，解决“本轮 query 列表”与“落盘完整列表”哈希必不匹配的问题；`tool_call` 数量参与 key。命中后向上游复用会话，减少重复上下文传输。
- 记录原子写入（`.part` + rename）到 `contexts/<accountHash>/<key>.json`，带 TTL 与容量上限；损坏 JSON 自愈删除，淘汰回调抛错不阻塞本地文件删除。
- `conversation-lease.ts` 管理一次性临时会话（`conversation_type=3`）：正常结束后调用 `cmd 4171` 删除服务端会话；启动清理受 3 秒预算、最多 8 条记录/5 页约束，跳过存活 PID（宽限期）与 7 天前记录，坏文件自愈，传输错误吞掉不阻塞启动。

### HTTP 200 额度墙拦截

- 豆包在额度耗尽时仍返回 HTTP 200，正文是助手消息形式的“近 7 天免费额度已用完，预计 12月11日 19:57 恢复”等文案。`quota-wall.ts` 用双条件规则识别：耗尽文案必须出现在头部 40 字符内，且恢复类措辞必须落在 120 字符窗口内；避免把普通提到“额度”的回复误判。
- 流式响应用前缀探针最多暂扣 200 字符：普通回复在首个不匹配字符即放行（零延迟）；确认额度墙后不当作正常回复，改抛带重置时间的额度错误，由账号池对该账号冷却至恢复时刻并自动换号。
- 重置时间按北京时间（UTC+8）解析，支持跨年与多种日期写法。

### 只读签到 + 一键拉起电脑版

- 采用“方案一”只读签到：只调用活动详情查询解析 `daily_signin` 任务（`task_status === 2` 为可领），在本地 `checkin-receipts.json` 写不含 token 的每日回执（仅日期、连续天数、积分、时间），今日已签时直接短路不发上游请求。
- 检测到“今日未签 · 可领 N 额度”时，卡片按钮为「去电脑版签到」：`POST /checkin/launch` 仅以 detached 方式拉起本机豆包电脑版（候选路径 `%LOCALAPPDATA%\Doubao\Doubao.exe`、`%LOCALAPPDATA%\Programs\Doubao\Doubao.exe`、`%PROGRAMFILES%\Doubao\Doubao.exe`），由用户本人在官方客户端完成签到，之后在插件中点刷新更新额度。
- **安全边界**：插件绝不 POST 任何签到/领奖写接口（`/alice/ug/campaign/landing/checkin`、`item/reward/claim/` 等），测试中有专门 SAFETY 断言。非 Windows 或缺 exe 返回 `launched:false` 及原因，不抛异常。

### 手动「过验证」窗口

- 当上游返回语义验证挑战（如 `710022004`）时，设置页账号行提供「过验证」按钮，**只有用户手动点击**才会 `POST /verify/open` 打开验证窗口；插件不自动触发、不后台过验证。
- 窗口为隔离 Chromium/Edge + 独立调试端口 + 临时 profile，经 CDP `Network.setCookie` 把该账号保管库 Cookie 注入 `.doubao.com`（先注入后导航），由用户手动完成验证；按 `accountId` 去重防重复开窗，浏览器进程退出即释放登记。明文 Cookie 只存在于 CDP 通道，不出现在返回值、日志或错误信息中。

### 本地网关：`/v1/chat/completions` + `/v1/responses`

- 进程内回环 shim 始终提供 OpenAI 兼容接口（DSH 适配器本身也走它）；除此之外，可在设置 → 能力中打开「本地反向代理网关」，把同一 handler 暴露到固定地址用于外部工具/脚本调用。
- 配置项 `localProxy`：`enabled`（默认 `false`）、`host`（默认 `127.0.0.1`）、`port`（默认 `18765`）。默认关闭，不额外开端口；启用后仍受 shim 的 Host/Origin 回环校验与每进程共享 Bearer 密钥校验。
- 端点：`GET /healthz`、`GET /v1/models`、`POST /v1/chat/completions`、`POST /v1/responses`。`/v1/responses` 支持 string/array input、`input_image`、`function_call_output`、`instructions`、`tools`/`tool_choice`、`stream` 与 `usage` 映射。
- 模型列表来自当前模型目录（`owned_by: "doubao"`）；`/v1/chat/completions` 可选 `model`、`stream`、`max_tokens`、`thinking`/`reasoning_effort`、`tools`、`tool_choice` 等，由适配层透传。

### CLI：`doctor` / `status` / `logout`

```powershell
node lib/bin.js doctor --json      # 凭据库/账号/路由诊断（只读，不推理、不消耗积分）
node lib/bin.js status --json      # 登录状态与账号摘要（只读）
node lib/bin.js logout             # 默认 dry-run，仅打印将删除的 .doubao-vault/
node lib/bin.js logout --confirm   # 真正删除本插件自己的 .doubao-vault/，不触碰外部文件
```

- `doctor` / `status` 默认输出人类可读文本，加 `--json` 输出单个不含密钥的 JSON 文档（`schemaVersion: 1`）；`logout` 不接受 `--json`。
- 凭据库路径与插件一致：`<DSH_HOME>/.doubao-vault/`（未设置 `DSH_HOME` 时为 `~/.dsh/.doubao-vault/`），不随当前工作目录变化。
- 注意：`doctor` 的 `routes` 字段是静态声明，不能证明宿主运行态路由已挂载；以实际 HTTP 探测为准。

## 14 条硬化 `webServer` 路由

前缀均为 `/plugins/dsh-connect-doubao`：

| # | 路径 | 方法 | 说明 |
| --- | --- | --- | --- |
| 1 | `/usage` | GET | 积分/用量概览（`?detail=fast` 轻量档；含只读签到状态） |
| 2 | `/account-credits` | GET | 账号积分读数 |
| 3 | `/accounts/refresh` | POST | 刷新账号（资料、到期、额度） |
| 4 | `/models/refresh` | POST | 刷新模型目录 |
| 5 | `/models/multipliers` | POST | 刷新积分倍率 |
| 6 | `/probe` | POST | 模型/账号探针 |
| 7 | `/tps` | POST | 生成速度采样 |
| 8 | `/pool` | GET / POST | 账号池状态与操作（`action=state/activate/...`） |
| 9 | `/__save` | GET / POST | 读取/写入白名单配置（`WRITABLE_FIELDS` 封闭集合） |
| 10 | `/oauth` | POST | 扫码登录开始/轮询/取消 |
| 11 | `/transfer` | POST | 账号包预览/导入/导出（预览脱敏，导出为本机备份） |
| 12 | `/checkin/launch` | POST | 仅拉起本机豆包电脑版（不代签、不领奖） |
| 13 | `/verify/open` | POST | 用户手动触发过验证窗口（可带 `accountId`） |
| 14 | `/auth/cookie` | POST | 粘贴 Cookie 头导入登录；请求 `{ cookie }`，响应只含脱敏摘要 |

## 四栏设置页与槽位矩阵

设置分区 id `dsh-connect-doubao`，四栏：**账号**、**模型**、**能力**、**诊断**。

| 槽位 | 用途 |
| --- | --- |
| `settings.section` / `settings.section.icon` | 四栏设置页与导航图标 |
| `conversation.input.right` | 输入框右侧积分胶囊（`ComposerCreditsGate`，按 provider 门控） |
| `conversation.composer.dock` | 统计区积分胶囊 |
| `conversation.chat.assistant-actions` | 助手回合积分读数 |
| `conversation.input.model.label` | 模型名标签（低优先级；仅 keyed 槽位注册 `doubao`） |
| `shell.quota-notice` | 配额提示位（声明不接管） |
| `main`（key `dsh-connect-doubao`） | 独立整页面板 |
| `sidebar.panellist` | 可选侧栏入口（`sidebarPanel` 开关） |

## 安装

正式发布版可直接从 GitHub 安装：

```powershell
dsh plugin add github:MengBad/dsh-connect-doubao
```

如需锁定到本次发布版本：

```powershell
dsh plugin add github:MengBad/dsh-connect-doubao#v2.0.0
```

也可从 GitHub Releases 下载 `dsh-connect-doubao-2.0.0.tgz` 后本地安装：

```powershell
dsh plugin add .\dsh-connect-doubao-2.0.0.tgz
```

装完后需**重启 DSH Desktop** 才生效。安装前请自行备份 profile 的 `package.json` 与 `cordis.patch.yml`；安装只写 desktop profile 的 `package.json`（`dependencies` + `dsh.profile.bundles`）。宿主运行期间可能自行回写 `cordis.patch.yml`（默认模型、记忆插件配置等），回滚时请只回退与 doubao 相关的差异，不要整文件覆盖。

## 本地网关调用示例

```powershell
# 先在 设置 → 豆包 → 能力 打开「本地反向代理网关」，密钥即 shim 的每进程 Bearer token
curl.exe -N http://127.0.0.1:18765/v1/chat/completions `
  -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" `
  -d '{"model":"<MODEL_ID>","stream":true,"messages":[{"role":"user","content":"你好"}]}'

curl.exe http://127.0.0.1:18765/v1/responses `
  -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" `
  -d '{"model":"<MODEL_ID>","stream":false,"instructions":"简洁回答","input":"你好"}'
```

模型 ID 可通过 `GET /v1/models` 查看，或直接使用 DSH 模型目录里的豆包模型选择器。

## 开发与验收

```powershell
npm run check          # typecheck（host + client）+ tsdown 构建 + vitest 全量
$env:ELECTRON_RUN_AS_NODE='1'; & $env:DSH_NODE_EXECUTABLE scripts/live-routes.mjs
```

`live-routes.mjs` 在独立临时 `HOME`/`DSH_HOME` 中加载宿主真实的 `@deepseek-ai/dsh-host-webserver`，直接挂载 `lib/index.js` 的 `apply()` 并通过真实 HTTP 驱动断言，结束后在 `finally` 中释放 effect、关闭 shim 与 WebServer 并删除临时目录。

## 隐私边界与已知限制

- **Cookie/Token 不回显**：原始 Cookie 只经 HTTPS 发往豆包上游或写入本机保管库；`/auth/cookie`、`/verify/open`、`/checkin/*` 的响应、错误消息与诊断落盘均不含明文凭据（诊断目录落盘前统一脱敏，深度与大小受限）。
- **本机保管库**：`index.json` 仅存账号元数据（不透明度、昵称、到期、来源摘要），Cookie 密封在 `<accountId>.dpapi`。Windows CurrentUser DPAPI 绑定当前 Windows 用户，换机/换用户/密文损坏无法解密；此时请移除该账号后重新扫码或粘贴 Cookie 登录。凭据文件缺失、解密失败、JSON 损坏、缺少 `sessionid`/`sid_guard` 分别有明确中文提示。
- **身份隔离**：每个账号的凭据与来源指纹成套保存、成套使用；网页身份与桌面身份绝不混用；导出账号包仅用于本机备份/迁移，请妥善保管导出文件。
- **仅本机回环**：status 路由与 shim 默认只接受回环 Host/Origin，非回环一律 403；写类 POST 路由需携带非空的 `x-dsh-doubao-write` 写头（服务端只校验其存在，客户端统一发送 `1`），本地网关 POST 还需合格 Bearer。请勿将本地网关暴露到公网或不可信局域网。
- **无绕过付费能力**：本插件不破解配额、不绕过付费墙；积分与倍率来自上游实际响应，额度耗尽时按上游给出的恢复时间冷却。签到功能严格只读，过验证仅由用户手动在独立浏览器窗口完成。
- **上游协议易变**：协议为豆包网页端自有帧格式，可能随官方版本变化而失效；本插件不保证长期兼容。模型目录以实时 `_ROUTER_DATA` 为准，兜底目录为 2026-12-15 实测快照。
- **非官方**：本项目与豆包/字节跳动官方无关，非官方客户端；使用即表示你自行确认符合目标服务条款并自行承担账号风险。
- **宿主集成**：不修改宿主全局默认模型，仅注册 `doubao` provider 并支持显式切换；本地网关默认关闭，不额外监听端口。

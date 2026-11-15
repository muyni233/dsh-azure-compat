[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

# dsh-azure-compat

为 **DeepSeek Harness 0.2.2-rc.3** 添加按供应商控制的 **Azure 跨资源历史兼容** 开关。

解决切换 Azure 资源、或同一中转供应商在后台切换资源后，OpenAI Responses 历史中的资源绑定 ID / 加密推理无法重放的问题。**这是兼容降级，不是解密、权限授权或 CORS 修复，也不保证恢复所有历史。**

## 安装与使用

在 **插件 → 添加插件** 中输入：

```text
github:muyni233/dsh-azure-compat
```

也可选择本插件的本地目录安装。

1. 安装并启用插件。
2. 打开 **设置 → 模型 → 编辑供应商 → 自定义设置**。
3. 打开 **Azure 跨资源历史兼容**，点击原生 **应用**。**取消**会丢弃草稿。
4. 该供应商后续的 **HTTP OpenAI Responses** 推理请求生效，不需要修改 API 地址或密钥。新供应商请先创建，再编辑开启。

**默认全部关闭**，不自动修改任何现有供应商。配置按 provider route ID 保存，在当前 profile 的所有会话间共享；并发请求按各自请求开始时的开关隔离。关闭开关后，后续请求保持原样；已发出的请求不会回滚。

可以与 **dsh-codex-ua 1.1.1** 同时使用，两者开关独立。本插件保留已有 Codex UA 卡片组件，不修改该插件的文件。当前 DSH 的卡片扩展是单个 keyed slot，因此对不支持安全组合的复杂第三方卡片扩展会保留原界面并显示提示，不强行覆盖。

## 剥离后的提示

实际清理历史后，聊天中会显示一条与原生压缩提示一致的可展开行：

> 已处理 Azure 跨资源历史 · 本地记录未改动

- 同一回合合并一条，不会每个步骤刷屏；展开可查看已记录的请求数和剥离次数。
- 只有真正移除了历史推理项、资源 ID 或加密字段才显示；仅移除 `include` 选项不算历史剥离。
- 提示在请求完成记录落盘后出现，随现有会话记录保留，可在刷新、恢复、分叉后重建；旧版本未记录的数据不猜测补齐。
- 计数表示当前已加载记录中的**处理次数合计**，同一历史可能被多次请求重放，不代表唯一条数。
- 提示只说明请求体已做兼容处理，**不是上下文压缩，也不保证上游请求成功**；失败仍保留原有错误。硬取消或进程退出导致没有完成记录时，可能没有提示。
- 仅在现有请求完成元数据中记录计数和随机请求去重标识，不写入原文、密文、旧资源 ID、地址或密钥；不新增模型消息，也不伪造压缩事件。

## 清理规则

仅在选中供应商的推理作用域内、目标 endpoint 范围中的 `POST .../responses` JSON 请求上处理：

- 整体移除历史 `type: "reasoning"` item，避免留下 Azure 无法接受的空加密推理壳。
- 对**有可重放正文**的 message、function/custom tool call 及其 output，只移除 item 顶层的 `id` / `encrypted_content`。合法的 `msg_`、`fc_` 前缀同样可能绑定旧资源。
- 从 `include` 精确过滤 `reasoning.encrypted_content`，其他 include 项与顺序不变。
- 保留普通文本、图像、工具名称、参数、结果、剩余 item 顺序以及 `call_id` 配对；**不递归删除业务 JSON 的同名键，不解析或改写 arguments/output 里的 JSON 字符串**。
- 保留顶层 `reasoning`（effort/summary 等）、`model`、`tools`、`tool_choice`、`store`、`stream` 和其他生成参数，不关闭新一轮思考。

### 不会静默丢失唯一上下文

遇到以下情况会明确报错，而不是删除唯一载荷再伪装成“修复成功”：

- 非空 `previous_response_id`、服务端 `conversation` 或 `item_reference`，没有可信完整本地历史的展开证据；即使存在完整的一组工具调用，也不能证明更早目标已重放。
- 加密子 agent 任务、加密 tool output content part，或 `compaction` / `context_compaction` 等未知 opaque 历史。
- 仅有 ID、没有可重放正文的已知 item；清理后整个 input 会变空。

这些情况请回到原资源，或在完整明文历史/摘要基础上继续；也可关闭此开关。插件不会自动访问旧资源、补取历史、跨供应商切换或增加重试。

## 实现与边界

- **参考模式**：参考 `dsh-codex-ua` 的 `llm/stream` + `AsyncLocalStorage` + Undici dispatcher 方案。只改本次请求的出站副本，不改冻结的请求 options、会话 JSONL/数据库、认证头或全局 `fetch`。
- **代理与共存**：组合现有 dispatcher，保留 DSH 的代理、连接池和 Codex UA；卸载不关闭共享池，也不覆盖后来安装的 dispatcher。
- **响应**：不缓冲或重放模型输出，SSE/非流式响应由原 SDK 处理。请求中的 `stream: true/false` 均可清理，但请求必须经过 DSH pi-ai 推理作用域。
- **范围**：不处理模型发现、Chat Completions、Anthropic、Gemini、WebSocket、`/responses/compact`、官方 DeepSeek 独立适配器、或绕过全局 Undici dispatcher 的自定义传输。自定义中间件在同一推理作用域和目标 endpoint 内发出的同类 Responses POST 也会匹配。
- **请求体**：支持 JSON 字符串、字节和异步字节流，最多 **64 MiB**；过大、压缩或不可读取的自定义 body 会报错。变换后由 Undici 重新决定 HTTP 长度；其他请求头保持不变。
- **界面**：精确适配 DSH **0.2.2-rc.3** 的原生编辑器结构，仅插入插件自己的 React portal，不移动宿主节点、不修改宿主事件、不使用 React 私有 API。升级 DSH 后需重新核验，不能据开关注册就断言视觉位置正确。
- **保存**：原生供应商应用成功后，再通过 DSH 的 `settings.mutate` 保存本插件配置，两者**不是原子事务**。后一步失败会显示提示并保留草稿，重新编辑应用可重试；并发冲突不会静默覆盖配置。

**代价：** 开启后可能损失加密推理连续性、历史 reasoning summary 和 prompt-cache 命中。这是主动兼容模式，适用于确实发生跨资源历史错误的路由，建议只对所需供应商开启。

## Agent 工具

`azure_history_compat` 与 UI 使用同一个 DSH 配置操作：

```js
// 列出当前供应商的开关
azure_history_compat({})
// provider 是路由 ID，不是模型名或显示名称
azure_history_compat({ provider: "your-azure-route", enabled: true })
azure_history_compat({ provider: "your-azure-route", enabled: false })
```

配置命名空间为 `azure-history-compat`，配置结构为 `providers: { "provider-id": true }`。不存放密钥，也不包含全局强制开启开关。

## 开发与验证

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run build
pnpm run check
pnpm test
pnpm pack
```

[运行时集成测试](<test/runtime-integration.mjs>) 使用当前安装的 DSH pi-ai 适配器和真实 HTTP 接收端，仅合成凭据和本机地址；需在设置 `DSH_INSTALL_DIR`、`ELECTRON_RUN_AS_NODE=1` 后通过安装的 Electron 运行。测试不访问生产 Azure，不更改用户供应商。

未使用真实 Azure 凭据进行远端验证；浏览器视觉、原生应用/取消交互及浅色/深色展示需在对应版本的已连接 DSH 页面核验。

## 参考与区别

- [CC Switch issue #8877](<https://github.com/farion1231/cc-switch/issues/8877>)：供应商级主动兼容提议与上下文保护边界。
- [CC Switch 修复 96f01af](<https://github.com/farion1231/cc-switch/commit/96f01af07fddc80790c2fe4fd80c4a073a06074a>)：其发布方案是错误触发后对同供应商清理重试一次；**本插件按用户要求采用显式开关，主动清理，不新增自动重试**。
- [codex-api-compat 固定版本](<https://github.com/Lester0504/codex-api-compat/blob/fce8f0217307638a603a1c4db3a5cb38255edc5f/server.mjs>)：仅借鉴方向，不复制会误删业务 JSON、无条件去除远端历史引用的递归算法。
- [dsh-codex-ua](<https://github.com/muyni233/dsh-codex-ua>)：参考开关位置、应用/取消流程、配置与传输作用域设计。

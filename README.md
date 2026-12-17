# ![](icon.svg) dsh-azure-compat

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 添加按供应商控制的 **Azure 跨资源历史兼容** 开关，解决切换或轮换 Azure 资源后 OpenAI Responses 历史因资源绑定 ID / 加密推理无法重放的问题。

`DSH ^0.3.0-rc.3` · `按供应商控制` · `OpenAI Responses` · `默认关闭`

## 安装与使用

在 **插件 → 添加插件** 中输入（或选择本地目录安装）：

```text
github:muyni233/dsh-azure-compat
```

1. 启用插件后，打开 **设置 → 模型 → 编辑供应商 → 自定义设置**（新供应商需先创建再编辑）。
2. 开启 **Azure 跨资源历史兼容**，点击 **应用** 保存（**取消** 丢弃草稿），后续该供应商的 HTTP Responses 推理请求即生效。

## 功能说明

仅在已开启供应商的推理作用域内匹配目标 endpoint 的 `POST .../responses` JSON 请求：

| 请求字段 / 历史项 | 处理策略 |
| --- | --- |
| 历史 `reasoning` 项 | 整体移除，避免留下空加密推理壳 |
| 有正文的 `message` / 工具调用与输出 | 仅移除顶层 `id` 与 `encrypted_content`，保留正文、图像、工具参数与 `call_id` 配对 |
| 顶层 `include` | 过滤 `reasoning.encrypted_content`，其余项不变 |
| 顶层生成与推理参数 | 保留 `reasoning`、`model`、`tools`、`stream` 等，不关闭新一轮思考，不改写业务 JSON 字符串 |

- **拒绝静默丢弃上下文**：遇到非空 `previous_response_id` / `conversation` / `item_reference`、加密子任务或加密工具输出、`compaction` 等未知块，或清理后 `input` 为空时直接报错中止。
- **聊天清理提示**：实际剥离历史字段后，每回合合并显示一条可展开提示（`已处理 Azure 跨资源历史 · 本地记录未改动`），仅保存统计计数，不记录原文、密文或旧 ID。

## 配置与边界

Profile 配置命名空间：`azure-history-compat`

| 配置键 | 默认值 | 说明 |
| --- | --- | --- |
| `providers` | `{}` | 各供应商路由 ID 的开关状态（`Record<string, boolean>`） |

- **兼容定位**：属于显式降级兼容，非解密或权限授权；开启后可能损失推理连续性与缓存命中，建议仅对发生跨资源报错的路由开启。
- **传输范围**：仅改写出站请求副本（JSON 请求体上限 `64 MiB`），不改本地会话记录；不含模型发现、Chat Completions、Anthropic、Gemini、WebSocket、`/responses/compact`、官方 DeepSeek 独立适配器或私有 dispatcher。
- **保存与上下文**：非原子保存（失败会提示并保留草稿）；不注册模型工具，清理提示仅供用户查看。

## 开发

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run build
pnpm run check
pnpm test
```

## 参考

- [CC Switch #8877](https://github.com/farion1231/cc-switch/issues/8877) / [96f01af](https://github.com/farion1231/cc-switch/commit/96f01af07fddc80790c2fe4fd80c4a073a06074a)：本插件采用显式开关主动清理，不引入报错后自动重试。
- [codex-api-compat](https://github.com/Lester0504/codex-api-compat/blob/fce8f0217307638a603a1c4db3a5cb38255edc5f/server.mjs)：仅借鉴思路方向，不使用递归删键或无条件移除远端引用的做法。

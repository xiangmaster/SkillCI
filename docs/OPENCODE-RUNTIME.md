# OpenCode 运行时调研与第二阶段设计

目标是让 Skill 维护者能解释一次失败发生在哪一步，并验证修改后能否恢复。先用官方扩展点实现一条可验证的链路，保留 CLI 作为兼容路径。阶段二不依赖维护 OpenCode 分支。

> 实现更新　正式执行默认切换到 SDK。以下现状与探针描述保留调研时的状态。当前用法见 [轨迹](TRACE.md) 和 [配对选测](PAIRED.md)。

## 依据和适用范围

- [v1.19.0](https://github.com/anomalyco/opencode/tree/733b2c627e5aec39cb33cc22373bdce33053ef2c) 是已有在线基线版本。[v1.18.35](https://github.com/anomalyco/opencode/tree/53d1eabb61e21162157817bf677da0a4ad3332e3) 作为兼容版本。本机两个二进制均已独立运行，以每次进程实际输出的版本为准。
- 对照发布源码，两版的 session/tools.ts、session/llm/request.ts、session/system.ts、session/processor.ts、skill/index.ts、tool/skill.ts、plugin/index.ts、插件入口和 SDK v2 生成客户端文件一致。下文链接固定在 1.19.0。早期[技术调研](TECHNICAL-DESIGN.md)引用了另一个开发分支快照，不能跨版本套用 Skill 参数或包路径。
- 现状见 [baseline.ts](../src/baseline.ts)、[hook.mjs](../src/hook.mjs)、[trace.ts](../src/trace.ts)。项目启动 opencode run，插件写 JSONL。回放结合 Hook 与 CLI，工具序列对齐使用 CLI 事件。早期 DeepSeek 批次没有 Hook 记录。下面的探针只在临时副本运行，产品功能进度以 [PLAN](../PLAN.md) 为准。

## 1. 源码调用路径

### 会话和执行

[run.ts](https://github.com/anomalyco/opencode/blob/733b2c627e5aec39cb33cc22373bdce33053ef2c/packages/opencode/src/cli/cmd/run.ts#L795-L875) 自己也通过 SDK 订阅事件、处理权限并发送 prompt。改用 SDK 的直接收益是 SkillCI 可以管理单个 session 的状态、权限、取消和断线恢复。模型选择、工具决策和下一轮循环仍由 OpenCode 执行。

[SDK v2 客户端](https://github.com/anomalyco/opencode/blob/733b2c627e5aec39cb33cc22373bdce33053ef2c/packages/sdk/js/src/v2/gen/sdk.gen.ts#L3362-L4145) 暴露 session.create、status、messages、prompt、abort、promptAsync。[服务端异步提交](https://github.com/anomalyco/opencode/blob/733b2c627e5aec39cb33cc22373bdce33053ef2c/packages/opencode/src/server/routes/instance/httpapi/handlers/session.ts#L311-L331) 在后台运行，提交成功只确认接收。[取消入口](https://github.com/anomalyco/opencode/blob/733b2c627e5aec39cb33cc22373bdce33053ef2c/packages/opencode/src/server/routes/instance/httpapi/handlers/session.ts#L227-L238) 进入 [SessionRunState.cancel](https://github.com/anomalyco/opencode/blob/733b2c627e5aec39cb33cc22373bdce33053ef2c/packages/opencode/src/session/run-state.ts#L77-L86)。[事件服务](https://github.com/anomalyco/opencode/blob/733b2c627e5aec39cb33cc22373bdce33053ef2c/packages/opencode/src/server/routes/instance/httpapi/handlers/event.ts#L29-L82) 为连接建立实时队列，按目录和工作区过滤。未发现按游标重放历史的逻辑。SDK 重连不能保证事件完整。

[SDK 启动器](https://github.com/anomalyco/opencode/blob/733b2c627e5aec39cb33cc22373bdce33053ef2c/packages/sdk/js/src/v2/server.ts#L22-L46) 直接启动 PATH 中的 opencode，继承进程环境。SkillCI 应自己启动独立的 serve 子进程，固定二进制和工作目录，使用临时 HOME、受限环境、回环地址、动态端口和随机认证。后端用 createOpencodeClient 连接。浏览器只访问 SkillCI，认证信息和供应商凭据不进页面。每次试验单独回收，先不引入跨项目共享服务池。独立目录无法提供容器级安全隔离。

### Skill 怎样进入模型上下文

| 用户想确认的事实 | 可用证据 | 不能据此推出 |
|---|---|---|
| 项目提供了哪些 Skill | SkillCI 清单及哈希 | 已注册 |
| OpenCode 注册了哪些 | [app.skills()](https://github.com/anomalyco/opencode/blob/733b2c627e5aec39cb33cc22373bdce33053ef2c/packages/sdk/js/src/v2/gen/sdk.gen.ts#L587-L615) 对应 [skill.all()](https://github.com/anomalyco/opencode/blob/733b2c627e5aec39cb33cc22373bdce33053ef2c/packages/opencode/src/server/routes/instance/httpapi/handlers/instance.ts#L80-L88)，区分内置与用户项 | 当前 Agent 有权看到全部项 |
| 本轮系统提示含哪些候选 | [Skill.available](https://github.com/anomalyco/opencode/blob/733b2c627e5aec39cb33cc22373bdce33053ef2c/packages/opencode/src/skill/index.ts#L310-L336) 按 Agent 权限过滤，[SystemPrompt.skills](https://github.com/anomalyco/opencode/blob/733b2c627e5aec39cb33cc22373bdce33053ef2c/packages/opencode/src/session/system.ts#L107-L119) 还检查工具是否被禁用。[prompt.ts](https://github.com/anomalyco/opencode/blob/733b2c627e5aec39cb33cc22373bdce33053ef2c/packages/opencode/src/session/prompt.ts#L1255-L1283) 拼装后，在 [system.transform](https://github.com/anomalyco/opencode/blob/733b2c627e5aec39cb33cc22373bdce33053ef2c/packages/opencode/src/session/llm/request.ts#L57-L79) 提取候选名称和描述摘要 | 最终网络请求逐字相同，或模型已经阅读并采纳 |
| 是否尝试及成功加载 | before 记录目标，结合 [Skill 工具](https://github.com/anomalyco/opencode/blob/733b2c627e5aec39cb33cc22373bdce33053ef2c/packages/opencode/src/tool/skill.ts#L21-L70) 的权限检查、成功终态和 metadata.name | 只有工具请求就加载成功 |
| 指令是否影响结果 | 对照后续工具调用、产物、文件差分及有无 Skill 的配对试验 | 模型内在动机，或单次运行的因果结论 |

[同名注册](https://github.com/anomalyco/opencode/blob/733b2c627e5aec39cb33cc22373bdce33053ef2c/packages/opencode/src/skill/index.ts#L123-L140) 会告警并覆盖先前条目。最终注册表不保留完整覆盖链。系统提示 Hook 属于实验接口，输入是字符串数组，可能含用户构造的相似标签。仅匹配已知清单，遇到重复块、无法解析、缺 session 或 Hook 缺失，显示「无法确认」。不要将其判为未曝光。消息变换 Hook 位于模型消息转换前，不能代替系统提示 Hook。记录每次请求的顺序和来源，避免把重试等同于新一轮 Agent 决策。

### 工具干预与错误

[插件类型](https://github.com/anomalyco/opencode/blob/733b2c627e5aec39cb33cc22373bdce33053ef2c/packages/plugin/src/index.ts#L226-L335) 定义接口，[Plugin.trigger](https://github.com/anomalyco/opencode/blob/733b2c627e5aec39cb33cc22373bdce33053ef2c/packages/opencode/src/plugin/index.ts#L284-L299) 顺序等待处理器并返回原输出对象。[内置工具路径](https://github.com/anomalyco/opencode/blob/733b2c627e5aec39cb33cc22373bdce33053ef2c/packages/opencode/src/session/tools.ts#L101-L135) 为 before → item.execute → after → 返回结果。修改共享 args 的字段会影响调用，单独替换包装对象的 args 不保证生效。after 可修改返回内容，已经发生的写操作不会因此撤销。其他工具路径如 MCP、子任务和代码模式需分别验证。

[Processor](https://github.com/anomalyco/opencode/blob/733b2c627e5aec39cb33cc22373bdce33053ef2c/packages/opencode/src/session/processor.ts#L383-L420) 处理 tool-result 和 tool-error，[failToolCall](https://github.com/anomalyco/opencode/blob/733b2c627e5aec39cb33cc22373bdce33053ef2c/packages/opencode/src/session/processor.ts#L186-L207) 将错误写入消息部件。失败可能没有 after。插件 [event](https://github.com/anomalyco/opencode/blob/733b2c627e5aec39cb33cc22373bdce33053ef2c/packages/opencode/src/plugin/index.ts#L254-L262) 异步分发，适合观测，无法可靠地同步拦截。工具成功和失败统一以消息部件终态为准。

## 2. 能力边界

| 需求 | 首选实现和证据级别 | 何时才考虑改核心 |
|---|---|---|
| 会话启动、事件订阅、取消、查询消息 | SDK，已实测。断线后主动查询消息并标记缺口 | 要求服务端持久化、精确重放每条历史事件时 |
| 可见候选、加载路径、模型参数 | 插件 system.transform、chat.params、工具 Hook 加 SDK 终态。候选名称已实测 | 需要结构化的逐项过滤理由、覆盖来源或稳定的轮次关联 ID 时 |
| 模型最终请求 | 受控本地兼容端点可观察实际请求，生产只保留脱敏摘要 | 要求跨供应商统一的最终序列化证据，且没有可用传输层接口时 |
| 拒绝工具、返回异常内容 | before 抛错和 after 修改 output 已实测。插件自定义工具可模拟延迟与固定结果。[tool.definition](https://github.com/anomalyco/opencode/blob/733b2c627e5aec39cb33cc22373bdce33053ef2c/packages/opencode/src/tool/registry.ts#L311-L332) 仅修改工具定义 | 需要让原生工具完全跳过执行同时合成成功结果，且不能替换工具或用测试替身时 |
| 权限控制 | 配置 allow/deny/ask，收到 permission.asked 后校验会话再 permission.reply，默认拒绝。仅源码核对 | 插件类型虽声明 permission.ask，在这两版运行路径未找到对应 trigger。不要依赖它作强制策略 |
| 成本与超时 | before 限制已覆盖工具的尝试次数，SDK 观察已报告用量并取消，进程看门狗兜底 | [agent.steps](https://github.com/anomalyco/opencode/blob/733b2c627e5aec39cb33cc22373bdce33053ef2c/packages/opencode/src/session/prompt.ts#L1277-L1284) 触发末轮提示，不能保证硬上限。精确中止单个原生工具或修改循环退出条件需检查内部调度。精确费用上限还取决于供应商 |
| 文件副作用、Diff、任务选择 | SkillCI 自己完成。文件快照只能证明最终变化，逐步归因需更多工具或文件系统证据 | 无需修改 OpenCode。路径等价性与误报控制留在评测层 |

优先考虑的上游提案是增加只读、结构化的候选选择事件。先用同名覆盖、权限过滤、工具禁用三类最小用例证明现有 Hook 无法区分原因，再与上游讨论。建议字段包括 session、轮次、Skill 标识、阶段、原因码，不携带正文、凭据或绝对路径。尚未提交提案或 PR。

## 3. 两版离线验证

两版都使用临时 HOME 和本地回环服务，未请求外部模型。SDK 客户端由 v1.19.0 的 sdk/js/src/v2/client.ts 及其依赖用 TypeScript 转译。下表是观察结果，非性能基准。

| 探针 | 1.18.35 和 1.19.0 的共同结果 |
|---|---|
| SDK 建立连接，再建会话 | server.connected 后收到匹配 ID 的 session.created，初始 messages 为空 |
| 两个示例 Skill，权限默认拒绝 | app.skills() 返回 ci-diagnosis、log-analysis 和内置 customize-opencode。这里只测注册表 |
| promptAsync 向挂起的回环端点发送请求 | 端点收到 /v1/chat/completions，状态 busy，消息数 2。abort 返回 true，随后状态表不含该 ID，消息含 MessageAbortedError |
| 插件候选观测 | 单独的允许 Skill 的试验中，5 次系统提示均检出 ci-diagnosis |
| 首次 read 故障，第二次改写 | 4 次工具调用，25 条插件记录。call_1 有 before、tool.error，无 after。call_2 有 before、after、tool.completed。后续请求分别包含错误和改写标记，最终产物断言通过 |

### 复核步骤

1. SDK 探针用独立 serve，先订阅 event.subscribe 并等待 server.connected。调用 app.skills 和 session.create。固定唯一 provider 为本机 HTTP 服务，让它接收请求后保持连接。提交 session.promptAsync，等端点收到请求且 status 为 busy，再执行 abort，复查 status 和 messages。最后关闭连接并回收进程。
2. 工具探针在临时副本复用 [demo.ts](../src/demo.ts) 的四步固定脚本 skill → read → read → write。对 [hook.mjs](../src/hook.mjs) 追加下列逻辑，保留原有日志。回环服务只记录请求中两个标记是否出现。原 demo 要求每次调用都有 after，故障试验须改为按成功和错误分别断言。

```ts
// before
if (input.tool === 'read' && input.callID === 'call_1') throw Error('PROBE_BLOCK')
// after
if (input.tool === 'read') output.output = 'PROBE_REPLACED'
// experimental.chat.system.transform
const listed = output.system.join(' ').includes('<name>ci-diagnosis</name>')
```

3. 请求按零起始编号。第 2 个索引首次包含 PROBE_BLOCK，第 3 个索引首次包含 PROBE_REPLACED。固定脚本预先安排了第二次读取和正确写入，只证明错误与结果进入后续上下文。真实模型自主重试率、成本变化和恢复能力尚未评估。SDK 与插件分别验证，合并运行仍需阶段二验收。

## 4. 开发约束

- 事件按 run、trial、session、message、part、call 关联，缺失的 ID 不虚构。工具先用 session 和 call 配对，再用消息部件校验。并发冲突保留原始来源和不确定性。相同终态去重，更新按部件归并，Token 按唯一消息统计。无数据时显示未知。
- 保存项目修订、清单哈希、任务输入与判分摘要、模型参数、OpenCode 与插件版本、权限和故障策略。仅放行预设的差异维度。比较 Skill 版本时保持故障策略一致，比较故障影响时固定 Skill。历史 CLI 数据单独标记。
- 插件故障策略初版只对测试工作区的 read 开放，默认关闭。按试验、目标相对路径和第几次匹配触发，先写入注入记录再抛错。区分计划故障、意外失败、取消、采集缺失。未命中故障不计为恢复。禁止从导入的 Skill 加载任意插件。
- 用户界面先展示候选、实际加载、故障、恢复和产物，再展开逐步证据。支持从失败任务复制配置复测，运行前显示发送范围和费用提示。离线固定脚本和在线自主评测分开统计。

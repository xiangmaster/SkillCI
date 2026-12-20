# SkillCI 技术决策与上游源码调研

> 2026-12-19 更新。下文保留首轮调研快照。当前入口与模型配置见 [README](../README.md)。src/baseline.ts 负责隔离和调度，src/tasks.ts 负责事件与判分，真实批次记录写入 .skillci/runs。固定响应程序继续用于协议测试。

2026-12-18 · 第一阶段 · 本地原型已验证，真实模型基线待测

**决策**　采用 Node.js 24+、TypeScript、React 19 和 Vite 8。通过进程调用 OpenCode，直接使用 skills-evals 0.2.0 的解析和结构校验 API。SkillCI 掌握每次试验的输入、证据、版本与判定逻辑。前端与 CLI 读同一份运行记录。第一批运行只做协议验证。

## 调研范围

按公开仓库默认分支的固定提交审阅。仅本地执行 OpenCode 和 npm 的 skills-evals，其余项目按源码评估。下列链接均可回到对应快照。

| 仓库 | 提交 | 许可范围 |
|---|---|---|
| [anthropics/skills](https://github.com/anthropics/skills/tree/c82f95bc9d46711013adb11f692bcd915f559ce0) | `c82f95bc9d` | [Skill Creator 子目录 Apache-2.0](https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/skill-creator/LICENSE.txt#L1) |
| [anomalyco/opencode](https://github.com/anomalyco/opencode/tree/68968fcc3dbcf3657acff5492b57732e9e1357ad) | `68968fcc3d` | [MIT](https://github.com/anomalyco/opencode/blob/68968fcc3dbcf3657acff5492b57732e9e1357ad/LICENSE#L1) |
| [ahnafyy/skills-evals](https://github.com/ahnafyy/skills-evals/tree/135f53cf144cbe24fd3206ca5c275a290a601b6a) | `135f53cf14` | [MIT](https://github.com/ahnafyy/skills-evals/blob/135f53cf144cbe24fd3206ca5c275a290a601b6a/LICENSE#L1) |
| [olaservo/skilljack-evals](https://github.com/olaservo/skilljack-evals/tree/5d76a69b29b67a10a837a661b669406c82b3462f) | `5d76a69b29` | [MIT](https://github.com/olaservo/skilljack-evals/blob/5d76a69b29b67a10a837a661b669406c82b3462f/LICENSE#L1) |
| [CircleCI-Public/skills](https://github.com/CircleCI-Public/skills/tree/c9754856dc19bcf1c720a3868ccaf3c5f94b29c4) | `c9754856dc` | 未确认仓库级许可，仅参考思路 |

### OpenCode　直接复用执行环境

> 阶段二更新见 [两版发布源码与运行时实验](OPENCODE-RUNTIME.md)。后续采用单次试验独立服务与 SDK 会话控制，保留 CLI 兼容路径。下文记录首版取舍。

- [目录订阅与刷新](https://github.com/anomalyco/opencode/blob/68968fcc3dbcf3657acff5492b57732e9e1357ad/packages/core/src/config/plugin/skill.ts#L198) 管理来源、目录监听与重新加载，另有 [兼容目录管线](https://github.com/anomalyco/opencode/blob/68968fcc3dbcf3657acff5492b57732e9e1357ad/packages/core/src/config/plugin/skill.ts#L272) 处理 .claude 与 .agents。[扫描器](https://github.com/anomalyco/opencode/blob/68968fcc3dbcf3657acff5492b57732e9e1357ad/packages/core/src/config/plugin/skill-scan.ts#L6) 限制深度并处理符号链接。静态文件清单不能替代实际可见目录。
- [Skill 工具](https://github.com/anomalyco/opencode/blob/68968fcc3dbcf3657acff5492b57732e9e1357ad/packages/core/src/tool/plugin/skill.ts#L12) 用 id 解析对象、校验权限、准备资源，在成功结果 metadata 中返回 name 和 directory。[CLI 错误输出](https://github.com/anomalyco/opencode/blob/68968fcc3dbcf3657acff5492b57732e9e1357ad/packages/cli-rs/crates/cli/src/commands/run.rs#L251) 也有 JSON 分支。当前上游与本机版本有差异，固定响应服务按工具 schema 选择 id 或 name，加载判定只采信成功事件的 metadata.name。尚未在此提交构建 CLI 验证 id 对应值。
- 采用 `debug skill --pure` 核实可见集合，`run --pure --format json` 执行单次任务。独立进程比长驻服务更便于划分会话和回收故障，代价是启动开销。只有测到启动占比影响吞吐后再考虑 SDK 服务池。内置项独立计数，无法取得清单时应明确报错。

### skills-evals　直接依赖公开 API

- [导出入口](https://github.com/ahnafyy/skills-evals/blob/135f53cf144cbe24fd3206ca5c275a290a601b6a/src/index.js#L29) 暴露 parse、validateCatalog、runTriggerEvals、diffBaseline、registerAdapter 等接口。已锁定 npm 0.2.0。[遍历器](https://github.com/ahnafyy/skills-evals/blob/135f53cf144cbe24fd3206ca5c275a290a601b6a/src/discover.js#L31) 的隐藏目录白名单缺少 .opencode。SkillCI 自行遍历，跳过符号链接，再调用 parse 与 [结构规则](https://github.com/ahnafyy/skills-evals/blob/135f53cf144cbe24fd3206ca5c275a290a601b6a/src/validate.js#L22)。以 yaml 解析器核验字段类型，按文件保存问题，单独检查同名冲突。中文描述跳过英文触发短语提示。
- [分词器](https://github.com/ahnafyy/skills-evals/blob/135f53cf144cbe24fd3206ca5c275a290a601b6a/src/trigger/text.js#L41) 只保留英文、数字、空白与连字符等字符。[触发评测](https://github.com/ahnafyy/skills-evals/blob/135f53cf144cbe24fd3206ca5c275a290a601b6a/src/trigger/engine.js#L38) 的 TF-IDF 排名可作为英文静态对照。直接套用会丢失中文信息。[基线快照](https://github.com/ahnafyy/skills-evals/blob/135f53cf144cbe24fd3206ca5c275a290a601b6a/src/baseline.js#L32) 适合跟踪静态触发变化。真实执行需保存多次试验、环境指纹和失败类别。
- 候选上游贡献为补全 .opencode 扫描测试。先确认维护者希望覆盖的格式，检查现有 PR，再提交最小复现。

### SkillJack Evals　借鉴接口，保持执行边界独立

- 调研时 npm 默认版为 1.2.1，[源码版本](https://github.com/olaservo/skilljack-evals/blob/5d76a69b29b67a10a837a661b669406c82b3462f/package.json#L1) 为 2.0.0-alpha.1。[公共导出](https://github.com/olaservo/skilljack-evals/blob/5d76a69b29b67a10a837a661b669406c82b3462f/src/index.ts#L70) 包含工作区、Runner 和并发工具。[工作区](https://github.com/olaservo/skilljack-evals/blob/5d76a69b29b67a10a837a661b669406c82b3462f/src/run/workspace.ts#L18) 默认挂载 .claude/skills。[并发池](https://github.com/olaservo/skilljack-evals/blob/5d76a69b29b67a10a837a661b669406c82b3462f/src/utils/concurrency.ts#L15) 按下标保序，适合有限批次。将来可对照验证，当前未引入该包。
- [调用参数](https://github.com/olaservo/skilljack-evals/blob/5d76a69b29b67a10a837a661b669406c82b3462f/src/runner/opencode-runner.ts#L225) 涉及自动批准，[授权逻辑](https://github.com/olaservo/skilljack-evals/blob/5d76a69b29b67a10a837a661b669406c82b3462f/src/runner/opencode-runner.ts#L139) 涉及本机凭据。[事件汇总](https://github.com/olaservo/skilljack-evals/blob/5d76a69b29b67a10a837a661b669406c82b3462f/src/runner/opencode-runner.ts#L294) 从输入提取 Skill，也可能记录读取失败的路径。SkillCI 将请求、加载、任务成功拆开。读取文件可作为辅助证据，不计入原生加载。
- [Docker 模块](https://github.com/olaservo/skilljack-evals/blob/5d76a69b29b67a10a837a661b669406c82b3462f/src/sandbox/docker.ts#L1) 主要隔离判分与验证器。未来运行不可信 PR 时须把 Agent 本身也放入受限环境，禁用宿主目录、凭据和 Docker socket，模型访问通过限额代理。

### Anthropic Skill Creator　复用方法，后续再接优化器

- [触发评测](https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/skill-creator/scripts/run_eval.py#L45) 写入项目 .claude/commands，调用 claude -p。[异常汇总](https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/skill-creator/scripts/run_eval.py#L219) 将异常追加为 False，负例有误通过风险。当前原型遇到执行异常直接中止，事件流缺失时判为未知。
- [分层拆分](https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/skill-creator/scripts/run_loop.py#L24) 按正负例分出训练集与留出集。后续按变更族先隔离最终保留集，再以训练集生成候选描述。联合检查目标召回、其他 Skill 的回归、误触发和成本。
- 调研时 [#1352](https://github.com/anthropics/skills/issues/1352) 与 [#1478](https://github.com/anthropics/skills/issues/1478) 及对应 [PR #1437](https://github.com/anthropics/skills/pull/1437)、[PR #1926](https://github.com/anthropics/skills/pull/1926) 均为 open。优先补验证，尚未参与或提交。

### CircleCI Skills　借鉴三类测试组织

[静态路由](https://github.com/CircleCI-Public/skills/blob/c9754856dc19bcf1c720a3868ccaf3c5f94b29c4/evals/circleci/scripts/run_routing_evals.py#L79) 用关键词预测，[Codex 冒烟测试](https://github.com/CircleCI-Public/skills/blob/c9754856dc19bcf1c720a3868ccaf3c5f94b29c4/evals/circleci/scripts/run_invocation_smoke_evals.py#L77) 提取选择结果，[轨迹判分](https://github.com/CircleCI-Public/skills/blob/c9754856dc19bcf1c720a3868ccaf3c5f94b29c4/evals/circleci/scripts/grade_trace_eval_jsonl.py#L44) 独立读取 JSONL。对应 SkillCI 的静态候选、真实调用和离线判定。公开仓库未查到明确仓库级许可证，原型用自写样例，未复制脚本和数据。外部仓库验证前复核授权及版本。

## 技术方案

| 层 | 已落地 | 后续边界与选型理由 |
|---|---|---|
| 语言与构建 | Node 原生运行可擦除类型的 TS，tsc 严格检查，npm 锁文件 | 上游两个 JS/TS 项目可直接对接。前端、CLI、判定器共享类型。Python 仅在需要复现实验时作为外部工具。 |
| 操作界面 | React + Vite，本地 Node 中间件 | 运行列表与用例证据并排，可单独查阅 Skill。开发模式热更新，生产构建仅含页面。正式分发时由 CLI 的本地 HTTP 服务托管静态资源。 |
| 执行器 | execFile 调用 OpenCode，临时 HOME 和仓库，仅拷贝示例清单，禁用默认插件，权限只开放 skill | 下一步拆为 discover、run、normalize。每个试验独立 HOME、工作区和会话。Git worktree 分开两版，Docker 运行 Agent，进程组回收并设置 CPU、内存、网络与时间预算。 |
| 存储 | .skillci/latest.json 临时写入后原子替换 | 需要历史对照时切到 node:sqlite，WAL 模式、单写入队列。大体积脱敏 JSONL 独立保存。 |
| 质量判定 | step_finish、tool_use、text、error 分类，输出精确匹配 | 将内容判定升级到文件、退出码、结构化断言。失败、未触发、证据不足和执行异常分开。按配对试验记录成本。 |
| 影响分析 | 当前仅以路径和 SHA-256 判断清单是否过期 | 先按两版引用反向遍历，再按中文分词与英文标识符做 BM25。Embedding 与 RRF 仅在消融实验显示召回收益后引入默认路径。 |

### 现有数据流

1. `src/core.ts` 递归发现 SKILL.md 并做结构检查。CLI 支持传入本地目录，Web 只读取 examples/triage。每 1.5 秒更新状态。界面只展示受信任的本地示例。
2. `vite.config.ts` 仅监听 127.0.0.1:4317。GET /api/state 读取状态，POST 同一路径启动固定探针，不接受命令、路径、密钥参数。要求 X-SkillCI 请求头并检查 Host 和 Origin。同一服务同一时刻只启动一批。
3. `src/probe.ts` 在回环地址提供固定 SSE 响应，按用例指定工具调用和文本。真实 OpenCode 负责加载、权限与事件输出。关闭进程 stdin，避免 CLI 等待管道输入。每次调用限时 20 秒。四个任务串行，共用一批临时文件，结束后清理。
4. `src/run.ts` 写入最近一次记录。每项含提示、预期、实际加载、事件摘要、输出、用时和两项断言。遇到进程失败保留旧记录并提示失败。文件指纹变化后旧结果标记过期。当前指纹只覆盖清单，尚不能用于复用真实模型结果。

### 下一版契约

- **用例**　skillci.yaml 指定受信任的根目录、固定 Harness 与模型版本、预算、并发和超时。cases/*.yaml 包含 id、prompt、allow、deny、expectedFiles 和 assertions。对 Base 与 Head 使用相同的受信任断言。模型只能看到任务输入。
- **运行**　runs 存版本、模型参数、环境指纹和起止时间。trials 以 run_id、case_id、side、pair_index 唯一标识，记录状态、有效性、路由与行为、耗时、Token 和轨迹路径。events 保留顺序、类别和脱敏摘要。历史记录按模型版本隔离。
- **调度**　初始成对试验，分歧或高风险任务再追加一批，阈值在开发集校准。超时和 429 单独重试，预算耗尽保留未知。后续以 SSE 推送 queued、running、finished、failed，断线按运行 ID 补取。
- **界面**　先加入真实模型模式与协议模式的独立筛选、失败原因和产物对照。再增加 Base/Head 差异、选测理由和回退试验。每个阶段都同时交付数据、测试与可见页面。

## 可复现结果与限制

在 macOS 上分别用 OpenCode 1.18.35、1.19.0 运行同一套协议验证。两个版本均识别 ci-diagnosis、log-analysis 和内置 customize-opencode。四条固定响应均通过。两个版本的结果不能代表其他版本的兼容性。

| 任务 | 实际原生加载 | 固定响应断言 |
|---|---|---|
| 流水线失败定位 | ci-diagnosis | test: exit 2 |
| 提取请求标识 | log-analysis | req-42 |
| 跳过无关任务 | 无 | 42 |
| 区分日志与构建失败 | ci-diagnosis | build: exit 1 |

协议服务预先指定路由与文本。这些结果只证明工具和证据采集路径可用。描述语义变化不会改变固定响应。当前没有真实模型准确率、回归率或节约成本的数据。工作台本地运行，未做不可信代码隔离，不能直接用于外部 PR。

**下一项验收**　选择获准使用的模型和调用预算，将预设的工具选择与答案从模型输入路径中完全移除。用真实输入文件和独立判分器执行四项任务，记录运行环境、路由、产物、异常与成本。修改描述后重新执行，两版轨迹可并排查看。未达成前，第一阶段的模型基线仍为待办。

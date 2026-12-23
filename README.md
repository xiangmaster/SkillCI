# SkillCI · Continuous Integration for Agent Skills

[![CI](https://github.com/xiangmaster/SkillCI/actions/workflows/skillci.yml/badge.svg)](https://github.com/xiangmaster/SkillCI/actions/workflows/skillci.yml) · [MIT](LICENSE) · [English](README.en.md)

SkillCI 用 OpenCode SDK 和插件记录 Agent 如何加载 Skill、调用工具和修改文件。你可以先运行基线，编辑 Skill，再查看哪些任务需要复测、哪一步发生变化，以及回退描述能否恢复行为。

**真实案例**　新增 96 次真实模型执行中，所有答案都正确，但候选版本有 21 次跳过目标 Skill。只回退描述后，路由从 11/32 恢复到 32/32。[查看三组实验与 SQLite 续跑](docs/DIAGNOSIS.md)

## 在 OpenCode 中使用

安装 Node.js 24.5+ 和 OpenCode 后，在仓库根目录执行以下命令。

```sh
npm ci
node plugin/install.mjs examples/triage
cd examples/triage
opencode
```

输入 `/skillci demo`，再用 `/skillci diagnose` 查看为什么输出正确的任务仍然失败。评测用脚本模拟模型，宿主会话按当前模型配置计费。完全本地的端到端验证可在仓库根目录运行 `node plugin/verify.mjs`。[插件安装与真实评测](plugin/README.md) · [上游贡献与复现](patches/README.md)

## 快速体验

解压后直接打开 [真实评测案例](public/experiment.html)，切换任务和配对轮次。首组 32 次真实执行的产物全部正确，但候选版本有 4 次漏加载。对同批轨迹做策略回放，增量加自适应从 451,783 tokens 降到 194,263 tokens。此次仅包含一个人工构造的回归，详见 [实验口径与限制](docs/BENCHMARK.md)。

使用 Node.js 24.5+，执行 `npm ci` 后运行 `npm run dev` 启动工作台，或 `npm run bench` 离线复算。实际 Agent 执行需要 OpenCode。[English guide](README.en.md) · [上游 PR](https://github.com/ahnafyy/skills-evals/pull/1)

## MVP · 首次使用

**执行与判分**　任务支持 JSON 精确匹配和文本模型裁判。普通批次可选 1–4 项并发、异常重试和 Docker 环境。参见 [运行指南、命令行与 PR 检查](docs/EXECUTION.md)。

**新版入口**　完整基线 → 编辑 Skill → 检查与运行 → 采用建议 → 自适应配对采样。详见 [操作说明与预算规则](docs/PAIRED.md)。

在 [本地工作台](http://127.0.0.1:4317/) 点击「运行离线故障对照」。真实 OpenCode 执行两次内置排障任务，第二次由插件阻断首次读取。重试与答案由本地脚本预设，验证的是执行链路。不会调用线上模型。

**测试自己的修改**

1. 导入独立 SKILL.md，保存任务，检查并选择模型。完成首次运行后点击「设为项目基线」。基线选择保存在当前浏览器。
2. 从侧栏打开同一项目，编辑并保存 Skill。回到原运行记录点击「用当前项目复测」，核对输入和模型后确认执行。可选「模拟首次读取失败」，每条任务只拦截指定输入文件的第一次 read。
3. 新结果点击「与基线对比」，查看首个差异、路由、产物与文件变化。比较 Skill 版本时两次故障设置须一致。未命中、缺少证据或更换条件时只展示差异。

**命令行**

```bash
npm run demo
npm run --silent compare -- base.json head.json
```

compare 接受两次导出的运行记录，输出 JSON。退出码 0 表示未发现新增路由或产物退化，1 表示发现退化，2 表示不可比较或读取失败。已有失败和额外调用仍需复核。此命令不请求模型。

如需付费运行已保存的项目，在配置密钥后执行 `npm run baseline -- deepseek-v4-flash --project <项目ID>`，ID 为 .skillci/projects 下的文件名去掉 .json，追加 `--fail-read` 启用故障。项目内所有任务将执行并产生模型调用。

默认使用 OpenCode SDK v2 和自研插件，每次任务独立启动服务。可在「检查与运行」选择基线查看增量建议，开启自适应配对采样。参见 [选测与配对实验](docs/PAIRED.md)。详见 [运行时调研](docs/OPENCODE-RUNTIME.md)、[轨迹说明](docs/TRACE.md) 和 [计划](PLAN.md)。

## 运行本地工作台

准备 Node.js 24+、npm 和可从 PATH 启动的 OpenCode。首次安装执行以下命令。已有配置会保留。

```bash
npm ci
npm run init
npm run dev
```

打开 [SkillCI](http://127.0.0.1:4317/)，第一次使用可以先走完下面三步，全程无需 API Key。

1. 点击「载入示例项目」，或导入自己信任的独立 `SKILL.md`，点击「保存并编写任务」。项目保存的是副本，原文件不会被修改。暂不导入脚本、附件或 MCP 配置。
2. 编辑或新增任务，填写要求、一个文本输入文件、预期加载的 Skill 和输出字段。也可以指定不应加载任何 Skill。JSON 模式要求 `result.json` 的字段、值和类型完全匹配。文本模式填写评分标准，由模型另行判分。
3. 勾选要运行的任务，点击「本地检查」。展开「手动验证判分规则」，模拟工具选择和 JSON 输出，检查判分是否符合预期。此步骤只验证发现能力与判分规则。

要让 Agent 实际执行任务，请选择模型、确认发送范围和费用后点击「开始评测」。项目全部 Skill、选中任务的要求与输入、OpenCode 上下文会发送至模型服务。项目与运行记录以明文保存在本机 `.skillci/projects` 和 `.skillci/runs`，请先移除敏感信息。可从侧栏重新打开项目和运行记录。

| 模型 | 服务端环境变量 | 接入地址 |
|---|---|---|
| deepseek-v4-flash | DEEPSEEK_API_KEY | api.deepseek.com |
| qwen-plus | DASHSCOPE_API_KEY | dashscope.aliyuncs.com |

服务优先使用启动环境。显示「终端环境」时会在运行时用交互式 zsh 读取用户已有的环境设置，系统装有 zsh 不保证凭据有效。请勿将密钥写入仓库。命令行也可以在已配置变量的终端运行 `npm run baseline -- <模型名>`，将占位符替换为表中的模型名。

- **命令行默认基线**依次执行流水线定位、服务日志解析、无关任务和混合日志四个自建样例。每次只提供所需输入和项目 Skill。路由按成功的 skill 工具事件判定，产物按 result.json 的字段、类型与值独立核验。模型回复文字不代替产物。当前任务包含提示模型先判断是否要用 Skill 的统一指令，属于引导式路由测试。
- **执行过程**显示工具调用、步骤耗时、Token、模型回复及文件对照。事件通过 SSE 通知页面读取新状态。未报告的 Token 不按零处理。手动停止或超时将结束当前进程组。异常和跳过项不进入有效路由及产物分母。
- **运行历史**位于 .skillci/runs，每批一个 JSON，包含输入和输出。仅使用受信任的脱敏样例。本机模式使用临时 HOME 和工作区，也可选 Docker 模式。普通批次每个任务独立判定，配对实验遇到执行异常时暂停追加。
- **协议验证**使用固定响应服务与真实 OpenCode，无需外部 API。上次协议结果在 .skillci/latest.json，不能用于衡量模型能力。
- **Skill 目录**展示结构诊断。修改 examples/triage/.opencode/skills 中的文件后，旧记录会显示变更提醒。

| 命令 | 用途 |
|---|---|
| `npm run init` | 创建或保留 skillci.yaml，列出 Skill |
| `npm run check -- /path/to/repo` | 检查结构、Markdown 本地链接、反引号内的 scripts/ 和 references/ 路径，提示内置正负例覆盖。脚本仅核对文件存在与非空。 |
| `npm run probe` | 运行四项固定响应验证 |
| `npm run skillci -- help` | 统一命令行入口 |
| `npm run verify:stage3` | 本地固定响应验证并发、裁判及转发通道 |
| `npm run docker:build`、`npm run verify:docker` | 构建和验收容器 |
| `npm test` | 本地测试，不调用外部模型 |
| `npm run build` | 类型检查和页面构建，API 需开发服务 |

skillci.yaml 设定静态扫描根目录、单次执行超时与步骤数，默认 120 秒和 8 步。工作台支持独立 SKILL.md 项目，命令行未指定项目时使用内置样例。尚未发布全局 CLI 或 GitHub Action。仓库包含复合 Action 定义，项目工作流已在 GitHub 托管 Linux 运行器上通过 Docker 验收。

## 后续设计示例（以下命令和数据仅供设计讨论）

## 一个容易漏掉的回归

开发者扩大了 `log-analysis` 的描述范围。它现在能处理更多日志问题，但面对“查一下这次 CI 构建为什么失败”，Agent 也可能优先加载它，跳过原本负责排查流水线的 `ci-diagnosis`。只测改过的 Skill，会看到通过率提高。

SkillCI 计划同时检查竞争任务，在真实 Agent 运行环境（Harness）里对比基线版本（Base）和候选版本（Head）。即使选对了 Skill，也要独立验证任务产物。最后，在临时副本里只回退描述字段，观察行为是否恢复。

## 从本地修改到 PR 审查

### 接入已有仓库

以下以维护 80 个 Skill 的团队为例。安装方式取决于最终技术栈及包名可用性。

```bash
npm install -g skillci
skillci init
```

```text
Discovered 80 skills
  Development 25   DevOps 18   Testing 12   Security 10   Other 15
Detected Harnesses: OpenCode, Codex
Configuration generated: skillci.yaml
```

首版计划接入 OpenCode。检测到本机安装了其他 Harness 只表示发现了程序，适配进度见开发计划。

### 检查新 Skill，审查已有变更

```bash
skillci check ./skills/code-review
skillci diff --base main
```

`check` 检查元数据、引用完整性和脚本可用性。若描述与 `security-review` 重叠、缺少负例或声明的 MCP 工具不可用，报告给出对应提示。无法探测工具时单独标记为未知。

`diff` 按字段和依赖展示改动，解释为何选中未修改的 Skill。下面展示预期摘要。

```text
Changed Skills: 1
  log-analysis   description changed, 2 references modified, 1 tool added
Potentially affected skills: 4
  ci-diagnosis, deployment-debug, error-analysis, backend-troubleshooting
```

### 运行增量测试并定位疑点

```bash
skillci test --incremental
skillci diagnose
```

```text
Selected 36 / 420 test cases
Routing Evaluation    34 passed
Behavior Evaluation   32 passed
Regression             2 detected
Inconclusive           2

Regression #001
Expected: ci-diagnosis        Actual: log-analysis
Suspect: skills/log-analysis/SKILL.md → description
Route matches: Base 5/5       Head 1/5       Head with description reverted 5/5
```

路由与任务完成度分别计分，二者可能重叠。回归表示相对 Base 出现下降。证据不足的任务保留为待复核，执行异常单列。描述回退后恢复为审查提供了线索，仍需考虑随机波动和多处修改之间的交互。

### 在 GitHub PR 中查看质量报告

> **Review Required** · 检测到 2 项行为回归，建议审查描述范围。

下表为独立的汇总示例，与上面的单次运行无关。pp 表示百分点，资源指标按每个任务的均值比较。

| 指标 | Base | Head | 变化 |
|---|---:|---:|---:|
| 路由准确率 | 94.2% | 90.8% | −3.4 pp |
| 任务成功率 | 88.5% | 86.3% | −2.2 pp |
| Token | 4,210 | 3,520 | −16.4% |
| 执行时间 | 8.3 s | 7.1 s | −14.5% |
| 工具调用次数 | 5.2 | 4.8 | −7.7% |

| Skill | 结论 |
|---|---|
| log-analysis | 改善 |
| ci-diagnosis | 回归 |
| deployment-debug | 回归 |
| error-analysis | 通过 |

报告将关联具体任务、选测原因、试验次数和脱敏轨迹。首版以提示人工审查为主。后续由仓库配置发布门禁，明确哪些结果可以自动阻断合并。

## 能力范围

| 软件工程实践 | SkillCI 计划提供的能力 | 阶段 |
|---|---|---|
| Lint | 检查 SKILL.md、引用、脚本和测试覆盖 | 首版 |
| 单元测试 | 验证单个 Skill 的触发、拒绝触发和任务结果 | 首版 |
| 集成测试 | 检查多个 Skill 的竞争，逐步覆盖协同执行 | 首版起 |
| Git Diff 与依赖管理 | 比较字段，追踪 Skill、共享文件、脚本和 MCP 工具 | 首版 |
| 回归测试 | 选取受影响任务，配对运行 Base 与 Head，按预算复测 | 首版 |
| 性能测试 | 比较 Token、耗时和工具调用次数 | 首版 |
| Git Bisect | 先验证单个描述字段，再定位多项改动的交互 | 分阶段 |
| GitHub Actions 与发布门禁 | 自动生成 PR 报告，逐步支持版本放行策略 | 分阶段 |
| 优化建议 | 从失败案例生成候选差异，验证对其他 Skill 的影响 | 后续 |

## 系统设计

```text
CLI / GitHub Actions / MCP（后续）
                 │
        Evaluation Controller
        ├── Parser & Linter ─── Skill Diff
        ├── Impact Analyzer ─── 依赖图、检索、历史记录
        ├── Task Scheduler ──── 预算、并发池、限流
        └── Result Store ────── SQLite 状态、缓存、历史
                 │
        Harness Adapter ─────── OpenCode → Codex / Claude Code
                 │
        Git Worktree + Docker 隔离执行
                 │
        Trace → 路由与任务断言 → 回归分析 → PR 报告
```

- **影响分析**结合显式依赖、语义竞争、历史调用和历史冲突。每条选测路径都应可解释。用全量评测检查漏检风险。
- **自适应评测**先做少量配对试验，再把剩余预算分配给高风险或结果分歧的任务。模型波动和执行故障分别处理。
- **退化归因**在隔离副本中重放失败任务，对比回退前后的结果。后续扩展到指令、引用、脚本和工具依赖。
- **联合优化**同时考虑目标 Skill 的收益、其他 Skill 的退化和描述成本，使用独立保留集复核建议。

Skill 提供任务说明和相关资源，MCP 为 Agent 连接外部工具与资源提供协议。真实 Harness 决定如何发现、加载和执行 Skill。评测需要观察这条执行路径，并用任务断言检验最终结果。

## 可复现评测与开源计划

计划随工具公开 [SkillDeltaBench 的案例规范与实验方案](PLAN.md#skilldeltabench)。每个案例保留修改前后版本、任务、预期行为和已知原因，区分人工构造与真实历史变更。发布时将提供可安装 CLI、Action、示例仓库、复现步骤、原始统计和已知局限。

希望通过真实仓库验证 SkillCI，并将可独立复现的执行隔离、事件追踪和评测可靠性问题反馈给相关上游项目。具体贡献线索见 [开发计划](PLAN.md#上游协作)。

# 在 OpenCode 里检查 Skill 回归

先看一个容易漏掉的问题。两次执行都正确找到了流水线失败步骤，但第二次跳过了指定的排障 Skill。如果团队要求必须走这套流程，单看输出 JSON 就会误判通过。

## 试跑

准备 Node.js 24.5+ 和 PATH 中的 OpenCode。进入 SkillCI 源码根目录后运行以下命令。

```sh
npm ci
node plugin/install.mjs examples/triage
cd examples/triage
opencode
```

在 OpenCode 中依次输入 `/skillci init`、`/skillci demo` 和 `/skillci diagnose`。也可以用 `@skillci` 请求解读上次报告。demo 使用内置固定任务，第二轮脚本故意漏掉一次加载。看到以下失败表示检测生效。

```text
识别 1 项退化
ci · failed · 路由退化
预期 ci-diagnosis / 实际 未加载 / 产物 正确
基线 skill → read → write
本次 read → write
```

斜杠命令由 OpenCode 的会话模型选择工具和解释结果，使用配置的模型可能计费，模型也会收到工具返回的摘要。要让宿主和评测都用本地脚本模型，从 SkillCI 根目录运行 `node plugin/verify.mjs`。它在临时项目启动真实 OpenCode，验证命令调用及两次路由断言。已在 1.18.35 和 1.19.0 测试。若只想看报告，运行 `node plugin/worker.ts demo examples/triage`，再运行 `node plugin/worker.ts diagnose examples/triage`。

## 接入自己的项目

从 SkillCI 根目录运行 `node plugin/install.mjs /path/to/project`。它写入项目内的 `.opencode/plugins/skillci.js`，以本机绝对路径引用这份源码。保留此目录和依赖，在目标项目根目录重启 OpenCode。不要将入口和 `.skillci/` 提交到 Git。卸载时在安装命令后加 `--remove`，仅删除匹配的入口。

| 命令 | 用途 |
| --- | --- |
| `/skillci init` | 检查项目内的 Skill 和任务数量 |
| `/skillci generate` | 生成 skillci.tasks.json 草稿，保留已有文件 |
| `/skillci demo` | 用脚本模拟模型决策，OpenCode 实际执行读写 |
| `/skillci test` | 真实模型全量执行，和上次完整基线比较，随后更新基线 |
| `/skillci test --incremental` | 根据 Skill 变更、依赖和基线轨迹选测，保留原基线 |
| `/skillci report` | 读取最近一批的任务、产物、路径及耗时 |
| `/skillci diagnose` | 标注漏加载、异常调用及文件副作用，给出排查建议 |

扫描当前目录下的 `.opencode/skills`、`.opencode/skill`、`.agents/skills` 和 `.claude/skills`，每个子目录一份同名 SKILL.md。仅复制清单和任务输入到临时工作区，不运行 Skill 自带脚本。最多 30 个 Skill、30 条任务，草稿预留 1 条负例。参考[四条样例](../examples/triage/skillci.tasks.json)填写输入、问题和预期 JSON，删去 TODO。expected 为 null 表示不应加载任何 Skill。请先检查负例是否符合本项目语义。

真实评测需要在启动 OpenCode 前设置 `SKILLCI_LIVE=1` 与 `DEEPSEEK_API_KEY`，按模型用量计费。仅在可信项目中使用，先审阅所有清单和用例。插件请求 OpenCode 权限，授权行为取决于本地权限配置。DeepSeek V4 Flash 会收到系统提示、Skill 信息、任务与工具结果。每次工具调用最多运行 30 条任务，每条任务可以有多轮模型请求。报告与基线含输入和轨迹，保存在 `.skillci/plugin-latest.json` 与 `.skillci/plugin-base.json`。demo 会更新最近报告，保留真实基线。

## 实现边界

[插件](index.mjs) 用 config 注册命令和专用子 Agent，用 tool 暴露七个固定操作。[Node 工作进程](worker.ts) 复用 SDK、运行时 Hook、断言、增量筛选与轨迹差分。评测新建隔离的临时 HOME 和会话，取消时传递中断信号。临时目录不提供容器安全边界。插件诊断基于已有证据，不自动执行付费回滚实验。Docker、配对采样及回滚实验仍通过 [CLI](../README.md) 使用。

# 单字段回退与断点续跑

使用 `npm run skillci -- findings` 离线核对 [96 次真实执行](../bench/field.json)。工作台的真实评测案例也展示了这组数据。发票、物流各 3 条正例和 1 条无关对照，使用 DeepSeek V4 Flash、OpenCode 1.19.0 SDK 和默认模型参数。本机并发 3，单任务最多 8 步、120 秒，任务级重试为 0。每个版本每条任务重复 4 次，按轮次交替派发基线和候选，回退版排在两者中间，任务可能并行。

|组别|路由正确|产物正确|Tokens|
|---|---:|---:|---:|
|基线|32/32|32/32|454,636|
|候选|11/32|32/32|411,691|
|只回退描述|32/32|32/32|442,382|

候选将发票解析或物流跟踪描述替换为无关领域，同时在正文增加“不添加解释”。回退时只把 description 改回旧值，保留新增正文和其他 Skill。路由与产物同时通过才算成功。四次中通过数下降至少 2 次为疑似回归，回退后至少增加 2 次并达到基线水平，才将描述列为疑点。其余回退结果保留不确定性。

共 1,308,709 tokens，其中额外回退成本为 442,382。6 条预设受影响任务全部检出，2 条无关任务均未误报。发票编号新版本仍有 2/4 成功，说明单次成功可能掩盖问题。两组人工注入仅覆盖描述严重偏移的情形，判定以单项任务为单位，不能把 96 次重复当成 96 个独立回归。与早期 32 次执行的成本回放分别统计。

## 在线诊断

只在受信任的本机项目中运行。准备 OpenCode 1.19.0 和 DEEPSEEK_API_KEY。以下命令会向 DeepSeek 发送任务、Skill、工具输出和系统提示，按实际用量计费。每个任务执行可能包含多次模型请求。

```sh
# 复现实验
npm run skillci -- diagnose field-v1 --builtin --allow 96
# 自有项目示例，两份 Studio 计划快照有相同的 2 条 JSON 任务
npm run skillci -- diagnose demo-v1 base.json head.json auto --allow 24
npm run skillci -- findings .skillci/demo-v1.json
```

快照位于 .skillci/snapshots 下。auto 仅在一个已有 Skill 的描述变化时自动选择它，多处变化时用目标名称替代 auto。每项需 12 次执行，预算与计算值不符时拒绝启动。当前诊断支持同一组 JSON 任务，未自动改写源文件或提交修复。

诊断 CLI 使用 .skillci/diagnosis.sqlite 存储任务状态和本地轨迹，包含输入及生成内容，请勿上传。SQLite 缓存按实验名隔离，校验清单、任务、断言、模型地址、OpenCode 版本、执行器代码和运行配置，样本按场景、任务、组别和轮次独立记账。按一次 Ctrl+C 后停止派发，等待在途任务结束，再用原命令恢复。已完成的样本不重发。若强制退出时记录仍在运行或发生异常，系统无法确认费用，会停止并提示核对。独立新实验要换实验名。普通 Studio 批次仍用本地 JSON 记录。

## 两个真实仓库的历史验证

在安装 GitHub CLI 且完成认证的环境运行 `bash bench/history.sh`。脚本只读获取四个固定提交的清单和 Git 树索引，核对清单的 Git blob SHA，再对比 [已记录的字段和引用](../bench/revisions.json)。没有执行第三方 Skill。

- [github/awesome-copilot](https://github.com/github/awesome-copilot/commit/78e0b5a91662a97b6355ab3921a8678ff032b7ac) 的 Azure 角色选择器仅改空格。2 份清单均进入候选，说明文本重叠会扩大复测范围。
- [obra/superpowers](https://github.com/obra/superpowers/commit/b9e75dddec7a384f42ce08532ec17bb1ef5d9459) 重构 TDD 正文。14 份清单全部进入候选。两版 writing-skills 均引用 Git 树中缺失的 claude-code-tools.md 和 copilot-tools.md，触发保守全量回退。这两处缺失早于该提交，无法据此归因于 TDD 修改。

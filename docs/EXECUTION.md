# 运行、并发与模型判分

## 工作台

任务编辑里选择判分方式。JSON 字段精确匹配适合结构化产物。文本回答选择「模型裁判」，填写可核验的标准，例如「指出首个失败步骤、引用退出码、解释其影响」。评分标准不放进 Agent 的任务提示。

进入「检查与运行」，选择执行环境、并发度和异常重试次数。默认本机、并发 1、重试 0。模型裁判需额外勾选授权。每份有效文本回答会把任务要求、输入、标准和回答发给所选模型额外判分一次。记录里分别展示 Skill 路由、模型结论、理由和裁判用量，裁判 Token 计入总量。裁判可能出错，重要结论应人工复核。

- JSON 读取 result.json，文本读取 result.txt。只读取不超过 8192 字节的普通文件。缺失或空文本直接判产物失败。接口出错、裁判 JSON 不符合布尔 pass 和非空 reason 约定时记为执行异常。裁判无法覆盖路由失败。
- 普通批次并发 1–4 项，每项独立工作目录与会话。只有被识别为限流或模型网络连接失败的任务重跑整个任务，最多 2 次，指数退避加随机抖动。额外调用可能收费。判分未通过、授权失败、超时和取消不触发重试。若任一尝试用量未知，总计也标记为未知。
- 配对采样按轮次串行，不启用任务级重试，沿用原预算规则。裁判调用计入 Token，执行次数按完整试验计。取消会停止排队和重试，结束活动会话或容器。一个工作台同一时刻只运行一个批次。
- 运行记录与快照保留在本机，包含任务输入、回答、评分标准等。请先移除敏感信息。默认本机执行仅适合可信 Skill。

## 命令行

在仓库根目录执行。启动命令需要 Node.js 24+。本机模式需要 PATH 中的 OpenCode。

```bash
npm run skillci -- init
npm run skillci -- projects
npm run skillci -- studio
npm run skillci -- demo
npm run skillci -- diff --base main --head HEAD
npm run skillci -- compare base.json head.json
npm run --silent skillci -- report RUN.json
```

将 PROJECT 替换为项目 ID。以下命令实际调用模型，需预先设置供应商密钥。文本判分要求显式指定 --judge。JSON 任务不调用裁判。

```bash
npm run skillci -- test deepseek-v4-flash --project PROJECT --workers 2 --retries 1 --judge
```

## Docker

启动 Docker Engine，用下列命令构建镜像并运行两个本地固定响应任务。构建需要访问 Docker Hub 与 npm。运行测试不调用外部模型。

```bash
npm run docker:build
npm run verify:docker
```

在工作台选择 Docker，或为 test 命令追加 `--sandbox docker`。此模式使用 SDK，镜像固定为 skillci-runtime:1.19.0，运行时不自动拉取。Docker 或镜像缺失时不降级为本机执行。工作台的运行前目录检查仍使用本机 OpenCode，实际任务在容器内进行。

- 每次执行使用单独容器。禁用外网、只读根文件系统、非 root、移除 capabilities、禁止提权，限制 1 CPU、1 GiB 内存、192 个进程和 256 MiB 临时文件系统。启动检查用户、只读根目录、网络接口及禁止提权标志。
- 容器没有宿主目录挂载、Docker 套接字和供应商密钥。宿主通过标准输入发送清单与单项任务。容器内回环服务转发模型请求，宿主只允许配置的模型及 chat/completions 端点。禁网不等于不发送评测内容，选用真实模型仍会向供应商发出请求。裁判独立在宿主调用。
- Docker 启动或通信失败时检查 Docker Desktop、镜像标签及资源配额。修改 SDK、插件、容器执行器后需重建镜像。容器不是运行任意不可信代码的安全保证。

## 验收与 CI

`npm test` 覆盖工作池、取消、限流重试、裁判格式与沙箱参数。`npm run verify:stage3` 验证并发两项、文本与 JSON 混合评测、执行器和转发通道，使用固定响应，执行器作为本地子进程运行。只有 `npm run verify:docker` 会执行真实容器检查。

[PR 工作流](../.github/workflows/skillci.yml) 在 Linux 上运行构建、单测、结构检查、静态变更分析及 Docker 固定任务，摘要写入 Actions Job Summary，无需模型密钥。不会自动发布 PR 评论、运行付费评测或配置分支保护。检查失败会令工作流失败，是否阻止合并由仓库分支保护决定。

# 测试与验证说明

## 一键执行

```bash
node scripts/verify-tree.mjs
node scripts/scan-sensitive.mjs
node scripts/run-tests.mjs
```

`run-tests.mjs` 使用隔离的临时 `DSH_HOME`，不会向真实用户目录写日志。它先探测各包的测试能否在本机解析到外部依赖：

- 七个只依赖 Node 内置模块或本地 mock 的测试套件会直接运行：
  `dsh-agent-preset-coordinator`（5 个用例）、`dsh-host-taskboard`（198）、`dsh-client-ui-mailbox-page`（298）、`dsh-client-ui-taskboard-page`（112）、`dsh-host-goal-subagent-gate`（55）、`dsh-host-agent-preset-hide`（8）、`dsh-host-ptc-lazy`（18），合计 694 个。
- 另先运行 `scripts/*.test.mjs`：扫描器自测用运行时拼出的旧内部标识样例（个人项目名、fs 系代理名、个人模型名、旧个人 provider 名、真实会话 UUID、旧内部文档名等）证明会被阻断且合成占位被放行；安装器护栏自测验证无参、仅继承 `DSH_PROFILE=desktop`、显式 `desktop` 目标都被拒绝且临时目录零写入，显式 `--profile <名字> --dry-run` 不创建 profile。脚本自测为扫描器 25 例 + 安装器护栏 6 例（合计 31），不计入 694 个包用例；根 `run-tests.mjs` 共运行 725 个用例（694 个包用例 + 31 个脚本自测）。
- `dsh-llm-auto` 需要 DSH 安装包内的 `@deepseek-ai/cordis`、`@deepseek-ai/dsh-llm`、`@deepseek-ai/schemastery`、`@deepseek-ai/dsh-storage-domain` 与它们的传递依赖（以及 `zod`、`yaml` 等）。没有这些依赖时脚本会明确打印 SKIP，不会假装通过。这 390 个用例不计入上面的 694 个，也不在根脚本的 725 个内，需要单独准备运行时依赖后独立运行（见下节）。

## 运行 dsh-llm-auto 的 390 个用例

这些包由 DSH 安装包提供，不是本仓库提交的内容。验证方式：

1. 把 `packages/dsh-llm-auto` 复制到仓库外的临时目录（不要把 `node_modules` 放进本仓库）。
2. 在临时目录的上级放一个 `node_modules`，其中能解析到上面列出的包与传递依赖（可从已安装的 DSH 0.3.0-rc.3 的 `app.asar` 内解出所需包）。
3. 设置 `DSH_HOME` 指向一个临时空目录，在该包的临时副本里执行 `node --test "test/*.test.mjs"`。

已验证结果：`tests 390 / pass 390 / fail 0`（Node 24.13.0，DSH 0.3.0-rc.3 随附依赖）。

原先的 `runtime-integration.test.mjs`（12 个用例）依赖 `@deepseek-ai/dsh-llm/invariant` 子路径；DSH 0.3.0-rc.3 的 `dsh-llm` 包没有导出该子路径，文件也不存在，因此该过时测试没有随仓库发布。其余测试中过时的默认重试码期望已按 rc.3 的官方默认值（包含 `INVALID_TOOL_ARGUMENTS`）更新。

## 隔离运行冒烟

`scripts/install.mjs` 的 `--dsh-home` 可把 profile、会话、日志全部放进临时目录。详细命令与已验证结论见仓库的发布说明或验收记录。要点：

- `dsh --profile <名字> --dump-config` 退出码 0，合成后的配置包含预期预设置换与默认模型覆盖（`agent-default-model` 为 auto/auto/max）；
- 启动隔离 Web 实例后，启动日志出现五个插件的加载行，`/api/llm-auto/routes` 与 `?entry=auto-fast` 返回两条已注册路由；
- 预设注册表报告的默认预设为 `coordinator`，`coordinator` / `executor` / `cordis-ptc-sub` 均无 `broken` 诊断，人工花名册只列出公开预设。

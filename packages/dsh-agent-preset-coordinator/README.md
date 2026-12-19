# dsh-agent-preset-coordinator

DSH 组合包：提供三个预设，让「提需求、分头做事、验收结果」由不同角色的 AI 分工完成。版本 1.1.0，MIT 许可证。

安装后，主会话默认使用 `coordinator`（项目协调者）：它只负责对话、拆任务、派活、验收和呈现结果，不直接读写文件、执行命令或联网。需要改业务代码、跑构建测试、查资料时，协调者用 `subagent` 工具派 `executor`；需要改 DSH 自己的插件、预设、工具、界面或宿主行为时，派 `cordis-ptc-sub`。

`executor` 和 `cordis-ptc-sub` 主要供协调者按名调用，默认不出现在用户手动选择的预设列表中（由 `dsh-host-agent-preset-hide` 负责隐藏）。

## 内容

| 路径 | 说明 |
|---|---|
| `presets/coordinator.patch.yml` | 预设 `coordinator`（项目协调者）：只保留对话、任务板、记忆/目标、派活与呈现工具，不含 shell、文件读写与联网；同时把预设注册表的默认预设设为 `coordinator`。 |
| `presets/executor.patch.yml` | 预设 `executor`（执行子代理）：用于业务代码、构建测试、数据、文档等执行任务，可递归派 8 层。 |
| `presets/cordis-ptc-sub.patch.yml` | 预设 `cordis-ptc-sub`（创造模式 PTC · 子代理）：用于修改 DSH 自身，包括插件、预设、工具、界面与宿主行为。不提供问用户、计划模式、workflow、goal 续轮与提醒工具。 |
| `lib/coordinator-subagent-tool.mjs` | 协调者专用的 `subagent` 工具实现。它在内置 spawn 派活之上增加可选参数 `taskId`（把子代理关联到任务板）与 `agent_preset` 白名单（只允许 `executor` / `cordis-ptc-sub`）。通过包导出子路径 `dsh-agent-preset-coordinator/coordinator-subagent-tool` 引用。 |
| `skills/project-coordination/SKILL.md` | 随包技能手册：委派模板、任务板与信箱用法、验收、并发纪律与呈现判据。由协调者预设的 `skill-filesystem` 行通过包名解析加载。 |
| `icon.svg` | 插件图标。 |

`package.json` 的 `dsh.bundle.patch` 同时装载三份预设；`files` 包含 `lib`、`presets`、`skills` 与 `README.md`。

## 安装后的行为

- 三个预设都注册进 `agentPresets`（预设注册表）；`executor` 与 `cordis-ptc-sub` 默认被 `dsh-host-agent-preset-hide` 从用户手动选择的预设列表中隐藏，但仍可被 `subagent` 工具按名选用。
- 协调者预设内的 `taskboard` 行按包名 `dsh-host-taskboard` 加载任务看板的宿主端，因此 `dsh-host-taskboard` 必须作为依赖安装，但不要加入全局 `bundles`。
- 预设内的 `ptc-lazy-sdk` 行按包名 `dsh-host-ptc-lazy` 引用签名注入插件。
- 预设文字与结构由本项目维护；来源与上游预设条款提示见仓库根目录 [THIRD-PARTY-NOTICES.md](../../THIRD-PARTY-NOTICES.md)。

## 修改提示

- 要改协调者、executor 或 PTC 子代理的人格，分别编辑各自 `presets/*.patch.yml` 中的 `persona.config.prefix`。
- 改完预设文件后需要重启 DSH；之后新建的会话或派活才会使用新定义，已有会话继续使用原来的定义。
- 结果怎么送达：子代理交结果只写最终回复，完成通知会自动送达父代理；`send_message` 只用于中途进度、追问、追加或叫停，不要用它重发同一份最终报告。

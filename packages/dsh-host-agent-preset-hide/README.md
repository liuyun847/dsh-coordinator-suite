# dsh-host-agent-preset-hide

DSH 宿主插件：把指定的内部子代理预设从 `agentPresets/list` 人工花名册中隐藏。版本 0.1.0，MIT 许可证。

- 本包自带的 `cordis.patch.yml` 预置隐藏 `executor` 与 `cordis-ptc-sub`：它们不在预设选择器与设置页花名册中出现，但仍完整注册在预设注册表中，`read` / `select` 与协调者 `subagent` 工具按名派活全部不受影响。
- 配置 `hidden`（字符串数组，行 id `preset-hide`）：要隐藏的预设 id；非法值只告警并回落默认，不抛错。
- 只改 `agentPresets/list` 这一条出口，不改预设定义或挂载行为。
- 作为组合包加入 `dsh.profile.bundles`。修改配置后若界面未刷新，重启 DSH 或触发一次 profile 重组合。

## 测试

`node --test "test/*.test.mjs"`：8 个用例，仅依赖 Node 内置模块。

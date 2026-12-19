# dsh-host-agent-preset-hide

DSH 宿主插件：把指定的内部子代理预设从用户可选的预设列表里隐藏。这样 `executor`、`cordis-ptc-sub` 这类只供协调者按名派活的角色不会占用手动选项。版本 0.1.0，MIT 许可证。

## 默认行为

- 本包自带的 `cordis.patch.yml` 预置隐藏 `executor` 与 `cordis-ptc-sub`：它们不出现在预设选择器与设置页的列表（`agentPresets/list`，也就是用户手动选择预设时看到的列表）中。
- 它们仍完整注册在预设注册表中，`read` / `select` 接口以及协调者 `subagent` 工具按名派活全部不受影响。
- 只改 `agentPresets/list` 这一条出口，不改预设定义或挂载行为。

## 配置

`hidden`（字符串数组，行 id `preset-hide`）列出要隐藏的预设 id。非法值只告警并回落默认值，不抛错。

## 安装与生效

作为组合包加入 `dsh.profile.bundles`。修改配置后若界面未刷新，重启 DSH，或触发一次 profile 重组合（让 DSH 重新加载 profile 的插件配置）。

## 测试

`node --test "test/*.test.mjs"`：8 个用例，仅依赖 Node 内置模块。

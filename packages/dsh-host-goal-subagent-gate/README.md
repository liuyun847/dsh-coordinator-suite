# dsh-host-goal-subagent-gate

DSH 宿主插件：有子代理在飞时压住 goal 的自动续轮，避免协调者等待子代理时反复空转。版本 0.2.2，MIT 许可证。

## 行为

- 订阅 `agent/status`、`subagent/start` / `subagent/end`、`agent/disposed`、`goal/activation-changed` 等事件，并在判定有子代理「在飞」时对当前 goal 执行 disarm（压住续轮）；名下没有在飞子代理、goal 身份一致时再放行。
- 「在飞」的判据：子代理自身 `status === 'running'`（或状态读不到），或 inbox 还有排队消息，或名下还有活着的后代。已结算、无待办、无后代但仍短暂驻留注册表的子代理不会一直压住门。
- 归属判定：DSH 0.3.0-rc.3 起移除了 `ctx.agents.isOwnedBy`，本插件改用插件自己的 owner 表为主、会话父链（`origin === 'subagent'` 的 `parentSession`）兜底；不因此降级为只观察。
- 常驻看门狗周期性复核所有闩锁与 claim；超过 `maxHoldMs` 未放行的 claim 会强制放行，避免永久压住 goal。

## 配置（`cordis.patch.yml` 中的行 id 为 `goal-subagent-gate`）

- `enabled`（默认 `true`）：`false` 临时停用。
- `observeOnly`（默认 `false`）：`true` 只观察并记录判定，不实际拦截。
- `watchdogIntervalMs`（默认 `30000`）。
- `maxHoldMs`（默认 `1800000`，30 分钟）。

没有 goal / agents 服务时插件不报错，只是无事可做。启动日志会打印自检行与压住/放行计数。

## 测试

`node --test "test/*.test.mjs"`：55 个用例，包含 rc.3 归属与生命周期场景，仅依赖 Node 内置模块。

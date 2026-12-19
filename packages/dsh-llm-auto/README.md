# dsh-llm-auto

DSH 插件：把多条模型路由合成 `auto` 与 `auto-fast` 两个复合模型，一个不可用就按顺序换下一个。版本 0.12.0，MIT 许可证（原始 `LICENSE` 随包保留）。

如果你配置了多个模型服务，希望主力失败或没配凭据时自动换一条，这个包负责选择通道；只接一条 DeepSeek 官方通道也能用。在 dsh-coordinator-suite 中，安装器会把本包作为组合包加入 profile 的 `dsh.profile.bundles`；至少准备一条可用凭据（见下方「默认回退链」），重启 DSH 后就能在模型选择器里选 `Auto` 或 `Auto Fast`。

## 路由

- `auto`：模型选择器里的 `Auto` 分组。请求按配置的 `routes` 顺序依次尝试；某条路由先按官方重试策略原地重试瞬时错误，重试耗尽或遇到不可重试错误时静默切到下一跳。对上层它就是一个普通模型。
- `auto-fast`：`Auto Fast` 分组。与 `auto` 共用同一份配置链、重试、冷却、额度与排序状态；区别只是把订阅通道（`commandcode`、`opencode-go`）的模型按 `lib/routes.js` 的映射表换成对应的 fast 版本，其它 provider 原样尝试。
- 可用 `GET /api/llm-auto/routes`（`auto`）与 `GET /api/llm-auto/routes?entry=auto-fast` 查看当前有效链、重试策略、额度与冷却状态。设置面板（插件页本包卡片）可编辑 `routes` 与 `compactWindow`。

## 默认回退链（`cordis.patch.yml`）

| 顺序 | provider | model | 凭据来源 |
|---|---|---|---|
| 1 | `commandcode` | `deepseek/deepseek-v4.1-flash` | 环境变量 `CMD_API_KEY`；另有 `--fast` 版本供 auto-fast 使用 |
| 2 | `opencode-go` | `deepseek-v4.1-flash` | 环境变量 `OPENCODE_API_KEY`；另有 `deepseek-v4.1-flash-fast` |
| 3 | `deepseek-official` | `deepseek-flash` | 环境变量 `DEEPSEEK_API_KEY`，或 DSH 里登录 DeepSeek 账号 |

- 凭据值永远不写进本包、本仓库或日志；包只引用环境变量名。`quota` 观测只显示凭据来源名与是否可用。
- **没有配置的通道会失败并回退**：例如未定义 `commandcode` provider 或未设 `CMD_API_KEY` 时，第一跳会以 adapter/model/credential 类错误失败，`auto` 不把它当作致命错误，继续尝试下一跳。
- **一条可用凭据都没有时**，`Auto` 与 `Auto Fast` 仍会出现在模型目录里，`/api/llm-auto/routes` 也能读取，但实际对话请求最终会失败（所有跳都失败时返回带逐条原因的 `AUTO_ROUTES_EXHAUSTED` 错误）。这是预期行为。
- `commandcode` 与 `opencode-go` 还需要在 profile 的 `llm-pi-ai` 配置里有 provider 定义。本仓库提供可选模板 [../../examples/providers.optional.yml](../../examples/providers.optional.yml)，可用 `--patch` 叠加或合并进 profile 配置；`deepseek-official` 由 DSH 基础组合提供。

## 配置键（均可选，`routes` 除外）

- `routes`：`{ provider, model, keepThinking?, breakToolLoop? }` 的有序数组；`model` 写 provider 声明的真实 id。
- `compactWindow`：自动压缩点（正整数，默认 `500000`，单位 token）：希望自动压缩发生在这个 token 数附近，插件据此反推对外声明的上下文窗口。显式写 `contextWindow` 时，以 `compactWindow` 为准。
- `quota`：订阅额度只读观测（只读取并显示，不修改），默认开启；`enabled`、`ttlMs`（默认 60000）、`timeoutMs`（默认 8000）、`commandcode.apiKeyEnv`、`opencodeGo.apiKeyEnv` 可调。额度查询失败只影响展示，不影响路由。
- `ordering`：按额度情况决定通道的尝试顺序。`mode: auto`（默认）把有月度重置时刻的订阅排在前面、未知的居中、按量计费靠后；某家因额度耗尽被拒后，后台会补查，并把它冷却（暂时跳过）到重置时刻。`manual` 严格按 `routes` 顺序。
- `retry`：路由内重试策略，配置形状与官方 `resolveRetryPolicy` 相同，只支持 `normal`。默认启用，`maxRetries: 5`，退避 500→10000ms、`jitter` 0.1；默认可重试码为 `EMPTY_RESPONSE`、`INVALID_TOOL_ARGUMENTS`、`RATE_LIMIT`、`SERVER`、`TIMEOUT`、`TRANSPORT`（随 DSH 0.3.0-rc.3 官方默认值）。设 `maxRetries: 0` 或 `retry: false` 可关闭重试。
- 坏配置只写 warn 并回落默认值，不会阻止插件加载。

## 冷却表落盘与降级

开启 `ordering.mode: auto` 时，冷却状态（某条通道因额度耗尽被拒后暂时被跳过的记录）会尽力写进 DSH 的领域存储（域 `llm_auto_cooldown`，表 `cooldowns`），以便跨 DSH 重启保留。领域存储是 DSH 自带的数据保存服务。

本包用惰性动态导入解析 `@deepseek-ai/dsh-storage-domain` 与 `zod`：先试裸包名，本地 `link:` 安装解析不到时，回退到 DSH 安装目录内 `app.asar` 的同款包。二者仍不可用或领域服务缺席时，自动退回纯内存冷却并写一条 warn：路由功能不受影响，只是重启 DSH 后冷却记录会清空。

## 开发与测试

- 入口 `lib/index.js` 导出 `apply`、`Config` 等；宿主侧依赖 `@deepseek-ai/schemastery`、`@deepseek-ai/dsh-llm`（由 DSH 运行时提供）。
- 浏览器客户端 `lib/client.js` 使用 `react` 与 `@deepseek-ai/dsh-client-ui-primitives` 等宿主模块，已随仓交付构建产物。
- 单元测试共 390 个用例，需要 DSH 运行时依赖才能运行，详见 [../../docs/TESTING.md](../../docs/TESTING.md)。运行前请把 `DSH_HOME` 指向临时目录，测试不会发起真实付费请求；报文样例中的第三方账号信息已替换为合成数据。
- 许可：MIT，见同目录 `LICENSE`（原始版权人 `liuyun847`，2026）。
